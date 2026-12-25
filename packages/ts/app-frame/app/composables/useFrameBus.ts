/* oxlint-disable no-console, unicorn/no-useless-spread -- the frame reports host contract violations on the console; a spread copy is a snapshot of a collection the loop changes */
import { isDesktopRuntime } from '../utils/runtime'
import {
  isFrameMessage,
  selectFrameBusTransport,
  type FrameBusTransport,
  type FrameMessage,
} from '../utils/detachedView'
import { MAIN_SHELL_WINDOW_ID } from './useShellWindow'

/**
 * The cross-window bus that carries `detached`, `dock` and `closed` between the
 * main window and a detached view's window.
 *
 * Every message goes to the MAIN window: it is the only window that owns frames
 * to drop or restore, and a detached window never needs to hear another
 * detached window.
 *
 *   tauri      `emitTo('main', EVENT, message)`, and a window-scoped `listen`.
 *              The event name is one constant, so both ends cannot drift.
 *   broadcast  one named `BroadcastChannel`. It delivers to every OTHER context
 *              on the origin and never to the sender; receivers ignore a
 *              message that matches nothing they own.
 *   none       neither exists (an old browser, SSR): `send` is a no-op and
 *              `subscribe` never fires, which leaves a detach unacknowledged
 *              and so rolled back by its timeout rather than half-applied.
 *
 * Payloads are validated on receipt ({@link isFrameMessage}); the channel is
 * same-origin but is not trusted to be well formed.
 */

/**
 * The Tauri event name.
 *
 * @experimental
 */
export const FRAME_BUS_EVENT = 'frame-bus'

/**
 * The BroadcastChannel name.
 *
 * @experimental
 */
export const FRAME_BUS_CHANNEL = 'osdlc.frame-bus'

/**
 * The message channel between the main window and its detached views. On the
 * desktop `send` reaches the main window only; in a browser it reaches every
 * other window of the same origin that has a bus. {@link createFrameBus} opens
 * one.
 *
 * @experimental
 */
export interface FrameBus {
  readonly transport: FrameBusTransport
  send(message: FrameMessage): void
  /** Listen for messages from other windows. Returns the unsubscribe. */
  subscribe(handler: (message: FrameMessage) => void): () => void
  /** Release the channel and every listener. Idempotent. */
  close(): void
}

/**
 * The slice of `@tauri-apps/api` the bus uses, injectable so a test needs no desktop.
 *
 * @experimental
 */
export interface TauriEventApi {
  emitTo(target: string, event: string, payload: unknown): Promise<void>
  listen(event: string, handler: (event: { payload: unknown }) => void): Promise<() => void>
}

/**
 * Replacements for what {@link createFrameBus} reads from the runtime. An app
 * passes none; a test uses them to choose a transport.
 *
 * @experimental
 */
export interface FrameBusOptions {
  /** Defaults to {@link isDesktopRuntime}. */
  desktop?: boolean
  /** Defaults to `globalThis.BroadcastChannel`; pass `null` to say there is none. */
  broadcastChannel?: typeof BroadcastChannel | null
  /** Defaults to a dynamic import of `@tauri-apps/api`. */
  loadTauri?: () => Promise<TauriEventApi>
  /** The label `send` addresses on desktop. */
  mainWindowId?: string
}

async function importTauri(): Promise<TauriEventApi> {
  // Dynamic, so Tauri module internals never evaluate in a browser.
  const [{ emitTo }, { getCurrentWebviewWindow }] = await Promise.all([
    import('@tauri-apps/api/event'),
    import('@tauri-apps/api/webviewWindow'),
  ])
  return {
    emitTo: (target, event, payload) => emitTo(target, event, payload),
    listen: (event, handler) => getCurrentWebviewWindow().listen(event, handler),
  }
}

/**
 * Open this window's {@link FrameBus}: Tauri events on the desktop,
 * `BroadcastChannel` in a browser, and with neither a bus that delivers
 * nothing. A payload that is not a {@link FrameMessage} is dropped. Call
 * `close` when the window is done with it.
 *
 * @experimental
 */
export function createFrameBus(options: FrameBusOptions = {}): FrameBus {
  const Channel =
    options.broadcastChannel === undefined
      ? typeof BroadcastChannel === 'undefined'
        ? null
        : BroadcastChannel
      : options.broadcastChannel
  const transport = selectFrameBusTransport({
    desktop: options.desktop ?? isDesktopRuntime(),
    broadcastChannel: Channel !== null,
  })
  const handlers = new Set<(message: FrameMessage) => void>()
  const deliver = (payload: unknown) => {
    if (!isFrameMessage(payload)) return
    for (const handler of [...handlers]) handler(payload)
  }
  let closed = false
  const cleanups: Array<() => void> = []

  if (transport === 'broadcast') {
    const channel = new Channel!(FRAME_BUS_CHANNEL)
    channel.onmessage = (event) => deliver(event.data)
    cleanups.push(() => channel.close())
    return finish((message) => channel.postMessage(message))
  }

  if (transport === 'tauri') {
    const load = options.loadTauri ?? importTauri
    const main = options.mainWindowId ?? MAIN_SHELL_WINDOW_ID
    const api = load()
    // `listen` resolves later; a close before then must still unlisten.
    void api
      .then((a) => a.listen(FRAME_BUS_EVENT, (event) => deliver(event.payload)))
      .then((off) => {
        if (closed) off()
        else cleanups.push(off)
      })
      .catch((error) => console.error('[frame-bus] listen failed:', error))
    return finish((message) => {
      void api
        .then((a) => a.emitTo(main, FRAME_BUS_EVENT, message))
        .catch((error) => console.error('[frame-bus] emitTo failed:', error))
    })
  }

  return finish(() => {})

  function finish(post: (message: FrameMessage) => void): FrameBus {
    return {
      transport,
      send(message) {
        if (!closed) post(message)
      },
      subscribe(handler) {
        handlers.add(handler)
        return () => handlers.delete(handler)
      },
      close() {
        if (closed) return
        closed = true
        handlers.clear()
        for (const cleanup of cleanups.splice(0)) cleanup()
      },
    }
  }
}
