/**
 * VS Code, Cursor and Windsurf through the companion extension (`sdlc-host`;
 * design in `docs/planning/research/vscode.md`). Each window runs a private
 * socket server and registers it; this host picks the window whose workspace
 * folder contains `cwd`.
 *
 * A window is never opened unasked: when none has `cwd`, `terminal`/`session`
 * throw telling the person to open it. `send` cannot know whether the input
 * was consumed (`sendText` reports nothing), so a receipt is `accepted` and
 * never `ack`. There is no `capture` part: the published extension API has no
 * read-back for arbitrary terminals.
 *
 * `open` carries the caller's session id and the extension binds the terminal to it;
 * `send`, `focus`, `find` and `close` pass it back, so two sessions in one folder
 * reach two terminals. The extension answers a request for a session id no terminal
 * is bound to from terminals bound to none (opened before ids were passed), never
 * another session's.
 */

import { isWithin } from '../util.ts'
import { field, isRecord } from '../json.ts'

import { FOCUSED, focusParts, noSessionToFocus, notFocused } from '../contract.ts'
import type {
  CommandRequest,
  FindQuery,
  FoundSession,
  Host,
  SendReceipt,
  SendRequest,
  SessionListing,
} from '../contract.ts'
import { sessionViaTerminal } from '../harness.ts'
import { commandArgv } from '../command-line.ts'
import { registryDirOf, type HostStateOptions } from './registry.ts'

import {
  liveWindows,
  PING_TIMEOUT_MS,
  NO_REPLY,
  TIMED_OUT,
  subprocessTransport,
  windowForCwd,
  type VscodeReply,
  type VscodeTransport,
  type VscodeWindow,
} from './vscode-client.ts'

/** The request field naming the session, when the caller has one. */
function sessionField(target: { sessionId?: string | undefined }): { sessionId?: string } {
  return target.sessionId === undefined ? {} : { sessionId: target.sessionId }
}

/** One terminal of a window's `list` reply. */
interface ListedTerminal {
  id: string
  cwd: string
  /** The session id the extension bound the terminal to, or null. */
  sessionId: string | null
}

/** The terminals in a `list` reply, or null when the window refused or the reply holds no list. */
function listedTerminals(reply: VscodeReply): ListedTerminal[] | null {
  const terminals = reply.ok ? field(reply.result, 'terminals') : null
  if (!Array.isArray(terminals)) return null
  const out: ListedTerminal[] = []
  for (const t of terminals) {
    if (!isRecord(t)) continue
    const { id, cwd, sessionId } = t
    if (typeof id !== 'string' || typeof cwd !== 'string') continue
    out.push({ id, cwd, sessionId: typeof sessionId === 'string' ? sessionId : null })
  }
  return out
}

/** `alive` is "a terminal is open there"; the API cannot tell an agent from a shell. */
function toFound(t: ListedTerminal, cwd: string): FoundSession {
  return {
    cwd,
    harness: null,
    alive: true,
    lastOutputAt: null,
    handle: t.id,
    sessionId: t.sessionId,
  }
}

/**
 * The VS Code host (also Cursor and Windsurf): opens terminals through the companion extension (`sdlc-host`)
 * running in the window that has `cwd` open. All platforms; available when a registered window answers a ping.
 * Reads the windows the extension registered under `runtimeDir`/`registryDir` ({@link HostStateOptions}).
 *
 * @experimental needs the `sdlc-host` companion extension, which is not published yet.
 */
export function makeVscodeHost(
  opts: {
    /** Replaces the registry scan + reachability probe in `available()`. */
    available?: (() => boolean) | undefined
    /** Replaces the registry read. */
    windows?: (() => VscodeWindow[]) | undefined
    transport?: VscodeTransport | undefined
  } & HostStateOptions,
): Host {
  const registryDir = registryDirOf('vscode', opts)
  const windows = () => (opts.windows ?? (() => liveWindows(registryDir)))()
  let defaultTransport: VscodeTransport | undefined
  const transport = (): VscodeTransport =>
    opts.transport ?? (defaultTransport ??= subprocessTransport())

  /**
   * One request for a part that never throws: a transport that throws, or gives no reply object,
   * is a window that did not answer.
   */
  const ask = (w: VscodeWindow, body: Record<string, unknown>, timeoutMs?: number): VscodeReply => {
    try {
      const reply: unknown = transport()(w, body, timeoutMs)
      return isRecord(reply) ? (reply as VscodeReply) : { ok: false, error: 'no reply' }
    } catch (thrown) {
      return { ok: false, error: thrown instanceof Error ? thrown.message : String(thrown) }
    }
  }

  /** The listed terminals a query addresses, as `find` returns them. */
  const matching = (query: FindQuery, terminals: ListedTerminal[]): FoundSession[] => {
    const found: FoundSession[] = []
    const ofSession: FoundSession[] = []
    for (const t of terminals) {
      if (!isWithin(t.cwd, query.cwd)) continue
      // Bound to another session: not the one asked about.
      if (t.sessionId !== null && query.sessionId !== undefined && t.sessionId !== query.sessionId)
        continue
      const session = toFound(t, query.cwd)
      found.push(session)
      if (t.sessionId !== null) ofSession.push(session)
    }
    // The session's own terminal when there is one; else (opened before ids were passed) those at the cwd.
    return query.sessionId !== undefined && ofSession.length > 0 ? ofSession : found
  }

  return {
    name: 'vscode',
    platforms: 'all',
    available() {
      if (opts.available !== undefined) return opts.available()
      // The transport is synchronous, so windows are pinged one after another, each on a short limit.
      return windows().some((w) => ask(w, { op: 'ping' }, PING_TIMEOUT_MS).ok)
    },
    terminal(req: CommandRequest): number {
      const w = windowForCwd(windows(), req.cwd)
      if (w === null) {
        throw new Error(
          `no VS Code window has ${req.cwd} open — open it, with the sdlc-host extension installed`,
        )
      }
      const reply = transport()(w, {
        op: 'open',
        cwd: req.cwd,
        title: req.title,
        argv: commandArgv(req),
        ...(req.sessionId === undefined ? {} : { sessionId: req.sessionId }),
      })
      if (!reply.ok)
        throw new Error(`vscode window (${w.app}, pid ${w.pid}) refused open: ${reply.error}`)
      return 0
    },
    session: sessionViaTerminal,
    send(req: SendRequest): SendReceipt {
      const w = windowForCwd(windows(), req.cwd)
      if (w === null) return { accepted: false, ack: false }
      const reply = ask(w, {
        op: 'send',
        cwd: req.cwd,
        text: req.text,
        ...sessionField(req),
      })
      // The extension may act on a request it has not answered.
      if (!reply.ok && (reply.error === TIMED_OUT || reply.error === NO_REPLY)) {
        return { accepted: true, ack: false, uncertain: true }
      }
      return { accepted: reply.ok && field(reply.result, 'accepted') === true, ack: false }
    },
    find(query: FindQuery): FoundSession[] {
      const w = windowForCwd(windows(), query.cwd)
      if (w === null) return []
      return matching(query, listedTerminals(ask(w, { op: 'list' })) ?? [])
    },
    list(): SessionListing {
      // Every terminal of every registered window, with the cwd and session id the extension
      // reports. A window that does not answer may hide terminals.
      const sessions: FoundSession[] = []
      let complete = true
      for (const w of windows()) {
        const terminals = listedTerminals(ask(w, { op: 'list' }))
        if (terminals === null) complete = false
        else sessions.push(...terminals.map((t) => toFound(t, t.cwd)))
      }
      return { sessions, complete }
    },
    ...focusParts((query, act) => {
      const w = windowForCwd(windows(), query.cwd)
      if (w === null) {
        return notFocused('host-unavailable', `No VS Code window has ${query.cwd} open.`)
      }
      // A reply that is not ok does not say whether the window was reached or the extension
      // refused, so both calls give it the same reason.
      const noAnswer = (reply: { ok: false; error: string }) =>
        notFocused('host-unavailable', 'The VS Code window did not answer the request.', {
          detail: reply.error,
        })
      if (!act) {
        // The terminals `find` reports, by the same rule: the extension applies its own when
        // it brings one forward.
        const reply = ask(w, { op: 'list' })
        if (!reply.ok) return noAnswer(reply)
        return matching(query, listedTerminals(reply) ?? []).length > 0
          ? FOCUSED
          : noSessionToFocus(query)
      }
      const reply = ask(w, { op: 'focus', cwd: query.cwd, ...sessionField(query) })
      if (!reply.ok) return noAnswer(reply)
      return field(reply.result, 'focused') === true ? FOCUSED : noSessionToFocus(query)
    }),
    close(query: FindQuery): boolean {
      const w = windowForCwd(windows(), query.cwd)
      if (w === null) return false
      const reply = ask(w, { op: 'close', cwd: query.cwd, ...sessionField(query) })
      return reply.ok && field(reply.result, 'closed') === true
    },
  }
}
