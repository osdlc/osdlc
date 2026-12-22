/**
 * What a page adds to a command palette while it is mounted: an icon and a
 * token in the field, a placeholder, groups shown before the host's own, async
 * sources, a foot line and a look (a `data-palette-look` value its stylesheet
 * targets).
 *
 * Plain data plus functions, with no Nuxt, window or shell in sight, so an app
 * that has `@osdlc/ui` and nothing else can use it. A host mounts one
 * palette per STRING KEY (`'dashboard'`, or a shell window id) and reads
 * {@link paletteContributionFor} for that key.
 *
 * Claims stack per key: each caller holds its own entry, the palette reads the
 * most recent one, and an entry is dropped when its caller's effect scope is
 * disposed. A module singleton rather than `useState`, so the core runs
 * without Nuxt.
 *
 * @experimental
 */
import {
  computed,
  onScopeDispose,
  shallowRef,
  toValue,
  watch,
  type Component,
  type ComputedRef,
  type MaybeRefOrGetter,
} from 'vue'

/** A token in the palette's field. ⌫ in an empty field calls `remove`. */
export interface PaletteToken {
  label: string
  /** Accessible name of the token's × button. */
  removeLabel: string
  remove: () => void
}

/**
 * A leading mark for a row: a component and its props. A component, not a
 * slot, because the contributor cannot reach a slot through the host palette.
 */
export interface PaletteLead {
  component: Component
  props?: Record<string, unknown>
}

export interface PaletteItem {
  /** Unique within the group's source or contribution. */
  key: string
  label: string
  /** Plain-text trailing hint. */
  hint?: string
  lead?: PaletteLead
  disabled?: boolean
  run: () => void | Promise<void>
}

export interface PaletteGroup {
  label?: string
  items: PaletteItem[]
}

/** What a source is asked for besides the query. */
export interface PaletteSearchContext {
  /** The active scope chip's id, or `undefined` for all. */
  scope?: string
  /** Aborted when a newer request supersedes this one. Pass it to `fetch`. */
  signal: AbortSignal
}

/**
 * Rows that arrive asynchronously for a query, such as a server search.
 *
 * Newest request wins: when a new query starts, the previous request's signal
 * is aborted and its rows are never shown, whether or not `search` honours the
 * signal. A source that throws (other than an abort) marks the run as failed;
 * the other sources' rows still show.
 */
export interface PaletteSource {
  /** Unique within the contribution. */
  id: string
  /** The heading of the group its rows form. */
  label?: string
  /** Fewer typed characters than this and the source is not asked. Default 1. */
  minChars?: number
  /** The scope ids the source answers under. Omitted: every scope. */
  scopes?: readonly string[]
  search: (query: string, context: PaletteSearchContext) => Promise<PaletteItem[]>
}

export interface CommandPaletteContribution {
  /** An icon name drawn at the start of the field, before the token. */
  fieldIcon?: string
  token?: PaletteToken
  placeholder?: string
  groups?: PaletteGroup[]
  sources?: PaletteSource[]
  foot?: string
  look?: string
}

interface Claim {
  id: string
  value: CommandPaletteContribution | null
}

// Replaced, never mutated in place: a contribution carries components, which
// must not be wrapped in reactive proxies.
const store = shallowRef<Record<string, readonly Claim[]>>({})

let nextClaimId = 0

function setClaim(key: string, id: string, value: CommandPaletteContribution | null | undefined) {
  const list = store.value[key] ?? []
  const next = { id, value: value ?? null }
  const at = list.findIndex((c) => c.id === id)
  store.value = {
    ...store.value,
    [key]: at === -1 ? [...list, next] : list.map((c, i) => (i === at ? next : c)),
  }
}

function dropClaim(key: string, id: string) {
  const list = store.value[key]
  if (!list) return
  store.value = { ...store.value, [key]: list.filter((c) => c.id !== id) }
}

/** The contribution one palette shows: its most recent non-empty claim. */
export function paletteContributionFor(key: string): CommandPaletteContribution | null {
  const list = store.value[key] ?? []
  for (let i = list.length - 1; i >= 0; i--) {
    const value = list[i]!.value
    if (value) return value
  }
  return null
}

/** Reactive {@link paletteContributionFor}, for a host palette. */
export function usePaletteContributionFor(
  key: MaybeRefOrGetter<string>,
): ComputedRef<CommandPaletteContribution | null> {
  return computed(() => paletteContributionFor(toValue(key)))
}

/**
 * Hold a claim under `key` that follows `source` until the current effect
 * scope is disposed, or until the returned disposer runs. `source` is re-read
 * when it changes; pass a getter or computed that builds the object. `null`
 * contributes nothing.
 */
export function contributePaletteIn(
  key: string,
  source: MaybeRefOrGetter<CommandPaletteContribution | null | undefined>,
): () => void {
  const id = `palette-claim-${++nextClaimId}`
  let active = true
  const stop = watch(
    () => toValue(source),
    (value) => {
      if (active) setClaim(key, id, value)
    },
    { immediate: true },
  )
  const dispose = () => {
    if (!active) return
    active = false
    stop()
    dropClaim(key, id)
  }
  onScopeDispose(dispose)
  return dispose
}

/** The key a contributed item carries in the palette: no clash with nav or command ids. */
export function contributedItemKey(groupIndex: number, itemKey: string): string {
  return `contrib:${groupIndex}:${itemKey}`
}

/** The key of a row a source returned. */
export function sourceItemKey(sourceId: string, itemKey: string): string {
  return `source:${sourceId}:${itemKey}`
}

export interface ResolvedPaletteRow {
  key: string
  label: string
  trailingText?: string
  disabled?: boolean
}

export interface ResolvedPalette {
  groups: { label?: string; items: ResolvedPaletteRow[] }[]
  runners: Map<string, () => void | Promise<void>>
  leads: Map<string, PaletteLead>
}

function resolveRows(
  groups: readonly PaletteGroup[],
  keyOf: (groupIndex: number, itemKey: string) => string,
): ResolvedPalette {
  const runners = new Map<string, () => void | Promise<void>>()
  const leads = new Map<string, PaletteLead>()
  const resolved = groups.map((group, gi) => ({
    label: group.label,
    items: group.items.map((item) => {
      const key = keyOf(gi, item.key)
      runners.set(key, item.run)
      if (item.lead) leads.set(key, item.lead)
      return { key, label: item.label, trailingText: item.hint, disabled: item.disabled }
    }),
  }))
  return { groups: resolved, runners, leads }
}

/** A contribution's static groups as palette rows, with the runner and lead for each row key. */
export function resolvePaletteContribution(
  contribution: CommandPaletteContribution | null,
): ResolvedPalette {
  return resolveRows(contribution?.groups ?? [], contributedItemKey)
}

export interface PaletteSourceRun {
  /** One group per source that returned rows, in source order. */
  rows: ResolvedPalette
  /** At least one asked source failed. The rest of `rows` is still valid. */
  failed: boolean
}

/**
 * Asks sources for rows with newest-request-wins: one runner per palette.
 * {@link PaletteSourceRunner.run} aborts the previous run and resolves `null`
 * for any run that a later one superseded.
 */
export interface PaletteSourceRunner {
  run: (
    sources: readonly PaletteSource[],
    query: string,
    scope?: string,
  ) => Promise<PaletteSourceRun | null>
  /** Abort the run in flight and ignore its result. Call when the palette closes. */
  cancel: () => void
}

function isAbort(e: unknown): boolean {
  return e instanceof Error && e.name === 'AbortError'
}

export function createPaletteSourceRunner(): PaletteSourceRunner {
  let current: AbortController | null = null

  async function run(sources: readonly PaletteSource[], query: string, scope?: string) {
    current?.abort()
    const controller = new AbortController()
    current = controller
    const asked = sources.filter(
      (s) =>
        query.trim().length >= (s.minChars ?? 1) &&
        (!scope || !s.scopes || s.scopes.includes(scope)),
    )
    let failed = false
    const answers = await Promise.all(
      asked.map(async (source) => {
        try {
          return await source.search(query, { scope, signal: controller.signal })
        } catch (e) {
          if (!isAbort(e)) failed = true
          return []
        }
      }),
    )
    if (controller.signal.aborted) return null
    const answered = asked
      .map((source, i) => ({ source, items: answers[i]! }))
      .filter(({ items }) => items.length > 0)
    const rows = resolveRows(
      answered.map(({ source, items }) => ({ label: source.label, items })),
      (gi, itemKey) => sourceItemKey(answered[gi]!.source.id, itemKey),
    )
    return { rows, failed }
  }

  return {
    run,
    cancel() {
      current?.abort()
      current = null
    },
  }
}

/** Empty every key's claims. Test-only. */
export function resetPaletteContributions(): void {
  store.value = {}
}
