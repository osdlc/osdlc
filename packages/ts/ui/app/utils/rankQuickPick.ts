/**
 * Ranking for the quick-entry pickers: recent, then frequent, then
 * alphabetical.
 *
 * Layer utils are auto-imported into every app that extends this layer, so
 * these names are unprefixed. `DsQuickPick` is the only component that calls
 * this, but the rule is the picker's, not the component's: a page that ranks
 * its own rows before handing them over uses the same function and gets the
 * same order.
 *
 * The order is three BANDS, not one weighted score. Rows the person has used
 * before come first, newest use first. Rows with a use count but no recorded
 * last use come next, most-used first. Everything else is alphabetical. A
 * weighted score would let a high count outrank a use from an hour ago, which
 * is the opposite of what a picker is for: the thing just done is nearly
 * always the thing about to be done again.
 *
 * A catalog with no history at all degrades to plain alphabetical, which is
 * the last band of the same rule.
 *
 * @experimental
 */

export interface QuickPickItem {
  /** Stable identity. What a caller stores when the row is picked. */
  id: string
  /** The row's primary text. Matched by the query. */
  label: string
  /** Muted text at the row's end — muscle group, brand, unit. Also matched. */
  secondary?: string
  /** ISO8601 of the last use. Absent means never used. */
  lastUsedAt?: string
  /** How many times the row has been used. Absent means zero. */
  useCount?: number
  /** Renders the row unpickable. */
  disabled?: boolean
}

/** Milliseconds of `lastUsedAt`, or `null` when absent or unparseable. */
function usedAt(item: QuickPickItem): number | null {
  if (!item.lastUsedAt) return null
  const parsed = Date.parse(item.lastUsedAt)
  return Number.isNaN(parsed) ? null : parsed
}

/** 0 = used before, 1 = counted but undated, 2 = never used. */
function band(item: QuickPickItem): number {
  if (usedAt(item) !== null) return 0
  return (item.useCount ?? 0) > 0 ? 1 : 2
}

/**
 * Does the row match a typed query? Plain case-insensitive substring over
 * `label` and `secondary` — no fuzzy scoring, because a relevance score would
 * be a fourth ordering key competing with the three above.
 */
export function quickPickMatches(item: QuickPickItem, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return (
    item.label.toLowerCase().includes(needle) ||
    (item.secondary?.toLowerCase().includes(needle) ?? false)
  )
}

/**
 * Filter by `query`, then order recent → frequent → alphabetical.
 *
 * An empty query ranks everything. The input array is not mutated.
 *
 * Pass rows a server already filtered with an empty query: the ranking still
 * applies, the filter is a no-op.
 */
export function rankQuickPick(items: QuickPickItem[], query = ''): QuickPickItem[] {
  return items
    .filter((item) => quickPickMatches(item, query))
    .sort((a, b) => {
      const bands = band(a) - band(b)
      if (bands !== 0) return bands

      const recencyA = usedAt(a)
      const recencyB = usedAt(b)
      if (recencyA !== null && recencyB !== null && recencyA !== recencyB) {
        return recencyB - recencyA
      }

      const countGap = (b.useCount ?? 0) - (a.useCount ?? 0)
      if (countGap !== 0) return countGap

      return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
    })
}
