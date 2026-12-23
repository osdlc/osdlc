/* oxlint-disable no-console, unicorn/no-useless-spread -- the frame reports host contract violations on the console; a spread copy is a snapshot of a collection the loop changes */
/**
 * The shell channel — one message bus that spans every window of an app.
 *
 * # The problem this exists to solve
 *
 * Each window — the workbench, a focused window, a surface window — is its own
 * JS realm: a separate webview under Tauri, a separate `window` in a browser, so
 * each has its own copy of every module singleton and every `useState` the frame
 * owns. That is correct for anything a window IS (its identity, its strip
 * position, its pane widths) and WRONG for anything the *app* is.
 *
 * Appearance is the clearest case: the user does not have a theme *per window*,
 * they have a theme, and changing it in the settings surface left the workbench
 * behind it on the old one. Settings namespaces had the same hole from the other
 * end — the value was written to the real backend, so a window that reloaded got
 * it, and a window that was already open did not.
 *
 * So the missing piece was never storage — both halves persist fine — it was
 * **notification**. This module is that, and only that.
 *
 * # Two backends, one contract
 *
 * A backend is a way to get a message out of this realm and into the others.
 * The right one is picked from the runtime ({@link defaultShellChannelBackend}),
 * and a host or a test can install its own ({@link setShellChannelBackend}) —
 * the same seam shape `setAppearanceStore` and `provideTransport` already have.
 *
 *   - **Tauri** — `emit`/`listen` on the core event system. The emit goes to
 *     Rust, which fans it out to every webview, and that is the only path that
 *     works on the desktop: separate `WebviewWindow`s are separate browsing
 *     context groups, so `BroadcastChannel` never delivers between them and
 *     `storage` events do not fire across them either. Covered by
 *     `core:event:default`, which every product's `core:default` already grants,
 *     so this needs no capability change.
 *   - **Browser** — `BroadcastChannel`, which is exactly this, natively, for
 *     same-origin windows and tabs.
 *   - **Neither** — an in-realm bus, which reaches nobody once origin filtering
 *     has had its say. That is the right answer when there is no second realm,
 *     and it keeps `publish` total so no call site asks whether a channel
 *     exists.
 *
 * # Echo, and why the guard is where it is
 *
 * Tauri's `emit` delivers to the emitting webview too, so a naive subscriber
 * would apply its own change and publish it straight back. Every message
 * therefore carries the id of the realm that sent it ({@link shellRealmId}) and
 * arriving messages from this realm are dropped before any handler sees them.
 *
 * That alone is not enough for {@link registerSharedState}, which both watches
 * local state and applies remote state to the SAME ref: applying would trip the
 * watcher and publish an echo that the *other* window would then apply and echo
 * back. The guard is a flag held across `apply`; the comment on its watcher in
 * {@link registerSharedState} says why that watcher must be `flush: 'sync'`.
 */
import { getCurrentScope, onScopeDispose, watch, type WatchStopHandle } from 'vue'
import { isDesktopRuntime } from '../utils/runtime'

/**
 * One message on the wire.
 *
 * @experimental
 */
export interface ShellMessage {
  /** What changed. Subscribers match on this exactly. */
  topic: string
  /** The new value. `undefined` is a pure invalidation — "re-read your source". */
  value?: unknown
  /** The realm that published it. Receivers drop their own. */
  origin: string
}

/**
 * The transport seam. A host implements this against whatever it has and
 * installs it with {@link setShellChannelBackend}; the bus only ever calls
 * `publish`/`subscribe`.
 *
 * @experimental
 */
export interface ShellChannelBackend {
  publish(message: ShellMessage): void
  /** Register a receiver. Returns its disposer. */
  subscribe(handler: (message: ShellMessage) => void): () => void
  /** Release the underlying resource, if there is one. */
  close?(): void
}

/**
 * The Tauri event name and the `BroadcastChannel` name. One string, two backends.
 *
 * @experimental
 */
export const SHELL_CHANNEL_NAME = 'shell-channel'

/**
 * This realm's id — minted once per window, never persisted, never rendered.
 * Its only job is telling this realm's own messages apart from everyone else's.
 *
 * @experimental
 */
export const shellRealmId: string = mintRealmId()

function mintRealmId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch {
    // `crypto` can be absent or throw in locked-down environments.
  }
  return `realm-${Date.now().toString(36)}-${(Math.random() * 1e9).toString(36)}`
}

// ── Backends ────────────────────────────────────────────────────────────────

/**
 * A channel with nothing on the other end.
 *
 * Not a stub, and not a no-op either: it delivers, and {@link receive} then
 * drops what it delivered because the origin is this realm's own. The net
 * effect — publish reaches nobody — is the CORRECT behaviour when there is no
 * second realm to reach (a single-window build, a prerender, a test), and
 * it is what keeps `publish` total so no call site has to ask whether a channel
 * exists. A test that needs a second realm supplies its own backend and
 * delivers a message bearing a foreign origin; that is the only way to have two
 * realms, because a realm is exactly what a module singleton is one of.
 *
 * @experimental
 */
export function createMemoryBackend(): ShellChannelBackend {
  const handlers = new Set<(message: ShellMessage) => void>()
  return {
    publish(message) {
      for (const handler of [...handlers]) handler(message)
    },
    subscribe(handler) {
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
    close() {
      handlers.clear()
    },
  }
}

/**
 * Same-origin windows and tabs, natively. The browser backend.
 *
 * @experimental
 */
export function createBroadcastChannelBackend(name = SHELL_CHANNEL_NAME): ShellChannelBackend {
  const channel = new BroadcastChannel(name)
  const handlers = new Set<(message: ShellMessage) => void>()
  channel.onmessage = (event: MessageEvent<ShellMessage>) => {
    const message = event.data
    if (!isShellMessage(message)) return
    for (const handler of [...handlers]) handler(message)
  }
  return {
    publish(message) {
      try {
        channel.postMessage(message)
      } catch (error) {
        // `publishShell` snapshots every value through JSON first, so a clone
        // failure here should be unreachable. Caught anyway, and loudly: the
        // alternative is a throw propagating out of whatever set the state.
        console.warn('[shell-channel] postMessage failed:', error)
      }
    },
    subscribe(handler) {
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
    close() {
      handlers.clear()
      channel.close()
    },
  }
}

/**
 * Tauri's core event system. Emitting goes through Rust, which is what makes it
 * reach the *other* webviews — the whole reason a browser primitive will not do.
 *
 * The `@tauri-apps/api` import is dynamic (module internals must never evaluate
 * in a browser) and therefore async, so the backend is returned ready and fills
 * in behind: publishes made before the listener attaches are queued and flushed
 * in order rather than dropped. Nothing upstream has to await a channel.
 *
 * @experimental
 */
export function createTauriEventBackend(event = SHELL_CHANNEL_NAME): ShellChannelBackend {
  const handlers = new Set<(message: ShellMessage) => void>()
  const queue: ShellMessage[] = []
  let emit: ((message: ShellMessage) => void) | null = null
  let closed = false
  let unlisten: (() => void) | null = null

  void (async () => {
    try {
      const api = await import('@tauri-apps/api/event')
      const stop = await api.listen<ShellMessage>(event, (received) => {
        const message = received.payload
        if (!isShellMessage(message)) return
        for (const handler of [...handlers]) handler(message)
      })
      if (closed) {
        stop()
        return
      }
      unlisten = stop
      emit = (message) => {
        // Caught rather than voided: `emit` rejects if the app's capability set
        // omits `core:event:allow-emit`, and an unhandled rejection per
        // published message would bury the one line that says why.
        api.emit(event, message).catch((error: unknown) => {
          console.warn('[shell-channel] emit failed:', error)
        })
      }
      for (const message of queue.splice(0)) emit(message)
    } catch (error) {
      console.error('[shell-channel] Tauri event backend unavailable:', error)
    }
  })()

  return {
    publish(message) {
      if (emit) emit(message)
      else queue.push(message)
    },
    subscribe(handler) {
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
    close() {
      closed = true
      handlers.clear()
      queue.length = 0
      unlisten?.()
      unlisten = null
    },
  }
}

/**
 * The backend this runtime gets. Desktop first, because a desktop runtime also
 * HAS `BroadcastChannel` and picking it there would be silently inert: it would
 * construct, publish and deliver nothing, which is the worst of the three.
 *
 * @experimental
 */
export function defaultShellChannelBackend(): ShellChannelBackend {
  if (isDesktopRuntime()) return createTauriEventBackend()
  if (typeof BroadcastChannel !== 'undefined') return createBroadcastChannelBackend()
  return createMemoryBackend()
}

function isShellMessage(value: unknown): value is ShellMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ShellMessage).topic === 'string' &&
    typeof (value as ShellMessage).origin === 'string'
  )
}

// ── The bus ─────────────────────────────────────────────────────────────────

type TopicHandler = (value: unknown, message: ShellMessage) => void

const topics = new Map<string, Set<TopicHandler>>()

let backend: ShellChannelBackend | null = null
let detach: (() => void) | null = null

/**
 * Resolved lazily rather than at module load: a module-scope
 * `defaultShellChannelBackend()` would construct a `BroadcastChannel` (and a
 * Tauri listener) in every process that so much as imports this file, including
 * a test that never publishes anything.
 */
function activeBackend(): ShellChannelBackend {
  if (backend) return backend
  backend = defaultShellChannelBackend()
  detach = backend.subscribe(receive)
  return backend
}

function receive(message: ShellMessage): void {
  // Our own message, come back round. Dropping it here — before any handler —
  // is what stops a shared-state slice applying its own change to itself.
  if (message.origin === shellRealmId) return
  const handlers = topics.get(message.topic)
  if (!handlers) return
  for (const handler of [...handlers]) {
    try {
      handler(message.value, message)
    } catch (error) {
      console.error(`[shell-channel] handler for "${message.topic}" threw:`, error)
    }
  }
}

/**
 * Install a backend, replacing whatever was resolved. Pass `null` to fall back
 * to {@link defaultShellChannelBackend} on next use.
 *
 * Existing topic subscriptions survive the swap — they are held here, not in
 * the backend — so a host installing its own channel late does not silently
 * unsubscribe everything registered before it.
 *
 * @experimental
 */
export function setShellChannelBackend(next: ShellChannelBackend | null): void {
  detach?.()
  detach = null
  backend?.close?.()
  backend = next
  if (backend) detach = backend.subscribe(receive)
}

/**
 * The backend in use, resolving the default if none has been installed.
 *
 * @experimental
 */
export function useShellChannel(): ShellChannelBackend {
  return activeBackend()
}

/**
 * Snapshot a value into the wire format: plain, JSON-shaped, and detached from
 * whatever reactive object it came out of.
 *
 * This is what makes the browser backend work at all. `structuredClone` — which
 * is what `postMessage` runs — throws `DataCloneError` on a Proxy exotic object,
 * and every value read off a Vue `reactive`/`ref` IS a proxy. Publishing
 * `appearance.state.value` raw therefore fails in a browser while succeeding on
 * the desktop, because Tauri's `emit` serializes through JSON and JSON reads
 * straight through a proxy.
 *
 * Normalizing here rather than at each call site also fixes the wire format at
 * the STRICTER of the two backends. The desktop already crosses a process
 * boundary as JSON, so a `Date` or a `Map` was never going to survive the trip;
 * making that true in both directions means a payload cannot work in dev and
 * quietly degrade in the shipped app.
 */
function snapshot(value: unknown): unknown {
  if (value === undefined) return undefined
  try {
    return JSON.parse(JSON.stringify(value))
  } catch (error) {
    console.warn(
      '[shell-channel] value is not JSON-serializable; publishing the topic without a value:',
      error,
    )
    return undefined
  }
}

/**
 * Announce that `topic` changed.
 *
 * `value` is the new value where there is one, and omitted where the topic is a
 * pure invalidation ("re-read your source"). Both are useful: a blob a receiver
 * can apply directly saves a round trip, and an invalidation is the honest
 * message when the backend, not the sender, owns the truth.
 *
 * Values must be JSON-serializable — see {@link snapshot}.
 *
 * @experimental
 */
export function publishShell(topic: string, value?: unknown): void {
  activeBackend().publish({ topic, value: snapshot(value), origin: shellRealmId })
}

/**
 * Listen for `topic`. Returns its disposer — the same shape every other
 * registry in the frame returns, and for the same reason.
 *
 * The disposer is idempotent: callers hold both it and an `onScopeDispose`, so
 * it runs twice. By the second call the topic's set may belong to a later
 * subscriber, so the empty-topic cleanup only fires while this subscription's
 * own set is still the registered one.
 *
 * @experimental
 */
export function subscribeShell(topic: string, handler: TopicHandler): () => void {
  activeBackend()
  let handlers = topics.get(topic)
  if (!handlers) {
    handlers = new Set()
    topics.set(topic, handlers)
  }
  handlers.add(handler)
  const own = handlers
  return () => {
    own.delete(handler)
    if (own.size === 0 && topics.get(topic) === own) topics.delete(topic)
  }
}

// ── Shared state ────────────────────────────────────────────────────────────

/**
 * A slice of state that every window must agree on.
 *
 * The declarative form of the bus, and the one nearly every caller wants: say
 * how to read it and how to apply it, and the two directions are wired for you.
 *
 * @experimental
 */
export interface SharedShellState<T> {
  /** Topic id. Namespaced by convention — `shell.appearance`, `settings.<ns>`. */
  topic: string
  /** Read the current local value. Must be reactive for the watch to fire. */
  read(): T
  /** Apply a value from another window. Must not publish. */
  apply(value: T): void
}

/**
 * Keep one slice of state in step across every window.
 *
 * Returns a disposer that stops both directions. Call it from a plugin (app
 * lifetime) or a scope that owns the state; a component that registers and
 * never disposes leaks a sync watcher for the life of the realm.
 *
 * @experimental
 */
export function registerSharedState<T>(slice: SharedShellState<T>): () => void {
  let applying = false

  // `flush: 'sync'` is load-bearing, not a preference. `applying` has to be
  // true for the whole window in which the watcher could fire, and a `pre` or
  // `post` watcher fires on a later microtask — after the flag is back to
  // false — so the echo would go out and the two windows would trade the same
  // value forever. Sync flush puts the watcher INSIDE the `apply` call.
  const stop: WatchStopHandle = watch(
    () => slice.read(),
    (value) => {
      if (applying) return
      publishShell(slice.topic, value)
    },
    { deep: true, flush: 'sync' },
  )

  const unsubscribe = subscribeShell(slice.topic, (value) => {
    applying = true
    try {
      slice.apply(value as T)
    } finally {
      applying = false
    }
  })

  const dispose = () => {
    stop()
    unsubscribe()
  }

  // Both directions come down together. `watch` already dies with an owning
  // scope; the SUBSCRIPTION does not, and a slice that stopped publishing but
  // kept applying is the worse half to leave behind — it writes to state
  // nothing is watching any more.
  if (getCurrentScope()) onScopeDispose(dispose)

  return dispose
}

/**
 * Drop every subscription and backend. Test-only, mirroring `resetSurfaces` /
 * `resetWindowCommands`.
 *
 * @experimental
 */
export function resetShellChannel(): void {
  topics.clear()
  detach?.()
  detach = null
  backend?.close?.()
  backend = null
}
