/**
 * `MdToolbar`'s overflow state machine: measure every bar group once per
 * layout change, then let the container's ResizeObserver drive the pure
 * prefix fit (`mdVisibleGroupCount`) on resize.
 *
 * Measuring is a two-phase render. `measuring` true renders EVERY group so
 * each has a width to read; the next tick records `offsetWidth` per group and
 * flips `measuring` false, after which only the fitting prefix renders. The
 * measure runs on mount and whenever the group key changes — never from a
 * watch on `measuring` itself, which cannot fire when the value is already
 * true, so the bar would never collapse.
 *
 * No ResizeObserver (SSR, jsdom, old hosts) leaves `available` infinite,
 * so everything stays visible.
 */

import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue'
import type { MdToolbarGroup } from '../utils/mdToolbarLayout'
import { mdVisibleGroupCount } from '../utils/mdToolbarOverflow'

/**
 * What {@link useMdToolbarOverflow} needs from the toolbar: its groups, the
 * elements to measure, and the pixel widths that are not measured.
 *
 * @experimental
 */
export interface MdToolbarOverflowOptions {
  /** The bar groups, in layout order. */
  groups: Ref<readonly MdToolbarGroup[]>
  /** The flex container the groups render into; its width is the budget. */
  container: Ref<HTMLElement | null>
  /** Look up a rendered group's element by id (undefined while unrendered). */
  groupEl: (id: string) => HTMLElement | undefined
  /** Gap between groups, px. */
  gap: number
  /** Width the ellipsis trigger needs when anything collapses, px. */
  reserved: number
  /**
   * True when the trigger renders even with nothing collapsed (the layout has
   * `more-actions` ids); the all-fit budget then includes `reserved`.
   */
  triggerAlways?: Ref<boolean>
}

/**
 * Which toolbar groups to render and which to move into the overflow menu,
 * returned by {@link useMdToolbarOverflow}.
 *
 * @experimental
 */
export interface MdToolbarOverflow {
  /** True while every group renders for measurement. */
  measuring: Ref<boolean>
  /** Groups that fit; while measuring, all of them. */
  visibleCount: ComputedRef<number>
  /** The trailing groups that did not fit. */
  collapsed: ComputedRef<MdToolbarGroup[]>
}

/**
 * Collapse the toolbar groups that do not fit into an overflow menu, and
 * bring them back when the bar gets wider. `MdToolbar` uses it; call it only
 * to build a toolbar of your own. Render the first `visibleCount` groups in the
 * bar and put `collapsed` in the menu. While `measuring` is true, render every
 * group, because that is when the widths are read. Call it in `setup`.
 *
 * @experimental
 */
export function useMdToolbarOverflow(options: MdToolbarOverflowOptions): MdToolbarOverflow {
  const { groups, container, groupEl, gap, reserved, triggerAlways } = options

  const measuring = ref(true)
  const widths = ref<number[]>([])
  const available = ref(Number.POSITIVE_INFINITY)

  async function measure(): Promise<void> {
    measuring.value = true
    await nextTick()
    widths.value = groups.value.map((group) => groupEl(group.id)?.offsetWidth ?? 0)
    // A hidden container (`v-show="false"`) measures every group at 0 px; that is
    // not a measurement. Keep the bar uncollapsed and measure again once it has width.
    stale = groups.value.length > 0 && widths.value.every((width) => width === 0)
    measuring.value = false
  }

  /** True when the last measure read all zeros. */
  let stale = false

  watch(
    () => groups.value.map((group) => `${group.id}/${group.items.length}`).join(' '),
    () => void measure(),
  )

  let observer: ResizeObserver | undefined
  onMounted(() => {
    void measure()
    if (typeof ResizeObserver === 'undefined') return
    observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      available.value = entry.contentRect.width
      if (stale && available.value > 0) void measure()
    })
    if (container.value) observer.observe(container.value)
  })
  onBeforeUnmount(() => observer?.disconnect())

  const visibleCount = computed(() =>
    measuring.value
      ? groups.value.length
      : mdVisibleGroupCount(
          widths.value,
          available.value,
          gap,
          reserved,
          triggerAlways?.value ?? false,
        ),
  )
  const collapsed = computed(() => groups.value.slice(visibleCount.value))

  return { measuring, visibleCount, collapsed }
}
