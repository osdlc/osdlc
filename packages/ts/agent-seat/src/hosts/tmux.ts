/**
 * tmux: a detached session on `cwd` running a command, found again by a name
 * bound to the caller's session id; see `docs/planning/research/tmux.md`.
 *
 * Unlike orca/cmux, tmux has no app-level worktree registry and no `--name`
 * the caller supplies — a session name is chosen here, once, and must be
 * unique server-wide. A launch carries the caller's session id
 * (`CommandRequest.sessionId`), so the name is derived from it
 * ({@link tmuxIdSessionName}) and two sessions in one worktree get two tmux
 * sessions. `send`/`find`/`focus`/`capture`/`close`/`interrupt` take the same id and
 * target that name; a request without an id (or a session opened before this
 * binding existed) falls back to the name derived from `cwd`
 * ({@link tmuxSessionName}), except that `close` and `interrupt` with an id never do.
 */

import {
  failureText,
  ran,
  resolveRunner,
  type CommandRunner,
  type CommandRunOptions,
} from '@osdlc/command-seam'
import { delivery, sleepSync, tempCwd } from '../util.ts'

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
  insideTmux,
  noTmuxServer,
  paneOfOutput,
  readTmuxSessions,
  requestedName,
  tmuxBufferName,
  tmuxCapturePaneArgv,
  tmuxCreateArgv,
  tmuxHasSessionArgv,
  tmuxIdSessionName,
  tmuxInterruptArgv,
  tmuxKillSessionArgv,
  tmuxListAllArgv,
  tmuxListSessionsArgv,
  tmuxLivePaneArgv,
  tmuxLoadBufferArgv,
  tmuxPaneArgv,
  tmuxPaneStatusArgv,
  tmuxPasteBufferArgv,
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
 * sessions are found again by a name derived from the caller's session id.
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

  /**
   * The live session a waited run opened for `sessionId` ({@link tmuxRunSessionName}): the one
   * listed session named `sd-<run>-<id>`, or null. The run id is not in the request, so the
   * name is matched by its id suffix.
   */
  const runSessionName = (sessionId: string, cwd: string): string | null => {
    const idName = tmuxIdSessionName(sessionId)
    const suffix = `-${idName.slice('sd-'.length)}`
    const out = quietRun(runner(), tmuxListSessionsArgv(), { cwd, timeoutMs: 10_000 })
    const names = (out ?? '')
      .split('\n')
      .map((n) => n.trim())
      .filter((n) => n !== idName && n.startsWith('sd-') && n.endsWith(suffix))
    return names.length === 1 ? (names[0] ?? null) : null
  }

  /**
   * The live tmux session for a request: the one bound to its session id (named from the id,
   * or from a waited run and the id), else (a session opened before names were bound to ids)
   * the cwd's; null when none exists. A request without an id only ever has the cwd's name.
   * `cwdFallback: false` (`close`, `interrupt`) never falls back for a request with an id: the cwd's name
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
      const runName = runSessionName(sessionId, target.cwd)
      if (runName !== null) return { name: runName, sessionId }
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
      const res = runner().run(tmuxCreateArgv(req), { cwd: req.cwd, timeoutMs: 60_000 })
      if (!ran(res)) {
        throw new Error(`tmux new-session failed: ${failureText(res)}`)
      }
      return req.wait === undefined ? 0 : waitForExit(requestedName(req), req)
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
      // window name, so they cost no call of their own. A waited run's session is found by
      // listing instead, and they are then read separately.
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
        const res = runner().run(argv, run)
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
  }
}
