/**
 * tmux: a detached session on `cwd` running a command, found again by a name
 * bound to the caller's session id; see `docs/planning/research/tmux.md`.
 *
 * Unlike orca/cmux, tmux has no app-level worktree registry, and a session name
 * must be unique server-wide. It is chosen here, once: the caller's own
 * (`CommandRequest.name`), made to fit, or else one derived from the caller's session id
 * (`CommandRequest.sessionId`, {@link tmuxIdSessionName}), so two sessions in one worktree
 * get two tmux sessions. The id is also stored on the session ({@link TMUX_SESSION_ID_OPTION}).
 * `send`/`find`/`focus`/`capture`/`close`/`interrupt`/`retitle` take the same id and target
 * the session with that derived name or that stored id; a request without an id (or a session
 * opened before this binding existed) falls back to the name derived from `cwd`
 * ({@link tmuxSessionName}), except that `close`, `interrupt` and `retitle` with an id never do.
 */

import {
  failureText,
  ran,
  resolveRunner,
  type CommandRunner,
  type CommandRunOptions,
} from '@osdlc/command-seam'
import { delivery, oneLine, sleepSync, tempCwd } from '../util.ts'

import type {
  CommandRequest,
  FindQuery,
  FoundSession,
  Host,
  SendReceipt,
  SendRequest,
  SessionListing,
} from '../contract.ts'
import {
  errorMessage,
  FOCUSED,
  focusMove,
  focusParts,
  focusFailure,
  noSessionToFocus,
  notFocused,
  onPath,
  quietRun,
  supportsPlatform,
  WAIT_TIMEOUT_EXIT,
  type FocusResult,
} from '../contract.ts'
import { sessionViaTerminal } from '../harness.ts'
import {
  MAX_NAME_TRIES,
  callerName,
  createArgv,
  encodeSessionId,
  insideTmux,
  noTmuxServer,
  paneOfOutput,
  readTmuxSessions,
  requestedName,
  sessionIdsArgv,
  tmuxBufferName,
  tmuxCapturePaneArgv,
  tmuxHasSessionArgv,
  tmuxIdSessionName,
  tmuxInterruptArgv,
  tmuxKillSessionArgv,
  tmuxListAllArgv,
  tmuxLivePaneArgv,
  tmuxLoadBufferArgv,
  tmuxPaneArgv,
  tmuxPaneStatusArgv,
  tmuxPasteBufferArgv,
  tmuxRenameWindowArgv,
  tmuxSendEnterArgv,
  tmuxSessionName,
  tmuxSwitchClientArgv,
  withPaneDead,
} from './tmux-argv.ts'

export * from './tmux-argv.ts'

/** How long the wait poll pauses between looks at the pane. */
const POLL_MS = 500
/** Status polls in a row that may fail while the session still exists before a waiting launch gives up. */
const MAX_FAILED_POLLS = 3

/**
 * The tmux host: drives a detached tmux session per launch through the `tmux` binary, which must be on PATH.
 * Runs on darwin and linux only (on Windows it is unavailable; run it inside WSL). Keeps no state of its own;
 * sessions are found again by the caller's session id, in the name or stored on the session.
 */
export function makeTmuxHost(opts: {
  runner?: CommandRunner | undefined
  available?: (() => boolean) | undefined
  /** Defaults to {@link insideTmux}. */
  inside?: (() => boolean) | undefined
  /** The wait poll's pause and clock (epoch ms); tests replace them. */
  sleep?: ((ms: number) => void) | undefined
  now?: (() => number) | undefined
}): Host {
  const sleep = opts.sleep ?? sleepSync
  const now = opts.now ?? Date.now
  const runner = (): CommandRunner => resolveRunner('tmux', opts.runner)

  /** Whether a session with exactly this name exists: what {@link liveSession} asks for each candidate name. */
  type SessionProbe = (name: string, cwd: string) => boolean

  /** Whether a tmux call succeeded, for the parts that never throw: false when the runner throws too. */
  const did = (argv: string[], opts: CommandRunOptions): boolean =>
    quietRun(runner(), argv, opts) !== null

  const hasSession: SessionProbe = (name, cwd) =>
    did(tmuxHasSessionArgv(name), { cwd, timeoutMs: 10_000 })

  /** The sessions of a {@link sessionIdsArgv} listing, each with the id it stores, or ''. */
  const idRows = (stdout: string): { name: string; id: string }[] =>
    stdout
      .split('\n')
      .map((line) => {
        const [name = '', id = ''] = line.trim().split('\t')
        return { name, id }
      })
      .filter((r) => r.name !== '')

  /**
   * Those of `rows` opened for `sessionId`: see {@link listedName}. None for an empty id, which
   * would otherwise match every session that stores none, the person's own among them.
   */
  const rowsOf = (rows: { name: string; id: string }[], sessionId: string): string[] => {
    if (sessionId === '') return []
    const stored = encodeSessionId(sessionId)
    const derived = tmuxIdSessionName(sessionId)
    const suffix = `-${derived.slice('sd-'.length)}`
    const found = rows.filter((r) => r.id === stored)
    const old = (r: { name: string; id: string }): boolean =>
      r.id === '' && r.name !== derived && r.name.startsWith('sd-') && r.name.endsWith(suffix)
    return (found.length > 0 ? found : rows.filter(old)).map((r) => r.name)
  }

  /**
   * The live session opened for `sessionId` under another name than {@link tmuxIdSessionName}: the
   * one listed session that stores the id (a caller's name, or a waited run's), else the one
   * named `sd-<run>-<id>` ({@link tmuxRunSessionName}) that stores none, which was opened before
   * ids were stored. Null when there is none, or more than one.
   */
  const listedName = (sessionId: string, cwd: string): string | null => {
    const out = quietRun(runner(), sessionIdsArgv(), { cwd, timeoutMs: 10_000 })
    const found = rowsOf(idRows(out ?? ''), sessionId)
    return found.length === 1 ? found[0]! : null
  }

  /**
   * Throws when a session is open for `sessionId` under another name than `name`, or when tmux
   * cannot say. With the name itself, tmux refuses the launch.
   */
  const refuseOpen = (sessionId: string, name: string, cwd: string): void => {
    const res = runner().run(sessionIdsArgv(), { cwd, timeoutMs: 10_000 })
    if (!ran(res) && !noTmuxServer(res.stderr)) {
      throw new Error(`tmux list-sessions failed: ${failureText(res)}`)
    }
    const rows = ran(res) ? idRows(res.stdout) : []
    const derived = tmuxIdSessionName(sessionId)
    const open = [
      ...rowsOf(rows, sessionId),
      ...rows.map((r) => r.name).filter((n) => n === derived),
    ]
    const other = open.find((n) => n !== name)
    if (other !== undefined) {
      throw new Error(`tmux new-session failed: session '${sessionId}' is open as ${other}`)
    }
  }

  /**
   * The live tmux session for a request: the one bound to its session id (named from the id, or
   * storing it), else (a session opened before names were bound to ids)
   * the cwd's; null when none exists. A request without an id only ever has the cwd's name.
   * `cwdFallback: false` (`close`, `interrupt`, `retitle`) never falls back for a request with an id: the cwd's name
   * could belong to a different session in that directory, and stopping it is not undoable.
   */
  const liveName = (target: FindQuery, cwdFallback = true): string | null =>
    liveSession(target, cwdFallback)?.name ?? null

  /**
   * {@link liveName} with the session id the name is bound to: the request's, or null for the
   * cwd's name, which was opened without one.
   */
  const liveSession = (
    target: FindQuery,
    cwdFallback = true,
    exists: SessionProbe = hasSession,
  ): { name: string; sessionId: string | null } | null => {
    const { sessionId } = target
    if (sessionId !== undefined) {
      const idName = tmuxIdSessionName(sessionId)
      if (exists(idName, target.cwd)) return { name: idName, sessionId }
      const listed = listedName(sessionId, target.cwd)
      if (listed !== null) return { name: listed, sessionId }
      if (!cwdFallback) return null
    }
    const cwdName = tmuxSessionName(target.cwd)
    return exists(cwdName, target.cwd) ? { name: cwdName, sessionId: null } : null
  }

  /**
   * Hold until the session's process exits and return its exit status, the way `terminal` does.
   * At `req.wait.timeoutMs` the session is killed (`kill-session` signals what runs in it) and
   * {@link WAIT_TIMEOUT_EXIT} comes back. A session that vanishes (someone closed it) reports 1.
   * The dead pane is killed on the way out so a finished run leaves no session behind.
   *
   * Synchronous on purpose: `Host.terminal` returns the exit code and every part is sync, so
   * the poll blocks this process until the session ends. A caller that waits is usually a
   * scheduled run with nothing else to do meanwhile; an async wait would change the `Host`
   * contract for every host.
   */
  const waitForExit = (name: string, req: CommandRequest): number => {
    const limit = req.wait?.timeoutMs
    const deadline = limit === undefined ? undefined : now() + limit
    const kill = (): void => {
      runner().run(tmuxKillSessionArgv(name), { cwd: req.cwd, timeoutMs: 10_000 })
    }
    let failedPolls = 0
    for (;;) {
      const res = runner().run(tmuxPaneStatusArgv(name), { cwd: req.cwd, timeoutMs: 10_000 })
      if (!ran(res)) {
        // A session someone closed reports 1. A poll that failed while the session still exists
        // (a slow tmux under load) is retried; after MAX_FAILED_POLLS in a row the session is
        // killed rather than left running unwatched.
        if (!ran(runner().run(tmuxHasSessionArgv(name), { cwd: req.cwd, timeoutMs: 10_000 }))) {
          return 1
        }
        if (++failedPolls >= MAX_FAILED_POLLS) {
          kill()
          return 1
        }
        sleep(POLL_MS)
        continue
      }
      failedPolls = 0
      const [dead, status] = res.stdout.trim().split(/\s+/)
      if (dead === '1') {
        kill()
        const code = Number(status)
        return Number.isFinite(code) ? code : 1
      }
      if (deadline !== undefined && now() >= deadline) {
        kill()
        req.wait?.onDeadline?.()
        return WAIT_TIMEOUT_EXIT
      }
      sleep(POLL_MS)
    }
  }

  /**
   * Opens the session and returns its name. A caller's name that is taken is tried again with
   * `-2`, `-3` and so on: tmux itself refuses a duplicate, so two launches at once cannot get
   * one name. The derived names stay as they are, since a duplicate there means the session for
   * that id or folder is open. A caller's name hides that, so before each try the sessions are
   * asked for the id. Only two launches at once, with one id and two names, can both pass. A
   * waiting run with no name of its own is not asked: its name is its run's, and it may share the id.
   */
  const create = (req: CommandRequest): string => {
    const wanted = requestedName(req)
    const named = callerName(req.name) !== undefined
    const oneOfId = named || req.wait?.runId === undefined
    for (let n = 1; ; n++) {
      const name = n === 1 ? wanted : `${wanted}-${n}`
      const argv = createArgv(req, name)
      if (oneOfId && req.sessionId !== undefined) refuseOpen(req.sessionId, name, req.cwd)
      const res = runner().run(argv, { cwd: req.cwd, timeoutMs: 60_000 })
      if (ran(res)) return name
      if (!named || n >= MAX_NAME_TRIES || !/duplicate session: /.test(res.stderr)) {
        throw new Error(`tmux new-session failed: ${failureText(res)}`)
      }
    }
  }

  return {
    name: 'tmux',
    // tmux has no native Windows build; it runs under WSL.
    platforms: ['darwin', 'linux'],
    platformHint: { win32: 'run inside WSL' },
    available() {
      if (opts.available !== undefined) return opts.available()
      return supportsPlatform(this) && onPath('tmux')
    },
    terminal(req) {
      const name = create(req)
      return req.wait === undefined ? 0 : waitForExit(name, req)
    },
    session: sessionViaTerminal,
    send(req: SendRequest): SendReceipt {
      // tmux has no delivery-confirmation mechanism at all (no `turn_started`
      // equivalent — `docs/planning/research/tmux.md`'s "Reading output" section:
      // no app-aware idle/consumption signal exists), so `ack` is
      // always false regardless of how the sends went.
      //
      // Three invocations: `load-buffer` (text arrives via stdin, never in
      // argv), then `paste-buffer` (pastes it, preserving embedded newlines;
      // see `tmuxLoadBufferArgv`), then `send-keys ... Enter` to submit.
      // When the paste succeeds and this last Enter call fails, the text is in the
      // pane's input, and a retry would paste it a second time: `uncertain`.
      const name = liveName(req)
      if (name === null) return { accepted: false, ack: false }
      const run = { cwd: req.cwd, timeoutMs: 15_000 }
      if (!did(tmuxLoadBufferArgv(name), { ...run, input: req.text })) {
        return { accepted: false, ack: false }
      }
      let pasted: SendReceipt = { accepted: false, ack: false }
      try {
        pasted = delivery(runner().run(tmuxPasteBufferArgv(name), run))
      } catch {
        // It did not run.
      }
      if (!pasted.accepted || pasted.uncertain === true) {
        // `paste-buffer -d` only deletes on success; do not leave the text loaded in the server.
        did(['delete-buffer', '-b', tmuxBufferName(name)], run)
        return pasted
      }
      return did(tmuxSendEnterArgv(name), run)
        ? { accepted: true, ack: false }
        : { accepted: true, ack: false, uncertain: true }
    },
    find(query: FindQuery): FoundSession[] {
      // The call that says a session exists also prints its pane's process, terminal and
      // window name, so they cost no call of their own. A named or a waited
      // run's session is found by listing instead, and they are then read separately.
      const panes = new Map<string, ReturnType<typeof paneOfOutput>>()
      const live = liveSession(query, true, (name, cwd) => {
        const argv = withPaneDead(tmuxLivePaneArgv(name), name)
        const out = quietRun(runner(), argv, { cwd, timeoutMs: 10_000 })
        if (out !== null) panes.set(name, paneOfOutput(out))
        return out !== null
      })
      if (live === null) return []
      const { alive, ...pane } =
        panes.get(live.name) ??
        paneOfOutput(
          quietRun(runner(), withPaneDead(tmuxPaneArgv(live.name), live.name), {
            cwd: query.cwd,
            timeoutMs: 10_000,
          }),
        )
      // tmux cannot identify which harness runs inside the pane (no tagging is
      // written anywhere in this codebase today), and has no output-recency
      // signal (docs/planning/research/tmux.md: "no idle signal comparable to
      // Orca's") — both come back as the "can't tell" values. The handle is the
      // tmux session name, which a caller can attach to. A session found by the
      // cwd's name was opened without an id.
      return [
        {
          cwd: query.cwd,
          harness: null,
          alive,
          lastOutputAt: null,
          handle: live.name,
          sessionId: live.sessionId,
          ...pane,
        },
      ]
    },
    list(): SessionListing {
      // Every session on the server, the person's own included. No server means no session,
      // which is a complete answer; any other failure may hide sessions.
      try {
        const res = runner().run(tmuxListAllArgv(), { cwd: tempCwd(), timeoutMs: 10_000 })
        if (ran(res)) return readTmuxSessions(res.stdout)
        return { sessions: [], complete: noTmuxServer(res.stderr) }
      } catch {
        return { sessions: [], complete: false }
      }
    },
    capture(query: FindQuery): string | null {
      const name = liveName(query)
      if (name === null) return null
      return quietRun(runner(), tmuxCapturePaneArgv(name), { cwd: query.cwd, timeoutMs: 10_000 })
    },
    ...focusParts((query, act) => {
      // switch-client needs an attached client, which exists only when $TMUX is set.
      if (!(opts.inside ?? insideTmux)()) {
        return notFocused('unsupported', 'Only a program inside tmux can switch to a session.')
      }
      const run = { cwd: query.cwd, timeoutMs: 10_000 }
      // A has-session that exits nonzero means "no such session" (or no server, which starts
      // with the first session). One that did not run to an exit is tmux itself not answering.
      let trouble: FocusResult | undefined
      const live = liveSession(query, true, (name) => {
        const argv = tmuxHasSessionArgv(name)
        let res
        try {
          res = runner().run(argv, run)
        } catch (thrown) {
          trouble ??= notFocused('host-unavailable', errorMessage(thrown))
          return false
        }
        if (res.neverExited === true) {
          trouble ??= focusFailure('tmux', argv, res, 'host-unavailable') ?? undefined
        }
        return ran(res)
      })
      if (live === null) return trouble ?? noSessionToFocus(query)
      if (!act) return FOCUSED
      return focusMove('tmux', runner(), tmuxSwitchClientArgv(live.name), run)
    }),
    close(query: FindQuery): boolean {
      const name = liveName(query, false)
      if (name === null) return false
      return did(tmuxKillSessionArgv(name), { cwd: query.cwd, timeoutMs: 10_000 })
    },
    interrupt(query: FindQuery): boolean {
      // Like `close`: a request with an id never falls back to the cwd's session.
      const name = liveName(query, false)
      if (name === null) return false
      return did(tmuxInterruptArgv(name), { cwd: query.cwd, timeoutMs: 10_000 })
    },
    retitle(query: FindQuery, title: string): boolean {
      const line = oneLine(title)
      if (line === '') return false
      // Like `close`: a request with an id never falls back to the cwd's session.
      const name = liveName(query, false)
      if (name === null) return false
      return did(tmuxRenameWindowArgv(name, line), { cwd: query.cwd, timeoutMs: 10_000 })
    },
  }
}
