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
 * The claims and the source runner are those of `@osdlc/command-palette`; this
 * module adds what a Ds palette's rows and contributions hold. Claims stack per
 * key: each caller holds its own entry, the palette reads the most recent one,
 * and an entry is dropped when its caller's effect scope is disposed. A module
 * singleton rather than `useState`, so it runs without Nuxt.
 *
 * @experimental
 */
import type { Component, ComputedRef, MaybeRefOrGetter } from 'vue'
import {
  createSourceRunner,
  sourceItemKey,
  type PaletteItem as SourceRow,
  type PaletteSource as RowSource,
} from '@osdlc/command-palette'
import { createPaletteContributions } from '@osdlc/command-palette/vue'

export { sourceItemKey }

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
 * signal. A source that throws marks the run as failed; the other sources' rows
 * still show.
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

const contributions = createPaletteContributions<CommandPaletteContribution>()

/** The contribution one palette shows: its most recent non-empty claim. Reactive when read in an effect. */
export function paletteContributionFor(key: string): CommandPaletteContribution | null {
  return contributions.useContribution(key).value
}

/** Reactive {@link paletteContributionFor}, for a host palette. */
export function usePaletteContributionFor(
  key: MaybeRefOrGetter<string>,
): ComputedRef<CommandPaletteContribution | null> {
  return contributions.useContribution(key)
}

/**
 * Hold a claim under `key` that follows `source` until the current effect
 * scope is disposed, or until the returned disposer runs. `source` is re-read
 * when it changes; pass a getter or computed that builds the object. `null`
 * contributes nothing, and neither does any source while rendering on a server.
 */
export function contributePaletteIn(
  key: string,
  source: MaybeRefOrGetter<CommandPaletteContribution | null | undefined>,
): () => void {
  return contributions.contribute(key, source)
}

/** The key a contributed item carries in the palette: no clash with nav or command ids. */
export function contributedItemKey(groupIndex: number, itemKey: string): string {
  return `contrib:${groupIndex}:${itemKey}`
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

/** A row under its palette-wide key. */
interface KeyedRow {
  key: string
  item: PaletteItem
}

function resolveRows(
  groups: readonly { label?: string; rows: readonly KeyedRow[] }[],
): ResolvedPalette {
  const runners = new Map<string, () => void | Promise<void>>()
  const leads = new Map<string, PaletteLead>()
  const resolved = groups.map(({ label, rows }) => ({
    label,
    items: rows.map(({ key, item }) => {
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
  return resolveRows(
    (contribution?.groups ?? []).map(({ label, items }, gi) => ({
      label,
      rows: items.map((item) => ({ key: contributedItemKey(gi, item.key), item })),
    })),
  )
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

/**
 * The source as the package's runner takes it. The runner copies the rows it gets, so each one
 * carries the source's own row, which may be a class instance.
 */
function toRowSource(source: PaletteSource): RowSource<SourceRow & KeyedRow> {
  return {
    id: source.id,
    label: source.label,
    minChars: source.minChars,
    scopes: source.scopes,
    search: async (query, context) =>
      (await source.search(query, context)).map((item) => ({
        key: item.key,
        label: item.label,
        item,
      })),
  }
}

export function createPaletteSourceRunner(): PaletteSourceRunner {
  const runner = createSourceRunner()
  return {
    async run(sources, query, scope) {
      const found = await runner.run(sources.map(toRowSource), query, scope)
      if (!found) return null
      const rows = resolveRows(found.groups.map(({ label, items }) => ({ label, rows: items })))
      return { rows, failed: found.failed }
    },
    cancel: runner.cancel,
  }
}

/** Empty every key's claims. Test-only. */
export function resetPaletteContributions(): void {
  contributions.clear()
}
