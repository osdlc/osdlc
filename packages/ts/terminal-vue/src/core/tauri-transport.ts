/**
 * The desktop transport: `plugin:terminal|<op>` commands, a `Channel` that
 * delivers each frame as a raw binary message, and a raw-body `write`
 * (the `terminal-host` crate's IPC adapter).
 */
import { decodeAttachReply, decodeFrame } from './frame.ts'
import type {
  AttachHandlers,
  Profile,
  SessionInfo,
  SpawnRequest,
  TerminalTransport,
  TransportAttachment,
} from './transport.ts'

/**
 * The slice of `@tauri-apps/api/core` the transport uses. The host passes its
 * own `invoke` and `Channel`; this package never imports `@tauri-apps/api`.
 *
 * @experimental
 */
export interface TauriApi {
  invoke<T>(cmd: string, args?: unknown, options?: { headers: Record<string, string> }): Promise<T>
  Channel: new <T>() => { onmessage: (response: T) => void }
}

/**
 * The `invoke` and `Channel` of the host, and an optional error hook.
 *
 * @experimental
 */
export interface TauriTransportOptions extends TauriApi {
  /** Called when a fire-and-forget command (write, resize, ack), a detach or a frame decode fails. Default `console.warn`. */
  onError?(op: string, error: unknown): void
}

/**
 * Whether this page runs inside a Tauri webview (it reads the `__TAURI_INTERNALS__` window global).
 *
 * @experimental
 */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/** Raw responses arrive as an `ArrayBuffer`, or a typed array on some platforms. */
function toBytes(data: ArrayBuffer | ArrayBufferView | number[]): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  return Uint8Array.from(data)
}

const command = (op: string) => `plugin:terminal|${op}`

/**
 * The desktop transport. The host passes its own `invoke` and `Channel` from `@tauri-apps/api/core`.
 *
 * @experimental
 */
export function createTauriTransport(options: TauriTransportOptions): TerminalTransport {
  const api: TauriApi = { invoke: options.invoke, Channel: options.Channel }
  // A failed write, ack or detach has no caller to throw to; the session's Exit frame tells the user.
  // oxlint-disable-next-line no-console
  const onError = options.onError ?? ((op, e) => console.warn(`[terminal] ${op} failed`, e))

  return {
    profiles: () => api.invoke<Profile[]>(command('profiles')),
    spawn: (request: SpawnRequest) => api.invoke<SessionInfo>(command('spawn'), { request }),
    list: () => api.invoke<SessionInfo[]>(command('list')),
    kill: (id, signal) => api.invoke<void>(command('kill'), { id, signal }),

    async attach(id: string, handlers: AttachHandlers): Promise<TransportAttachment> {
      const channel = new api.Channel<ArrayBuffer>()
      // A frame that does not decode ends the stream, as on the WebSocket
      // transport: report it, tell the client it closed, ignore what follows.
      let broken = false
      // The host keeps the attachment until told otherwise, so a broken stream
      // must be detached too. The attachment id is known only once `attach`
      // resolves; a frame can break the stream before that.
      let attached: number | undefined
      const dropAttachment = () => {
        if (attached === undefined) return
        api
          .invoke<void>(command('detach'), { id, attachmentId: attached })
          // The stream is already broken and reported as 'decode'; a host
          // that has forgotten the session answers with an error that is noise.
          .catch(() => {})
      }
      channel.onmessage = (message) => {
        if (broken) return
        try {
          handlers.onFrame(decodeFrame(toBytes(message)))
        } catch (error) {
          broken = true
          onError('decode', error)
          dropAttachment()
          handlers.onClose?.()
        }
      }
      const raw = await api.invoke<ArrayBuffer>(command('attach'), { id, channel })
      const { reply, snapshot } = decodeAttachReply(toBytes(raw))
      const attachmentId = reply.attachmentId
      attached = attachmentId
      if (broken) dropAttachment()

      // Each `write` is its own invoke, and Tauri does not promise that
      // concurrent invokes arrive in order, so keystrokes are chained.
      let writes: Promise<unknown> = Promise.resolve()
      const fire = (op: string, run: () => Promise<unknown>) => {
        writes = writes.then(run).catch((e) => onError(op, e))
      }

      return {
        reply,
        snapshot,
        write: (data) =>
          fire('write', () =>
            api.invoke(command('write'), data, {
              headers: { id, attachment: String(attachmentId) },
            }),
          ),
        resize: (cols, rows) =>
          fire('resize', () => api.invoke(command('resize'), { id, attachmentId, cols, rows })),
        ack: (bytes) => fire('ack', () => api.invoke(command('ack'), { id, attachmentId, bytes })),
        focus: () => api.invoke<void>(command('focus'), { id, attachmentId }),
        async detach() {
          // A broken stream was detached and reported closed when it broke.
          if (broken) return
          // The channel has no close; detaching on the host drops its sink.
          // Never rejects, as on the WebSocket transport. A host that already
          // dropped the session (it exited and was killed) answers `no session`.
          try {
            await api.invoke<void>(command('detach'), { id, attachmentId })
          } catch (error) {
            if (!String(error instanceof Error ? error.message : error).startsWith('no session '))
              onError('detach', error)
          }
          handlers.onClose?.()
        },
      }
    },
  }
}
