/**
 * Windowing for a long flat row list in normal document flow: only the rows
 * near the viewport mount, between two spacers that stand in for the rest.
 * With `enabled` false every row mounts, with no spacers, exactly as a plain
 * `v-for` would.
 *
 * Spacers rather than absolute positioning keep each row's own layout (its
 * margins, `:first-child` rules) as the plain list draws it. Rows are
 * measured as they mount, margins included.
 */
import { useVirtualizer } from '@tanstack/vue-virtual'
import { computed, type ComputedRef, type Ref } from 'vue'

export interface RowWindowOptions<R extends { key: string }> {
  rows: () => readonly R[]
  /** Window the list; false mounts every row. */
  enabled: () => boolean
  scroller: Ref<HTMLElement | null>
  /** A row's height before it is measured. */
  estimate: (row: R) => number
  /** The scroller's padding above the first row. */
  padStart: number
  overscan?: number
}

export interface RowWindow<R> {
  /** The rows to mount, in order. */
  rows: ComputedRef<readonly R[]>
  /** The list index of `rows[0]`. */
  start: ComputedRef<number>
  /** Spacer heights above and below the mounted rows; 0 when not windowed. */
  padTop: ComputedRef<number>
  padBottom: ComputedRef<number>
  /** Bind as each mounted row's `:ref`; it needs `data-index` set to its list index. */
  measure: (el: unknown) => void
  /**
   * Row `index`'s offset and height in the scroller's content, from
   * measurements; null when not windowed.
   */
  boxOf(index: number): { top: number; height: number } | null
  /** Scroll row `index` into the window, so it mounts. */
  scrollTo(index: number): void
}

/** A row's height with its vertical margins, which a spacer has to cover too. */
function outerHeight(el: Element): number {
  const style = getComputedStyle(el)
  const margins = (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0)
  return Math.round(el.getBoundingClientRect().height + margins)
}

export function useRowWindow<R extends { key: string }>(opts: RowWindowOptions<R>): RowWindow<R> {
  const virtualizer = useVirtualizer(
    computed(() => {
      const rows = opts.rows()
      const on = opts.enabled()
      return {
        enabled: on,
        count: on ? rows.length : 0,
        getScrollElement: () => opts.scroller.value,
        // Read from `rows` as captured, so a new list is a new key function
        // and the virtualizer re-measures.
        estimateSize: (i: number) => (rows[i] ? opts.estimate(rows[i]) : 0),
        getItemKey: (i: number) => rows[i]?.key ?? i,
        scrollMargin: opts.padStart,
        overscan: opts.overscan ?? 12,
        measureElement: outerHeight,
      }
    }),
  )

  const items = computed(() => (opts.enabled() ? virtualizer.value.getVirtualItems() : []))

  const start = computed(() => items.value[0]?.index ?? 0)
  const rows = computed<readonly R[]>(() => {
    const all = opts.rows()
    if (!opts.enabled()) return all
    const last = items.value[items.value.length - 1]
    return last ? all.slice(start.value, last.index + 1) : []
  })
  const padTop = computed(() => {
    const first = items.value[0]
    return first ? first.start - opts.padStart : 0
  })
  const padBottom = computed(() => {
    const last = items.value[items.value.length - 1]
    return last ? Math.max(0, virtualizer.value.getTotalSize() - (last.end - opts.padStart)) : 0
  })

  function measure(el: unknown): void {
    if (opts.enabled() && el instanceof Element) virtualizer.value.measureElement(el)
  }

  function boxOf(index: number): { top: number; height: number } | null {
    if (!opts.enabled()) return null
    const m = virtualizer.value.measurementsCache[index]
    return m ? { top: m.start, height: m.size } : null
  }

  function scrollTo(index: number): void {
    if (opts.enabled()) virtualizer.value.scrollToIndex(index, { align: 'auto' })
  }

  return { rows, start, padTop, padBottom, measure, boxOf, scrollTo }
}
