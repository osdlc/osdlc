/**
 * herdr: a workspace on `cwd` running a command in its root pane, found again
 * by listing panes and matching their cwd. Behaviour follows
 * `docs/planning/research/herdr.md` (herdr 0.9.3, driven live).
 *
 * herdr is a server (a unix socket per named session) that the `herdr` CLI
 * talks to. This host never starts one: with no server, `session`/`terminal`
 * throw a clear error and `send`/`find`/`focus`/`capture` report "nothing
 * there". herdr itself honours `HERDR_SESSION`; `opts.session` is the explicit
 * equivalent (`--session <name>` ahead of every subcommand).
 *
 * Every id is opaque and read from a JSON response, never derived: workspace
 * `w1`, tab `w1:t1`, pane `w1:p1`. A session launched with a caller session id has
 * its root pane id remembered (`./session-panes.ts`) and later requests for it
 * target that pane if herdr still lists it, and none otherwise. For a request without a
 * remembered pane `cwd` becomes a pane at call time, except that `close` with an id then
 * closes nothing.
 */

import { failureText, ran, resolveRunner, type CommandRunner } from '@osdlc/command-seam'
import { tempCwd } from '../util.ts'

import {
  FOCUSED,
  focusMove,
  focusParts,
  focusReader,
  noSessionToFocus,
  onPath,
  quietRead,
  quietRun,
  supportsPlatform,
  type FindQuery,
  type FoundSession,
  type Host,
  type HostRead,
  type SendReceipt,
  type SendRequest,
  type SessionListing,
} from '../contract.ts'
import { sessionViaTerminal } from '../harness.ts'
import { commandLine } from '../command-line.ts'
import { harnessOrNull } from '../harness-id.ts'
import {
  recallSessionPane,
  rememberSessionPane,
  rememberedSessionPanes,
  sessionOfPane,
  type RememberedPane,
  type SessionPane,
} from './session-panes.ts'
import { registryDirOf, type HostStateOptions } from './registry.ts'
import {
  HERDR_PROMPT_TIMEOUT_MS,
  type HerdrPane,
  herdrAgentPromptArgv,
  herdrErrorCode,
  herdrPaneCloseArgv,
  herdrPaneListArgv,
  herdrPaneReadArgv,
  herdrPaneRunArgv,
  herdrPanesAt,
  herdrPanesOrNull,
  herdrPromptReceipt,
  herdrTabFocusArgv,
  herdrWorkspaceCreateArgv,
  herdrWorkspaceFocusArgv,
  paneAt,
  parseHerdrPanes,
  parseHerdrRootPane,
} from './herdr-argv.ts'

export * from './herdr-argv.ts'

/**
 * The herdr host: drives panes in herdr through the `herdr` binary, which must be on PATH.
 * darwin and linux. Remembers the root pane id of each session under `runtimeDir`/`registryDir` ({@link HostStateOptions}).
 */
export function makeHerdrHost(
  opts: {
    runner?: CommandRunner | undefined
    available?: (() => boolean) | undefined
    /** A named herdr session; defaults to herdr's own choice (`HERDR_SESSION`, else the default session). */
    session?: string | undefined
  } & HostStateOptions,
): Host {
  const runner = (): CommandRunner => resolveRunner('herdr', opts.runner)
  const registryDir = registryDirOf('herdr', opts)

  /** The pane remembered for the request's session id, or null. */
  const recall = (target: FindQuery): RememberedPane | null =>
    target.sessionId === undefined ? null : recallSessionPane(registryDir, target.sessionId)

  /**
   * The panes a request addresses: the pane remembered for its session id if herdr still
   * lists it at the cwd it was opened in (as the pane's or its foreground process's cwd) and
   * none otherwise, else the panes at its cwd. herdr reissues ids after a restart, so the
   * same id at another cwd is not the pane this session opened. `bound` is the remembered
   * pane when the caller already read it.
   */
  const livePanes = (target: FindQuery, bound = recall(target)): HerdrPane[] =>
    livePanesOrNull(target, bound) ?? []

  /** {@link livePanes}, with null when herdr gave no pane list (not running, or the call failed). */
  const livePanesOrNull = (
    target: FindQuery,
    bound = recall(target),
    read: HostRead = quietRead(runner()),
  ): HerdrPane[] | null => {
    const out = read(herdrPaneListArgv(opts.session), { cwd: target.cwd, timeoutMs: 10_000 })
    if (out === null) return null
    const panes = parseHerdrPanes(out)
    return bound === null
      ? herdrPanesAt(panes, target.cwd)
      : panes.filter((p) => p.paneId === bound.pane && paneAt(p, bound.cwd))
  }

  /** A listed pane as a result, with the session it was opened for (the pane id and its cwd both match). */
  const toFound = (
    p: HerdrPane,
    cwd: string,
    remembered: readonly SessionPane[],
  ): FoundSession => ({
    cwd,
    harness: harnessOrNull(p.agent),
    alive: p.agent !== null,
    lastOutputAt: null,
    handle: p.paneId,
    sessionId: sessionOfPane(remembered, p.paneId, (r) => paneAt(p, r.cwd)),
  })

  return {
    name: 'herdr',
    acksSend: true,
    platforms: ['darwin', 'linux'],
    available() {
      if (opts.available !== undefined) return opts.available()
      return supportsPlatform(this) && onPath('herdr')
    },
    terminal(req) {
      const line = commandLine(req)
      const create = runner().run(herdrWorkspaceCreateArgv(req, opts.session), {
        cwd: req.cwd,
        timeoutMs: 60_000,
      })
      if (!ran(create)) {
        if (herdrErrorCode(create) === 'server_not_running') {
          throw new Error('herdr server is not running — start herdr first')
        }
        throw new Error(`herdr workspace create failed: ${failureText(create)}`)
      }
      const paneId = parseHerdrRootPane(create.stdout)
      if (paneId === null) {
        throw new Error(`herdr workspace create returned no root pane: ${create.stdout.trim()}`)
      }
      const run = runner().run(herdrPaneRunArgv(paneId, line, opts.session), {
        cwd: req.cwd,
        timeoutMs: 60_000,
      })
      if (!ran(run)) {
        // Best effort: close the new workspace's only pane so a failed launch leaves no
        // empty workspace behind.
        quietRun(runner(), herdrPaneCloseArgv(paneId, opts.session), {
          cwd: req.cwd,
          timeoutMs: 10_000,
        })
        throw new Error(`herdr pane run failed: ${failureText(run)}`)
      }
      if (req.sessionId !== undefined)
        rememberSessionPane(registryDir, req.sessionId, paneId, req.cwd)
      return 0
    },
    session: sessionViaTerminal,
    send(req: SendRequest): SendReceipt {
      // herdr would read the text as a flag (see `herdrAgentPromptArgv`) and could exit 0.
      if (req.text.startsWith('-')) return { accepted: false, ack: false }
      try {
        // Only a pane herdr recognises as an agent receives text. A plain shell
        // (or an agent still starting) would run the message as a command, so
        // it is refused and the caller moves on to its next route. By cwd,
        // with `req.harness`, only that harness's pane, and only when exactly
        // one pane is left: any pick among several could reach another
        // session. A bound pane is this session's own, so its agent name is
        // not checked (herdr may report one that is no builtin harness).
        const bound = recall(req)
        const targets = livePanes(req, bound).filter(
          (p) =>
            p.agent !== null &&
            (bound !== null || req.harness === undefined || harnessOrNull(p.agent) === req.harness),
        )
        const target = targets.length === 1 ? targets[0] : undefined
        if (target === undefined) return { accepted: false, ack: false }
        const res = runner().run(herdrAgentPromptArgv(target.paneId, req.text, opts.session), {
          cwd: req.cwd,
          timeoutMs: HERDR_PROMPT_TIMEOUT_MS + 10_000,
        })
        return herdrPromptReceipt(res)
      } catch {
        return { accepted: false, ack: false }
      }
    },
    find(query: FindQuery): FoundSession[] {
      const bound = recall(query)
      const panes = livePanes(query, bound)
      if (panes.length === 0) return []
      // A pane found through the query's own record is that session's; only a find by cwd
      // reads the other records.
      const { sessionId } = query
      const remembered =
        bound === null || sessionId === undefined
          ? rememberedSessionPanes(registryDir)
          : [{ sessionId, ...bound }]
      return panes.map((p) => toFound(p, query.cwd, remembered))
    },
    list(): SessionListing {
      // Every pane of the herdr session, with the cwd herdr reports for it. No server means no
      // pane, which is a complete answer; any other failure may hide panes.
      try {
        const res = runner().run(herdrPaneListArgv(opts.session), {
          cwd: tempCwd(),
          timeoutMs: 10_000,
        })
        if (!ran(res)) {
          return { sessions: [], complete: herdrErrorCode(res) === 'server_not_running' }
        }
        const panes = herdrPanesOrNull(res.stdout)
        if (panes === null) return { sessions: [], complete: false }
        const remembered = rememberedSessionPanes(registryDir)
        return { sessions: panes.map((p) => toFound(p, p.cwd, remembered)), complete: true }
      } catch {
        return { sessions: [], complete: false }
      }
    },
    ...focusParts((query, act) => {
      // A herdr that is not running exits nonzero with `server_not_running`: `host-unavailable`,
      // with that text as the detail.
      const lookup = focusReader('herdr', runner())
      const panes = livePanesOrNull(query, recall(query), lookup.read)
      if (panes === null) return lookup.failure()!
      const target = panes[0]
      if (target === undefined) return noSessionToFocus(query)
      if (!act) return FOCUSED
      const run = { cwd: query.cwd, timeoutMs: 10_000 }
      const ws = focusMove(
        'herdr',
        runner(),
        herdrWorkspaceFocusArgv(target.workspaceId, opts.session),
        run,
      )
      if (!ws.ok) return ws
      return focusMove('herdr', runner(), herdrTabFocusArgv(target.tabId, opts.session), run)
    }),
    capture(query: FindQuery): string | null {
      const target = livePanes(query)[0]
      if (target === undefined) return null
      return quietRun(runner(), herdrPaneReadArgv(target.paneId, opts.session), {
        cwd: query.cwd,
        timeoutMs: 10_000,
      })
    },
    close(query: FindQuery): boolean {
      try {
        // Closing is destructive: a session whose pane was never remembered is left open
        // rather than closing whichever pane is first at its cwd. `livePanes` drops a
        // remembered id that now sits at another cwd (herdr reissued it). Without a session
        // id, close only when exactly one pane at the cwd runs an agent: the first pane
        // there may be a person's own shell, and any pick among several agents could close
        // another session's.
        let target: HerdrPane | undefined
        if (query.sessionId === undefined) {
          const agents = livePanes(query).filter((p) => p.agent !== null)
          target = agents.length === 1 ? agents[0] : undefined
        } else {
          const bound = recall(query)
          if (bound === null) return false
          target = livePanes(query, bound)[0]
        }
        if (target === undefined) return false
        return (
          runner().run(herdrPaneCloseArgv(target.paneId, opts.session), {
            cwd: query.cwd,
            timeoutMs: 10_000,
          }).exitCode === 0
        )
      } catch {
        return false
      }
    },
  }
}
