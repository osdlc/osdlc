/**
 * Otty (darwin only): a tab on `cwd` running a command, found again by a tag
 * in its title: derived from the caller's session id when the launch has one, else
 * from `cwd`. Research: `docs/planning/research/otty.md`
 * (otty 1.5.4; the app was not running, so every JSON shape here is DOCS-ONLY:
 * `--help` names the flags but `pane list --json` output was never observed).
 *
 * Otty's control CLI needs the running app; without it every command exits
 * nonzero with "Cannot connect to Otty ... Is Otty running?" (observed). So
 * send/find/focus/capture treat any nonzero exit as "no session" and never throw.
 *
 * `--help` does not show whether `pane list` carries a cwd, so a pane matches when a
 * cwd-like field equals `cwd` OR any string field contains {@link ottyTag}, which
 * `terminal()` appends to the tab title. A request with a session id matches by the
 * id's tag alone (or, for a tab opened before ids were tagged, the cwd's tag), never by
 * a bare cwd field: that would reach another session's pane in the same directory. Whether `pane list` exposes the title is also
 * unverified (`docs/planning/research/otty.md`). `send` goes only to a pane carrying the tag (one this host
 * opened) AND showing an agent in the foreground: the tag stays in the tab title
 * after the agent exits, and the tab then holds a plain shell, where the pointer
 * would run as a command. It goes only when exactly one such pane is left. A pane that does not name its foreground process is
 * therefore never sent to and `find` reports it not alive, so a caller falls
 * back to another route.
 */

import { failureText, ran, resolveRunner, type CommandRunner } from '@osdlc/command-seam'
import { delivery } from '../util.ts'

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
} from '../contract.ts'
import { sessionViaTerminal } from '../harness.ts'
import {
  ottyCaptureArgv,
  ottyCloseArgv,
  ottyCreateArgv,
  ottyFocusArgv,
  ottyListArgv,
  ottySendArgv,
  parseOttyPanes,
} from './otty-argv.ts'

export * from './otty-argv.ts'

/**
 * The Otty host: opens tabs in the Otty app through the `otty` binary, which must be on PATH; the app must be running.
 * darwin only. Keeps no state of its own; tabs are found again by a tag in their title.
 */
export function makeOttyHost(
  opts: {
    runner?: CommandRunner | undefined
    available?: (() => boolean) | undefined
  } = {},
): Host {
  const runner = () => resolveRunner('otty', opts.runner)
  /** `pane list --json` output for `cwd`, or null (also when the app is not running). */
  const listOutput = (cwd: string, read: HostRead = quietRead(runner())): string | null =>
    read(ottyListArgv(), { cwd, timeoutMs: 10_000 })
  /** The panes for the request (tagged ones only when `taggedOnly`), in listed order. */
  const resolvePanes = (
    target: FindQuery,
    pick: { taggedOnly?: boolean; agentOnly?: boolean; idOnly?: boolean } = {},
  ): string[] => {
    const out = listOutput(target.cwd)
    return out === null
      ? []
      : parseOttyPanes(out, target.cwd, { ...pick, sessionId: target.sessionId })
  }
  return {
    name: 'otty',
    platforms: ['darwin'],
    available() {
      if (opts.available !== undefined) return opts.available()
      return supportsPlatform(this) && onPath('otty')
    },
    terminal(req) {
      const res = runner().run(ottyCreateArgv(req), { cwd: req.cwd, timeoutMs: 60_000 })
      if (!ran(res)) throw new Error(`otty tab new failed: ${failureText(res)}`)
      return 0
    },
    session: sessionViaTerminal,
    send(req: SendRequest): SendReceipt {
      // Otty has no delivery confirmation, so ack is always false. Only a tagged tab that shows
      // an agent, and only when exactly one is left: any pick among several could reach
      // another session.
      try {
        const [pane, ...others] = resolvePanes(req, { taggedOnly: true, agentOnly: true })
        if (pane === undefined || others.length > 0) return { accepted: false, ack: false }
        const res = runner().run(ottySendArgv(pane, req.text), { cwd: req.cwd, timeoutMs: 15_000 })
        return delivery(res)
      } catch {
        return { accepted: false, ack: false }
      }
    },
    find(query: FindQuery): FoundSession[] {
      const out = listOutput(query.cwd)
      if (out === null) return []
      const pick = { sessionId: query.sessionId }
      // No harness identity and no output-recency signal are documented. A pane
      // is alive only while it shows an agent in the foreground: the tab outlives
      // the agent, as a shell. The agent pane is returned when there is one, so
      // `alive` describes the pane whose handle is returned.
      const agentPane = parseOttyPanes(out, query.cwd, { ...pick, agentOnly: true })[0]
      const pane = agentPane ?? parseOttyPanes(out, query.cwd, pick)[0]
      if (pane === undefined) return []
      return [
        {
          cwd: query.cwd,
          harness: null,
          alive: agentPane !== undefined,
          lastOutputAt: null,
          handle: pane,
        },
      ]
    },
    ...focusParts((query, act) => {
      const lookup = focusReader('otty', runner())
      const out = listOutput(query.cwd, lookup.read)
      if (out === null) return lookup.failure()!
      const pane = parseOttyPanes(out, query.cwd, { sessionId: query.sessionId })[0]
      if (pane === undefined) return noSessionToFocus(query)
      if (!act) return FOCUSED
      return focusMove('otty', runner(), ottyFocusArgv(pane), { cwd: query.cwd, timeoutMs: 10_000 })
    }),
    capture(query: FindQuery): string | null {
      const [pane] = resolvePanes(query)
      if (pane === undefined) return null
      return quietRun(runner(), ottyCaptureArgv(pane), { cwd: query.cwd, timeoutMs: 10_000 })
    },
    close(query: FindQuery): boolean {
      // Closing is destructive: with a session id only that session's own tab closes. The
      // cwd-tagged tab may belong to another launch at the same cwd that carried no id.
      // Without an id, every id-less launch at the cwd carries the same tag, so close only
      // when exactly one tab does: any pick among several could close another session's.
      const out = listOutput(query.cwd)
      if (out === null) return false
      const panes = parseOttyPanes(out, query.cwd, {
        taggedOnly: true,
        idOnly: true,
        sessionId: query.sessionId,
      })
      const pane = query.sessionId !== undefined || panes.length === 1 ? panes[0] : undefined
      if (pane === undefined) return false
      return quietRun(runner(), ottyCloseArgv(pane), { cwd: query.cwd, timeoutMs: 10_000 }) !== null
    },
  }
}
