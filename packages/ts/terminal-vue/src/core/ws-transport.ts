/**
 * The browser transport: JSON `POST /api/terminal/<op>` for control calls and a
 * binary WebSocket per attachment (the `terminal-host` crate's HTTP adapter).
 *
 * Two ways to authenticate, one per server mode of the host's router:
 * - token mode (the dev server, a loopback server): every call carries the
 *   per-boot token, in the `x-terminal-token` header, or on the WebSocket URL,
 *   which a browser cannot give headers.
 * - cookie mode (guarded: behind a web-access server): no token. The
 *   same-origin `web_access_<port>` cookie the guard set authenticates both the
 *   fetches (default credentials) and the WebSocket handshake.
 */
import { clientFrame, decodeAttachReply, decodeFrame } from './frame.ts'
import type {
  AttachHandlers,
  Profile,
  SessionInfo,
  SpawnRequest,
  TerminalTransport,
  TransportAttachment,
} from './transport.ts'

/**
 * What the transports need of `fetch`: a plain call signature, not
 * `typeof fetch`, which under Bun's types also demands `fetch.preconnect`.
 *
 * @experimental
 */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

/**
 * Options of `createWsTransport`: the fetch and WebSocket implementations to use.
 *
 * @experimental
 */
export interface WsTransportOptions {
  /** Default the global `fetch`. */
  fetch?: FetchLike
  /** Default the global `WebSocket`. */
  WebSocket?: typeof WebSocket
}

/**
 * A failed call to the host: `status` is the response status and, for a control call, the message is
 * the body's `error`, else its text or the status text. `status` is 0 when the attach socket failed or closed before
 * the attach reply: a browser does not say why a handshake was refused.
 *
 * @experimental
 */
export class TerminalHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'TerminalHttpError'
  }
}

/**
 * `baseUrl` is the server's origin, e.g. `http://127.0.0.1:4801`. Without a
 * `token` nothing is sent but the page's cookies (cookie mode); the page must
 * then be same-origin with `baseUrl`.
 *
 * @experimental
 */
export function createWsTransport(
  baseUrl: string,
  token?: string,
  options: WsTransportOptions = {},
): TerminalTransport {
  const base = baseUrl.replace(/\/+$/, '')
  const doFetch: FetchLike = options.fetch ?? ((...args) => globalThis.fetch(...args))
  const Socket = options.WebSocket ?? globalThis.WebSocket

  async function call<T>(op: string, body?: unknown): Promise<T> {
    const res = await doFetch(`${base}/api/terminal/${op}`, {
      method: 'POST',
      headers: {
        ...(token === undefined ? {} : { 'x-terminal-token': token }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (!res.ok) {
      // The body is read once: JSON `{ error }`, or plain text (the host's guard refusals).
      const text = await res.text().catch(() => '')
      let message = text || res.statusText
      try {
        const err = JSON.parse(text) as { error?: string } | null
        message = err?.error ?? res.statusText
      } catch {}
      throw new TerminalHttpError(res.status, message)
    }
    return res.status === 204 ? (undefined as T) : ((await res.json()) as T)
  }

  return {
    profiles: () => call<Profile[]>('profiles'),
    spawn: (request: SpawnRequest) => call<SessionInfo>('spawn', request),
    list: () => call<SessionInfo[]>('list'),
    kill: (id, signal) => call<void>('kill', { id, signal }),

    attach(id: string, handlers: AttachHandlers): Promise<TransportAttachment> {
      const wsBase = base.replace(/^http/, 'ws')
      const socket = new Socket(
        `${wsBase}/api/terminal/attach?id=${encodeURIComponent(id)}${
          token === undefined ? '' : `&token=${encodeURIComponent(token)}`
        }`,
      )
      socket.binaryType = 'arraybuffer'

      return new Promise((resolve, reject) => {
        let attached: TransportAttachment | undefined
        const send = (bytes: Uint8Array) => {
          if (socket.readyState === Socket.OPEN) socket.send(bytes as Uint8Array<ArrayBuffer>)
        }

        const fail = (error: unknown) => {
          // Before the reply: reject the attach. After: closing ends the stream,
          // and `onClose` is how the client learns of it.
          if (!attached) reject(error)
          socket.close()
        }

        socket.onmessage = (event: MessageEvent) => {
          try {
            onMessage(event)
          } catch (error) {
            fail(error)
          }
        }
        const onMessage = (event: MessageEvent) => {
          const bytes = new Uint8Array(event.data as ArrayBuffer)
          if (!attached) {
            // The first message is the attach reply; every later one is a frame.
            const { reply, snapshot } = decodeAttachReply(bytes)
            const attachmentId = reply.attachmentId
            attached = {
              reply,
              snapshot,
              write: (data) => send(clientFrame({ type: 'Input', data })),
              resize: (cols, rows) => send(clientFrame({ type: 'Resize', cols, rows })),
              ack: (n) => send(clientFrame({ type: 'Ack', bytes: BigInt(n) })),
              focus: () => call<void>('focus', { id, attachmentId }),
              async detach() {
                // Closing the socket detaches.
                socket.close()
              },
            }
            resolve(attached)
            return
          }
          handlers.onFrame(decodeFrame(bytes))
        }
        socket.onclose = () => {
          if (!attached)
            reject(new TerminalHttpError(0, 'the terminal socket closed before the attach reply'))
          else handlers.onClose?.()
        }
        socket.onerror = () => {
          if (!attached) reject(new TerminalHttpError(0, 'the terminal socket failed to open'))
        }
      })
    },
  }
}
