/**
 * The seam between the client and the host: the same operations over Tauri IPC
 * (`createTauriTransport`) and a WebSocket (`createWsTransport`), authenticated by a
 * per-boot token or, behind web access, the same-origin cookie.
 * Shapes follow the `terminal-host` crate's adapters.
 */
import type { Frame } from './frame.ts'
import type { AttachReply } from './frame.ts'

export type { AttachReply }

/** A shell the host can start. */
export interface Profile {
  id: string
  name?: string
  path: string
  args?: string[]
  [extra: string]: unknown
}

/**
 * What `spawn` takes: a profile or a command, and optionally a size, a
 * directory, an environment and a title.
 */
export interface SpawnRequest {
  /** A `Profile.id`. */
  profile?: string
  /** A program to run. The host ignores it when `profile` is set. */
  command?: string
  /** Arguments for `command`; for a profile, only when it takes them. */
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  cols?: number
  rows?: number
  title?: string
}

/** How a session ended: an exit code or a signal name. */
export interface ExitInfo {
  code: number | null
  signal: string | null
}

/** A session the host runs: its id, process, directory, size and last command. */
export interface SessionInfo {
  id: string
  pid: number
  cwd: string
  title: string
  cols: number
  rows: number
  exit: ExitInfo | null
  lastCommand: string | null
  lastExit: number | null
  foregroundPid: number | null
  attachments: number
}

/** One window's live view of a session. */
export interface TransportAttachment {
  readonly reply: AttachReply
  /** The bytes that redraw the session. Write them before any streamed frame. */
  readonly snapshot: Uint8Array
  /** Raw stdin, in call order. */
  write(data: Uint8Array): void
  resize(cols: number, rows: number): void
  /** Bytes the client has processed since its last ack. */
  ack(bytes: number): void
  /** This attachment now owns the PTY size and governs flow control. */
  focus(): Promise<void>
  detach(): Promise<void>
}

/** The callbacks a transport calls for an attachment: each frame, and the end of the stream. */
export interface AttachHandlers {
  /**
   * One frame per call, in stream order. The snapshot comes before all of them,
   * but a Tauri channel can deliver a frame before `attach` resolves.
   */
  onFrame(frame: Frame): void
  /** The channel or socket ended, whether by `detach`, the host or the network. */
  onClose?(): void
}

/** The host contract every transport implements: list profiles and sessions, spawn, kill and attach. */
export interface TerminalTransport {
  profiles(): Promise<Profile[]>
  spawn(request: SpawnRequest): Promise<SessionInfo>
  list(): Promise<SessionInfo[]>
  attach(id: string, handlers: AttachHandlers): Promise<TransportAttachment>
  kill(id: string, signal?: number): Promise<void>
}
