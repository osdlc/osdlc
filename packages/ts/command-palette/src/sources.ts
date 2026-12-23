import type { PaletteGroup, PaletteItem } from './types.ts'

/** What a source is given besides the query. */
export interface PaletteSearchContext {
  /** The active scope chip's key, or `undefined` for all. */
  scope: string | undefined
  /** Aborted when a newer search replaces this one. Pass it to `fetch`. */
  signal: AbortSignal
}

/** Rows that arrive asynchronously for a query, such as a server search. */
export interface PaletteSource<T extends PaletteItem = PaletteItem> {
  /** Unique among the sources of one search, and without a `:`, which ends it in a row's key. */
  id: string
  /** The heading of the group its rows form. */
  label?: string | undefined
  /** With fewer typed characters than this the source is not asked. Default 1. */
  minChars?: number | undefined
  /** The scope keys the source answers under. Omitted: every scope. */
  scopes?: readonly string[] | undefined
  /** Rows are copied to give them a new key, so return plain objects. */
  search: (query: string, context: PaletteSearchContext) => Promise<readonly T[]>
}

/** The answer of one search. */
export interface PaletteSearchResult<T extends PaletteItem = PaletteItem> {
  /** One group per source that returned rows, in source order, with keys from {@link sourceItemKey}. */
  groups: PaletteGroup<T>[]
  /** At least one source failed. The rows of the others are still in `groups`. */
  failed: boolean
}

/** Runs searches for one palette. Only the newest search has a result. */
export interface PaletteSourceRunner {
  /**
   * Asks the sources, aborting the search before it. Resolves `null` once a newer one replaced
   * it. Pass no `scope` when the active chip stands for everything: a source with `scopes` is
   * asked only under those keys.
   */
  run: <T extends PaletteItem>(
    sources: readonly PaletteSource<T>[],
    query: string,
    scope?: string,
  ) => Promise<PaletteSearchResult<T> | null>
  /** Aborts the search in flight and drops its result. Call it when the palette closes. */
  cancel: () => void
}

/** The palette-wide key of a row that a source returned, so two sources can use the same key. */
export function sourceItemKey(sourceId: string, itemKey: string): string {
  return `source:${sourceId}:${itemKey}`
}

function isAsked(
  source: Pick<PaletteSource, 'minChars' | 'scopes'>,
  query: string,
  scope: string | undefined,
): boolean {
  if (query.trim().length < (source.minChars ?? 1)) return false
  return !scope || !source.scopes || source.scopes.includes(scope)
}

/** One runner per palette, so its searches replace each other. */
export function createSourceRunner(): PaletteSourceRunner {
  let current: AbortController | null = null

  return {
    async run<T extends PaletteItem>(
      sources: readonly PaletteSource<T>[],
      query: string,
      scope?: string,
    ) {
      current?.abort()
      const controller = new AbortController()
      current = controller
      let failed = false
      const answers = await Promise.all(
        sources
          .filter((source) => isAsked(source, query, scope))
          .map(async (source): Promise<PaletteGroup<T>> => {
            let items: readonly T[] = []
            try {
              const found = await source.search(query, { scope, signal: controller.signal })
              items = found.map((item) => ({ ...item, key: sourceItemKey(source.id, item.key) }))
            } catch {
              // An abort counts too: a replaced search returns `null` below, so what is left is a
              // source that stopped itself, such as on its own timeout.
              failed = true
            }
            return { label: source.label, items }
          }),
      )
      // A source may ignore the signal, so a replaced search is dropped here too.
      if (controller.signal.aborted) return null
      return { groups: answers.filter((group) => group.items.length > 0), failed }
    },
    cancel() {
      current?.abort()
      current = null
    },
  }
}
