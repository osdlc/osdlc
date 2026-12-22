/**
 * The rules a tab strip shares, over a plain ordered list: move a tab, pick the
 * tab that takes over when the active one closes, and keep a bounded stack of
 * closed tabs to reopen. Pure and framework-free, so a strip keeps its list in
 * whatever store it likes.
 */

/**
 * How many closed tabs a strip remembers for reopen.
 *
 * @experimental
 */
export const CLOSED_TABS_LIMIT = 20

/**
 * `list` with the item at `from` moved to `to`. Out-of-range indexes change nothing.
 *
 * @experimental
 */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list]
  if (from === to || from < 0 || from >= next.length || to < 0 || to >= next.length) return next
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved!)
  return next
}

/**
 * Where a one-step move from `from` lands, or null at an end. A move does not wrap.
 *
 * @experimental
 */
export function moveTarget(from: number, step: -1 | 1, count: number): number | null {
  if (from < 0 || from >= count) return null
  const to = from + step
  return to >= 0 && to < count ? to : null
}

/**
 * The tab that becomes active when the active one closes: the tab to its right,
 * else the one to its left. `rest` is the list after the close and `index` the
 * closed tab's index before it.
 *
 * @experimental
 */
export function neighbourAfterClose<T>(rest: readonly T[], index: number): T | undefined {
  return rest[index] ?? rest[index - 1]
}

/**
 * `stack` with `closed` pushed on, newest last, keeping the newest `limit`.
 *
 * @experimental
 */
export function pushClosed<T>(
  stack: readonly T[],
  closed: readonly T[],
  limit: number = CLOSED_TABS_LIMIT,
): T[] {
  return [...stack, ...closed].slice(-limit)
}
