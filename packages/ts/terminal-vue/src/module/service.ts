/**
 * `TerminalService`: what other modules use to open, drive and find terminals. The module
 * provides it under `TerminalServiceKeys.service`; another module gets it with `ctx.use` on that
 * key, or lists the key in its `inject`.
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
   * else the host's default. Not used with `command`.
   */
  profile?: string
  cwd?: string
  /** Run this program, with `args`, instead of a profile's shell. */
  command?: string
  args?: string[]
  env?: Record<string, string>
  /** Tab title until the shell reports one. */
  title?: string
  /** Where it opens. Only the bottom panel exists so far; the stage tab comes later. */
  location?: 'panel'
  /**
   * Show the panel. Default true. Whether the new terminal takes keyboard focus is up to the
   * panel component; `TerminalService.focus` gives it that.
   */
  focus?: boolean
  /** Split the focused terminal instead of opening a new tab, unless its tab is in a window of its own. */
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
  /** A terminal opened through `open` or the panel's own commands (new, split, reopen). Returns the unsubscribe. */
  onDidOpen(listener: (event: DidOpenEvent) => void): () => void
}
