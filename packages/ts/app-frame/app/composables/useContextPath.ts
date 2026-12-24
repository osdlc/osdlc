/* oxlint-disable no-console -- the frame reports host contract violations on the console */
/**
 * The context path — the titlebar's breadcrumb, assembled from a REGISTRY.
 *
 * The mock draws one hardcoded chain: app ▸ scope ▸ pin ▸ experience ▸ sub/file
 * (the context-path render). That chain is the host's; the
 * frame's job is to compose whatever chain its host actually has. So the path
 * is a provider registry (extension contract §2b.1): a provider is a function
 * that returns zero or more segments, the frame sorts by `order` and renders.
 * The two first-party providers — the app segment and the active-experience
 * segment — register through this same public API from
 * `plugins/context-path.client.ts`.
 *
 * A provider's `segments()` runs INSIDE a computed, so anything reactive it
 * reads is tracked: a provider that closes over the host's own scope state
 * re-renders the path when that state changes, with no push, no watcher and no
 * second copy of the truth. That is how the scope segment works: the host's
 * binding registers a provider over `useVaultScope()`, and the frame never
 * learns the word "vault".
 *
 * The frame stays domain-free: a {@link PathSegment} carries display fields and
 * an `onSelect` callback, never a domain object. It has `dots` because stacked
 * identity dots are a SHELL idiom (the mock draws the same cluster in the path,
 * the ghost search control and the status bar) rather than a domain one.
 */
import { computed, reactive, toRaw, type ComputedRef } from 'vue'

/**
 * The path treatment, i.e. the `path` appearance axis's value set.
 *
 * Restated, not imported: the frame names no design-system layer (see
 * nuxt.config.ts), so it cannot import `DsPathStyle` from `@osdlc/ui`. It
 * matches the `DsPathStyle` that `types/design-system.d.ts` declares for the
 * host-supplied `useAppearance().path`.
 *
 * @experimental
 */
export type PathVariant = 'crumb' | 'chips' | 'fused'

/**
 * One identity dot in a segment's stacked cluster.
 *
 * `hue` is a bare OKLCH hue angle for `--ds-vault-hue` — the same contract
 * `ScopeItem.hue` uses, so a host hands its scope items straight over.
 *
 * @experimental
 */
export interface PathSegmentDot {
  id: string
  hue?: number | string
  label?: string
}

/**
 * What a segment IS, for styling and for test hooks. Open (`string & {}`) —
 * the frame renders any kind, and only `app` carries a weight of its own.
 *
 * @experimental
 */
export type PathSegmentKind = 'app' | 'scope' | 'pin' | 'experience' | 'leaf' | (string & {})

/**
 * One segment of the context path in the title bar, such as the app, the scope
 * or the open document. A {@link PathSegmentProvider} supplies it.
 *
 * @experimental
 */
export interface PathSegment {
  /** Unique within the composed path; also the `data-shell-path-segment` value. */
  id: string
  kind?: PathSegmentKind
  label: string
  /** Lucide icon name (`i-lucide-*`), rendered before the label. */
  icon?: string
  /** Stacked identity dots, drawn in each entry's hue at zero extra width. */
  dots?: readonly PathSegmentDot[]
  /** Tooltip. */
  title?: string
  /**
   * Makes the segment a button. Absent = inert text. The mock's rule exactly:
   * the scope segment exits focus, a pin segment unpins, the app segment goes
   * home, the leaf is usually just where you are.
   */
  onSelect?: () => void
  /** Host-supplied attributes on the rendered segment (the `itemAttrs` idiom). */
  attrs?: Record<string, string>
}

/**
 * A source of path segments. Register it with {@link registerPathSegments}; the
 * segments of every provider join into one path, sorted by `order`.
 *
 * @experimental
 */
export interface PathSegmentProvider {
  /** Unique; re-registering the same id REPLACES (so a remount cannot double up). */
  id: string
  /** Composition order, low to high. See {@link PATH_SEGMENT_ORDER}. */
  order?: number
  /** Called inside a computed — read refs freely. Return null to contribute nothing. */
  segments: () => PathSegment | readonly PathSegment[] | null | undefined
}

/**
 * The conventional slots of the mock's chain, as numbers rather than an enum,
 * so a host can land a provider between any two without the frame knowing it
 * exists.
 *
 * @experimental
 */
export const PATH_SEGMENT_ORDER = Object.freeze({
  app: 0,
  scope: 100,
  pin: 200,
  experience: 300,
  leaf: 400,
})

interface RegisteredProvider extends PathSegmentProvider {
  /** Registration sequence — the tiebreak, so equal `order` stays stable. */
  seq: number
}

// SPA-only singleton, matching `useContributions`'s module-scoped store.
const providers = reactive<RegisteredProvider[]>([])
let sequence = 0

/**
 * Register (or replace, by id) a path-segment provider. Returns the
 * unregister function, so a component can register in `setup` and drop it on
 * `onScopeDispose` without tracking the id. The returned function removes only
 * this registration: once a later registration replaces it, it does nothing.
 *
 * @experimental
 */
export function registerPathSegments(provider: PathSegmentProvider): () => void {
  const existing = providers.findIndex((p) => p.id === provider.id)
  const entry: RegisteredProvider = {
    ...provider,
    order: provider.order ?? PATH_SEGMENT_ORDER.leaf,
    // Replacing keeps the original sequence: a remount must not reshuffle the
    // path relative to providers registered after it.
    seq: existing === -1 ? sequence++ : providers[existing]!.seq,
  }
  if (existing === -1) providers.push(entry)
  else providers[existing] = entry
  return () => {
    const index = providers.findIndex((p) => toRaw(p) === entry)
    if (index !== -1) providers.splice(index, 1)
  }
}

/**
 * Remove the provider registered under `id`, if there is one, whoever
 * registered it. The function that {@link registerPathSegments} returns is the
 * safer way out: it removes only its own registration.
 *
 * @experimental
 */
export function unregisterPathSegments(id: string): void {
  const index = providers.findIndex((p) => p.id === id)
  if (index !== -1) providers.splice(index, 1)
}

/**
 * The registered providers, in composition order. Read-only to callers.
 *
 * @experimental
 */
export function usePathSegmentProviders(): ComputedRef<readonly PathSegmentProvider[]> {
  return computed(() =>
    [...providers].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.seq - b.seq),
  )
}

/**
 * The composed path. A provider that throws is skipped rather than blanking
 * the whole titlebar — chrome that disappears because one contribution
 * misbehaved is worse than chrome with a gap in it.
 *
 * @experimental
 */
export function useContextPath(): ComputedRef<PathSegment[]> {
  const ordered = usePathSegmentProviders()
  return computed(() => {
    const out: PathSegment[] = []
    for (const provider of ordered.value) {
      let produced: PathSegment | readonly PathSegment[] | null | undefined
      try {
        produced = provider.segments()
      } catch (error) {
        console.warn(`[frame] path-segment provider "${provider.id}" threw`, error)
        continue
      }
      if (!produced) continue
      for (const segment of Array.isArray(produced) ? produced : [produced as PathSegment]) {
        if (segment) out.push(segment)
      }
    }
    return out
  })
}

/**
 * The identity dots the SCOPE segment is carrying, or `[]`.
 *
 * The ghost search control shows the same cluster the path shows — "search
 * *what*?" answered at a glance — and it reads it from HERE rather than from
 * its own scope source. One provider, one answer: the two clusters cannot
 * disagree, and a host that never registers a scope provider gets no dots in
 * either place rather than dots in one.
 *
 * @experimental
 */
export function useScopeDots(): ComputedRef<readonly PathSegmentDot[]> {
  const path = useContextPath()
  return computed(() => path.value.find((segment) => segment.kind === 'scope')?.dots ?? [])
}

/**
 * Test seam: drop every provider. Not used by app code.
 *
 * @experimental
 */
export function resetPathSegments(): void {
  providers.splice(0, providers.length)
  sequence = 0
}
