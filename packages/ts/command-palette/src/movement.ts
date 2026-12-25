import type { PaletteItem } from './types.ts'

/** The key of the first row that can be chosen, or `null` when there is none. */
export function topHit(items: readonly PaletteItem[]): string | null {
  return items.find((item) => !item.disabled)?.key ?? null
}

/**
 * The key one step down (`1`) or up (`-1`) from the active row, wrapping at the ends and
 * skipping disabled rows. With no active row in the list, it enters from the end the step
 * comes from. `null` when no row can be chosen.
 */
export function stepActive(
  items: readonly PaletteItem[],
  activeKey: string | null,
  step: 1 | -1,
): string | null {
  const count = items.length
  const current = items.findIndex((item) => item.key === activeKey)
  const start = current === -1 && step === -1 ? count : current
  for (let offset = 1; offset <= count; offset++) {
    const item = items[(start + step * offset + count) % count]
    if (item && !item.disabled) return item.key
  }
  return null
}

/**
 * The active row after the rows changed: the same row while it can still be chosen, otherwise the
 * top hit. With `reranked` (a new ranking or a new query on ranked rows) it is always the top
 * hit, because the old row's place no longer means anything.
 */
export function settleActive(
  items: readonly PaletteItem[],
  activeKey: string | null,
  reranked = false,
): string | null {
  return !reranked && items.some((item) => item.key === activeKey && !item.disabled)
    ? activeKey
    : topHit(items)
}
