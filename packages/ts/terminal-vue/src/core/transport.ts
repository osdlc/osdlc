/**
 * The seam between the client and the host: the same operations over Tauri IPC
 * (`createTauriTransport`) and a WebSocket (`createWsTransport`), authenticated by a
 * per-boot token or, behind web access, the same-origin cookie.
 * Shapes follow the `terminal-host` crate's adapters.
 */
import type { Frame } from './frame.ts'
import type { AttachReply } from './frame.ts'

export type { AttachReply }

export interface Profile {
  id: string
  name?: string
  path: string
  args?: string[]
  [extra: string]: unknown
}

export interface SpawnRequest {
  profile?: string
  command?: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  cols?: number
  rows?: number
  title?: string
}

export interface ExitInfo {
  code: number | null
  signal: string | null
}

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

export interface AttachHandlers {
  /** One frame per call, in stream order, after the attach reply. */
  onFrame(frame: Frame): void
  /** The channel or socket ended, whether by `detach`, the host or the network. */
  onClose?(): void
}

export interface TerminalTransport {
  profiles(): Promise<Profile[]>
  spawn(request: SpawnRequest): Promise<SessionInfo>
  list(): Promise<SessionInfo[]>
  attach(id: string, handlers: AttachHandlers): Promise<TransportAttachment>
  kill(id: string, signal?: number): Promise<void>
}
