import type { PaletteGroup, PaletteItem } from './types.ts'

/**
 * Ranks rows for a query. It gets the query as typed, blank included, and what it
 * returns is shown as given.
 */
export type PaletteRanker<T extends PaletteItem = PaletteItem> = (
  groups: readonly PaletteGroup<T>[],
  query: string,
) => readonly PaletteGroup<T>[]

/**
 * How a query narrows the rows:
 * - `local`: a case-insensitive substring match on label and trailing text;
 * - `none`: the rows as given, for a list that is already ranked elsewhere;
 * - a function: the caller's own ranking.
 */
export type PaletteFilter<T extends PaletteItem = PaletteItem> = 'local' | 'none' | PaletteRanker<T>

function matchLocally<T extends PaletteItem>(
  groups: readonly PaletteGroup<T>[],
  query: string,
): readonly PaletteGroup<T>[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return groups
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) =>
        `${item.label} ${item.trailingText ?? ''}`.toLowerCase().includes(needle),
      ),
    }))
    .filter((group) => group.items.length > 0)
}

/** The groups to show for `query`. The local filter drops groups left with no rows. */
export function filterGroups<T extends PaletteItem>(
  groups: readonly PaletteGroup<T>[],
  query: string,
  filter: PaletteFilter<T> = 'local',
): readonly PaletteGroup<T>[] {
  if (filter === 'none') return groups
  return filter === 'local' ? matchLocally(groups, query) : filter(groups, query)
}
