/**
 * `TerminalService`: what other modules use to open, drive and find terminals Obtained with `ctx.use(TerminalServiceKey)`, or
 * listed in a module's `inject`.
 */
import type { SessionInfo } from '../core/transport.ts'
import type { SplitDirection } from '../core/layout.ts'

/**
 * Options for opening a terminal through the service.
 *
 * @experimental
 */
export interface OpenTerminalOptions {
  /**
   * A host profile id. Default: the `defaultProfile` setting if the host lists it,
   * else the host's default (none with `command`).
   */
  profile?: string
  cwd?: string
  /** Run this instead of the profile's shell. */
  command?: string
  args?: string[]
  env?: Record<string, string>
  /** Tab title until the shell reports one. */
  title?: string
  /** Where it opens. Only the bottom panel exists so far; the stage tab comes later. */
  location?: 'panel'
  /** Show the panel and focus the terminal. Default true. */
  focus?: boolean
  /** Split the focused terminal instead of opening a new tab. */
  split?: SplitDirection
}

/**
 * A terminal the service opened: its session id.
 *
 * @experimental
 */
export interface OpenedTerminal {
  sessionId: string
}

/**
 * The event the service emits after it opens a terminal.
 *
 * @experimental
 */
export interface DidOpenEvent {
  sessionId: string
  cwd: string
  title: string
}

/**
 * What other modules use to open, drive and find terminals.
 *
 * @experimental
 */
export interface TerminalService {
  open(options?: OpenTerminalOptions): Promise<OpenedTerminal>
  /**
   * Type into a session as if at the keyboard (with `execute`, a trailing carriage
   * return runs it). Waits for the panel to attach the session; rejects if it
   * does not within a few seconds.
   */
  sendText(sessionId: string, text: string, options?: { execute?: boolean }): Promise<void>
  /** Every session the host holds, whether or not this window shows it. */
  list(): Promise<SessionInfo[]>
  /** Show the panel and focus a session (the focused one when omitted). */
  focus(sessionId?: string): void
  /** A terminal opened through `open` or the panel's own commands. Returns the unsubscribe. */
  onDidOpen(listener: (event: DidOpenEvent) => void): () => void
}
