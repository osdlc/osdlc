/**
 * The frame's minimal, framework-free settings surface. The host injects its
 * full domain client (which structurally satisfies {@link SettingsTransport});
 * the IPC-vs-HTTP env-switch stays here but is domain-agnostic — the host
 * supplies the two concrete transport factories through {@link provideTransport}.
 */
import { isDesktopRuntime } from '../utils/runtime'

/**
 * Result of reading one settings namespace. Host clients return a superset.
 *
 * @experimental
 */
export interface SettingsGetResult {
  /** JSON blob of the namespace's values; absent/empty = no settings yet. */
  values_json?: string
}

/**
 * Input for writing one settings namespace.
 *
 * @experimental
 */
export interface SettingsSetInput {
  namespace: string
  values_json: string
}

/**
 * Result of a settings write. Host clients return a superset.
 *
 * @experimental
 */
export interface SettingsSetResult {
  ok?: boolean
}

/**
 * The only transport surface the frame consumes. A host's full generated
 * client (e.g. a generated `Transport`) satisfies this structurally,
 * so injecting the full client requires no adapter.
 *
 * @experimental
 */
export interface SettingsTransport {
  settingGetNamespace(namespace: string): Promise<SettingsGetResult>
  settingSetNamespace(input: SettingsSetInput): Promise<SettingsSetResult>
}

/**
 * Back-compat alias for callers that referenced the old `Transport` name.
 *
 * @experimental
 */
export type Transport = SettingsTransport

/**
 * The host-supplied injection seam. A host boot plugin calls
 * {@link provideTransport} with its Tauri detector (optional; the frame has a
 * sensible default) and the two concrete transport factories. Keeping the
 * env-switch in the frame means the host only supplies clients, not routing.
 *
 * @experimental
 */
export interface TransportProvider {
  /** Override Tauri detection; defaults to {@link isDesktopRuntime}. */
  isTauri?: () => boolean
  /** Builds the desktop (Tauri IPC) client. */
  createIpcTransport?: () => SettingsTransport
  /** Builds the web (HTTP) client. */
  createHttpTransport?: () => SettingsTransport
}

/**
 * Graceful default before a host injects (keeps the app building AND not
 * crashing pre-injection): reads resolve to empty settings, writes resolve
 * without persisting. Settings become inert, nothing throws.
 */
const NOOP_TRANSPORT: SettingsTransport = {
  async settingGetNamespace(): Promise<SettingsGetResult> {
    return { values_json: '{}' }
  },
  async settingSetNamespace(): Promise<SettingsSetResult> {
    return { ok: true }
  },
}

let provider: TransportProvider | null = null
let cached: SettingsTransport | null = null

/**
 * Host injection point. Call once from a host boot plugin. Resets any cached
 * client so a later re-provide (tests, hot-swap) takes effect.
 *
 * @experimental
 */
export function provideTransport(next: TransportProvider): void {
  provider = next
  cached = null
}

/**
 * The data client, transport chosen by environment: Tauri IPC inside the
 * desktop shell, HTTP on the web. Falls back to a safe no-op stub until a host
 * injects (see {@link provideTransport} / {@link NOOP_TRANSPORT}).
 *
 * # The type parameter
 *
 * At runtime the injected object is the host's **full** client
 * (for example a generated `Transport`), and host code calls domain methods
 * on it (`transport.vaultGetVaults()`). Against the default two-method
 * {@link SettingsTransport} return type those calls are not type-checked here:
 * app-frame's own `check` task typechecks this package, not a host's call
 * sites. A host that omits the type argument gets no error until its own
 * `check` task runs over its own call site.
 *
 * The frame cannot name the host's client type — it must stay domain-agnostic,
 * and importing `a-host-transport-package` here would be exactly the boundary
 * violation §2b.8 exists to prevent. So the *host* names it, once, at the call
 * site:
 *
 * ```ts
 * import type { Transport } from 'a-host-transport-package';
 * const transport = useTransport<Transport>();  // now fully checked
 * ```
 *
 * `T` is constrained to extend {@link SettingsTransport}, so the assertion a
 * host makes is bounded by the contract the frame actually relies on: a host that
 * passes a client lacking the two settings methods gets a compile error rather
 * than a runtime one.
 *
 * @experimental
 */
export function useTransport<T extends SettingsTransport = SettingsTransport>(): T {
  return resolveTransport() as T
}

function resolveTransport(): SettingsTransport {
  if (cached) return cached
  if (provider) {
    const isTauri = provider.isTauri ? provider.isTauri() : isDesktopRuntime()
    const factory = isTauri ? provider.createIpcTransport : provider.createHttpTransport
    if (factory) {
      cached = factory()
      return cached
    }
  }
  cached = NOOP_TRANSPORT
  return cached
}
