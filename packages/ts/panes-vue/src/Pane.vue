<script setup lang="ts">
/**
 * A single pane: the chrome around one region's content.
 *
 * Owns the collapse animation, the collapsed-state chrome, the focus ring, and
 * size styling driven by the shared controller. "Width" below means the size
 * along the group's axis: in a `column` group the pane sizes its height, and
 * its hairline and peek overlay sit on its top/bottom edges instead of its
 * sides. It is deliberately ignorant of what the region means — the header
 * label is whatever `title` (or the id) the caller passed. Content arrives
 * through the default slot; the parent <PaneGroup> forwards the named slot
 * into it.
 *
 * Collapse has three moving parts:
 *
 *  1. **The slide.** The pane's own size (width/min-width, or height/min-height
 *     in a column) and padding/border-width animate on one curve
 *     (`--pane-motion-panel`). Every one must name the easing: leave it off the
 *     border-width transitions and they fall back to `ease`, visibly
 *     incoherent against the panel curve on a 320ms slide.
 *  2. **No squish.** The body is locked to its laid-out size (min-width, or
 *     min-height in a column) and clipped for the duration of the slide, so
 *     children slide out of view rather than reflowing through every
 *     intermediate size. A flex pane is the exception: its size is not tracked,
 *     so its body is locked to its reference size. The body cross-fades with a delay on open and faster on
 *     close.
 *  3. **What is left behind.** Either a registered indicator style (a built-in
 *     or one the app registered) or — if the caller supplied a `collapsed`
 *     slot — arbitrary app content plus a small expand button this component
 *     owns. That slot is how a functional mini-rail is built without this
 *     package knowing anything about the app's domain; the button is there
 *     because clicking the slot only focuses the pane and app content cannot
 *     be relied on to offer the way back, and a collapsed pane with no visible
 *     way back reads as a broken one.
 */
import { computed, onBeforeUnmount, nextTick, onUnmounted, ref, useSlots, watch } from 'vue'
import { DEFAULT_FIXED_WIDTH, usePaneGroup } from './usePaneGroup.ts'
import PaneIndicator from './PaneIndicator.vue'

const props = withDefaults(
  defineProps<{
    paneId: string
    /** Animate open/close. Drags and viewport clamps stay instant regardless. */
    animate?: boolean
    /**
     * How long to keep the width transition armed, in ms. Must match the
     * duration side of `--pane-motion-panel`; override both together if a host
     * re-points the token to a different duration.
     */
    duration?: number
    /** Grace period before a peek overlay closes on pointer-out, in ms. */
    peekCloseDelay?: number
  }>(),
  { animate: true, duration: 320, peekCloseDelay: 260 },
)
const emit = defineEmits<{
  (e: 'toggle'): void
  (e: 'focus'): void
  (e: 'indicator-menu', event: MouseEvent): void
  (e: 'peek', open: boolean): void
}>()

const slots = useSlots()
const ctl = usePaneGroup()
const cfg = computed(() => ctl.configs[props.paneId]!)
const st = computed(() => ctl.state[props.paneId]!)
const collapsible = computed(() => !!cfg.value.collapsible)
/**
 * Collapsed as rendered: a pane that is not `collapsible` renders open even
 * with the flag set (which still drops the dividers beside it).
 */
const collapsed = computed(() => ctl.isFolded(props.paneId))
/** What the `collapsed` slot is given: folded as drawn, also when drawer mode did it. */
const slotState = computed(() => ({ ...st.value, collapsed: collapsed.value }))
/** Only reachable for a `keepMounted` pane: <PaneGroup> withholds any other hidden pane. */
const hidden = computed(() => st.value.hidden)
const showHeader = computed(() => collapsible.value && cfg.value.header !== false)
const column = computed(() => ctl.axis === 'column')
const side = computed(() => cfg.value.side ?? 'start')
const label = computed(() => cfg.value.title ?? props.paneId)

/** App-supplied collapsed content replaces the indicator entirely. */
const hasCollapsedSlot = computed(() => !!slots.collapsed)
const indicator = computed(() => ctl.resolveIndicator(props.paneId))

// Size along the axis is animated ONLY during an open/close. A collapse/expand flips
// `collapsed`, which arms the transition for `duration`ms; divider drags and
// viewport clamps change `width` without touching `collapsed`, so they stay
// instant. flush: 'pre' arms the flag before the width change is painted.
const animating = ref(false)
let animTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () => st.value.collapsed,
  () => {
    if (!props.animate) return
    animating.value = true
    if (animTimer) clearTimeout(animTimer)
    animTimer = setTimeout(() => (animating.value = false), props.duration)
  },
)

// ── Peek. The pane stays at its indicator width in flow and the body is
// absolutely positioned over the neighbour, so the group's geometry never moves.
const peeking = computed(() => ctl.peeking.value === props.paneId)
/** The overlay is a drawer: opened by a tap, and closed by <PaneGroup>. */
const drawer = computed(() => peeking.value && ctl.drawers.value)
let peekTimer: ReturnType<typeof setTimeout> | null = null

// Watches the resolved slot rather than the two call sites, so a handover done
// on the controller — a host's own `setPeeking(id)` — still reports.
//
// The default 'pre' flush is deliberate: `setIndicatorDefault` clears the slot
// and then re-clamps widths, so a synchronous emit would hand a handler widths
// that are about to change.
watch(peeking, (open) => reportPeek(open))

let reportedOpen = false
function reportPeek(open: boolean) {
  if (open === reportedOpen) return
  reportedOpen = open
  emit('peek', open)
}

function clearPeekTimer() {
  if (peekTimer) clearTimeout(peekTimer)
  peekTimer = null
}
function openPeek() {
  clearPeekTimer()
  if (ctl.drawers.value) return
  if (ctl.peeking.value === props.paneId) return
  ctl.setPeeking(props.paneId)
}
function closePeek() {
  clearPeekTimer()
  if (ctl.peeking.value !== props.paneId) return
  ctl.setPeeking(null)
}
/** Leaving the strip does not close immediately — the pointer is on its way in. */
function schedulePeekClose() {
  clearPeekTimer()
  if (ctl.drawers.value) return
  peekTimer = setTimeout(closePeek, props.peekCloseDelay)
}

// Hiding a peeking pane unmounts it before the watch above can run. This also
// reports the close when the whole group unmounts.
onBeforeUnmount(() => reportPeek(false))
onUnmounted(() => {
  if (animTimer) clearTimeout(animTimer)
  clearPeekTimer()
})

// ── Keyboard focus goes into a drawer with it, and back to its strip after it.
const rootEl = ref<HTMLElement | null>(null)
const bodyEl = ref<HTMLElement | null>(null)
watch(drawer, async (open) => {
  const inside = !!bodyEl.value?.contains?.(document.activeElement)
  await nextTick()
  if (open) bodyEl.value?.focus?.({ preventScroll: true })
  // The browser may not have taken focus out of the now inert body yet.
  else if (
    inside &&
    (document.activeElement === document.body || bodyEl.value?.contains(document.activeElement))
  ) {
    rootEl.value
      ?.querySelector<HTMLElement>(':scope > .pane-indicator, :scope > .pane__expand')
      ?.focus({ preventScroll: true })
  }
})

/** The border on one edge of the pane, in px. The body is laid out inside it. */
const PANE_BORDER = 1

const PANEL = 'var(--pane-motion-panel, 0.32s cubic-bezier(0.32, 0, 0.12, 1))'

// The focus ring's own fade (opacity, on the `::after` overlay) is always on
// via the scoped stylesheet, so it doesn't need to be listed here.
const transitionStyle = computed(() => {
  if (!animating.value || ctl.isDragging.value) return undefined
  if (column.value) {
    return [
      `height ${PANEL}`,
      `min-height ${PANEL}`,
      `padding ${PANEL}`,
      `border-bottom-width ${PANEL}`,
      `border-top-width ${PANEL}`,
    ].join(', ')
  }
  return [
    `width ${PANEL}`,
    `min-width ${PANEL}`,
    `padding ${PANEL}`,
    `border-right-width ${PANEL}`,
    `border-left-width ${PANEL}`,
  ].join(', ')
})

/** A fixed-length pane style along the group's axis. */
function lockedSize(px: number) {
  return column.value
    ? { height: `${px}px`, minHeight: `${px}px`, flexGrow: 0, flexShrink: 0 }
    : { width: `${px}px`, minWidth: `${px}px`, flexGrow: 0, flexShrink: 0 }
}

const paneStyle = computed(() => {
  const c = cfg.value
  const s = st.value

  // Kept mounted but hidden: out of layout, a11y tree and tab order.
  if (s.hidden) return { display: 'none' }
  if (collapsed.value) return lockedSize(ctl.collapsedWidthOf(props.paneId))
  if (c.mode === 'fixed') return lockedSize(c.width ?? DEFAULT_FIXED_WIDTH)
  const min = ctl.minWidthOf(props.paneId)
  if (c.mode === 'resizable') {
    return column.value
      ? { height: `${s.width}px`, minHeight: `${min}px`, flexGrow: 0, flexShrink: 0 }
      : { width: `${s.width}px`, minWidth: `${min}px`, flexGrow: 0, flexShrink: 0 }
  }
  // flex
  return column.value
    ? { minHeight: `${min}px`, flexGrow: 1, flexShrink: 1 }
    : { minWidth: `${min}px`, flexGrow: 1, flexShrink: 1 }
})

/**
 * The body's own sizing. Locked to the laid-out size only while collapsed or
 * mid-slide — outside that window a hard min-width would fight the divider and
 * the viewport clamp, which are allowed to make the pane narrower.
 */
const bodyStyle = computed(() => {
  if (peeking.value) {
    const w = drawer.value
      ? ctl.drawerWidthOf(props.paneId)
      : (indicator.value.peekWidth ?? ctl.expandedWidthOf(props.paneId))
    return column.value
      ? { height: `${w}px`, minHeight: `${w}px` }
      : { width: `${w}px`, minWidth: `${w}px` }
  }
  if (collapsed.value || animating.value) {
    // A resizable pane's `width` is the size it is laid out at. That is less
    // than its preferred size, which expandedWidthOf() gives, while the
    // container clamps it. Collapsing leaves it as it was.
    const size = ctl.isResizable(props.paneId) ? st.value.width : ctl.expandedWidthOf(props.paneId)
    const w = size - PANE_BORDER
    return column.value ? { minHeight: `${w}px` } : { minWidth: `${w}px` }
  }
  return {}
})

// Chevrons point the way the pane will move.
// In a column group 'start' is the top edge, so a start pane collapses upward.
const expandGlyph = computed(() => {
  if (cfg.value.icon) return cfg.value.icon
  if (column.value) return side.value === 'end' ? '˄' : '˅'
  return side.value === 'end' ? '‹' : '›'
})
const collapseGlyph = computed(() => {
  if (column.value) return side.value === 'end' ? '˅' : '˄'
  return side.value === 'end' ? '›' : '‹'
})

function onToggle() {
  ctl.toggle(props.paneId)
  emit('toggle')
}
function onClick() {
  ctl.focus(props.paneId)
  emit('focus')
}
function onIndicatorExpand() {
  if (ctl.drawers.value) {
    ctl.toggle(props.paneId)
  } else {
    closePeek()
    ctl.expand(props.paneId)
    ctl.focus(props.paneId)
  }
  emit('toggle')
}
/** Entering the overlay cancels the pending close; leaving it closes at once. */
function onBodyEnter() {
  if (peeking.value) clearPeekTimer()
}
function onBodyLeave() {
  // A finger that lifts also leaves. A drawer waits for a tap outside.
  if (peeking.value && !ctl.drawers.value) closePeek()
}
</script>

<template>
  <div
    ref="rootEl"
    class="pane"
    :class="{
      'pane--collapsed': collapsed,
      'pane--focused': st.focused,
      'pane--ringless': cfg.focusRing === false,
      'pane--dragging': ctl.isDragging.value,
      'pane--peeking': peeking,
      'pane--drawer': drawer,
      'pane--end': side === 'end',
      'pane--column': column,
    }"
    :style="[paneStyle, { transition: transitionStyle }]"
    :data-pane="paneId"
    :data-pane-collapsed="collapsed ? '' : undefined"
    :data-pane-hidden="hidden ? '' : undefined"
    @click="onClick"
  >
    <!-- Collapsed chrome. Rendered whatever the state, faded/click-through when
         expanded, so the cross-fade has something to fade between. -->
    <template v-if="collapsible">
      <template v-if="hasCollapsedSlot">
        <div class="pane__collapsed" :inert="!collapsed || undefined" @click.stop="onClick">
          <slot name="collapsed" :pane="slotState" :controller="ctl" :expand="onIndicatorExpand" />
        </div>
        <!-- The way back (part 3 of the header). Always rendered so it
             cross-fades with the collapsed chrome; `disabled` and `aria-hidden`
             while expanded so it is neither tabbable nor in the a11y tree
             then. -->
        <button
          type="button"
          class="pane__expand"
          data-pane-expand
          :disabled="!collapsed"
          :aria-hidden="collapsed ? undefined : 'true'"
          :aria-expanded="peeking"
          :aria-label="`Expand ${label}`"
          :title="`Expand ${label}`"
          @click.stop="onIndicatorExpand"
        >
          {{ expandGlyph }}
        </button>
      </template>
      <PaneIndicator
        v-else
        :definition="indicator"
        :label="label"
        :icon="expandGlyph"
        :axis="ctl.axis"
        :side="side"
        :collapsed="collapsed"
        :peeking="peeking"
        @expand="onIndicatorExpand"
        @menu="emit('indicator-menu', $event)"
        @peek-enter="openPeek"
        @peek-leave="schedulePeekClose"
      />
    </template>

    <!-- Full content. Kept mounted through the collapse so it can slide and
         fade rather than vanish; `inert` keeps it out of tab order + a11y tree
         while it is hidden. -->
    <div
      ref="bodyEl"
      class="pane__body"
      :role="drawer ? 'dialog' : undefined"
      :aria-label="drawer ? label : undefined"
      :tabindex="drawer ? -1 : undefined"
      :style="bodyStyle"
      :inert="(collapsed && !peeking) || undefined"
      @pointerenter="onBodyEnter"
      @pointerleave="onBodyLeave"
    >
      <div v-if="showHeader" class="pane__header">
        <span class="pane__title">{{ label }}</span>
        <button
          type="button"
          class="pane__collapse"
          aria-label="Collapse pane"
          @click.stop="onToggle"
        >
          {{ collapseGlyph }}
        </button>
      </div>
      <div class="pane__content">
        <slot />
      </div>
    </div>
  </div>
</template>

<style scoped>
.pane {
  position: relative;
  /* The border counts in the size, so a pane takes exactly what the controller
     reserves for it, with or without a box-sizing reset in the host. */
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-right: 1px solid var(--pane-border, #e5e7eb);
  background: var(--pane-surface, #ffffff);
  border-radius: var(--pane-radius, 0);
  /* transition is set inline (transitionStyle) so open/close can animate the size
     while drags/clamps stay instant. */
}
/* Column axis: the hairline is the bottom edge, not the right one. */
.pane--column {
  border-right-width: 0;
  border-bottom: 1px solid var(--pane-border, #e5e7eb);
}
/* The ring is an overlay, not a box-shadow. An inset box-shadow paints as
   part of `.pane`'s own background/border step, which happens before its
   descendants, so any child with an opaque background flush to the edge (a
   scrolled row, a list that fills the pane) paints over it. This `::after`
   overlay sits in front of `.pane__body`'s content instead (z-index above
   `.pane__collapsed`). With `inset: 0` and `pointer-events: none` it never
   affects layout or interaction. Always rendered and faded by opacity, so
   the fade transition still works when `pane--focused` toggles. */
.pane::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: var(--pane-focus-ring-z, 90);
  border: 1px solid var(--pane-focus-ring, rgba(59, 130, 246, 0.5));
  border-radius: inherit;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--pane-motion-fast, 0.15s ease);
}
.pane--focused::after {
  opacity: 1;
}
.pane--ringless::after {
  display: none;
}
/* A collapsed pane is a narrow strip and competes for hover with whatever an
   app lays over the layout edge (window resize strips, most often). It wins. */
.pane--collapsed {
  z-index: var(--pane-indicator-z, 70);
}
/* Row axis, docked on the right: the hairline belongs on the leading edge.
   Only while collapsed; an expanded pane keeps its right-edge border. */
.pane--collapsed.pane--end:where(:not(.pane--column)) {
  border-right-width: 0;
  border-left: 1px solid var(--pane-border, #e5e7eb);
}

/* Docked on the bottom (column axis): leading edge is the top. */
.pane--column.pane--collapsed.pane--end {
  border-bottom-width: 0;
  border-top: 1px solid var(--pane-border, #e5e7eb);
}

.pane__collapsed {
  position: absolute;
  inset: 0;
  z-index: 2;
  box-sizing: border-box;
  /* Reserves the strip `.pane__expand` occupies. Without it the button paints
     over the slot's first row, which reads as a clipped tile rather than a
     control above one. */
  padding-top: var(--pane-expand-size, 22px);
  overflow: hidden;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--pane-motion-label, 0.18s ease) 0.14s;
}
.pane--collapsed > .pane__collapsed {
  opacity: 1;
  pointer-events: auto;
}

/* Column axis: the collapsed pane is a short, wide bar, so the expand button
   sits at its start (left) edge and the slot content clears it sideways. */
.pane--column > .pane__collapsed {
  padding-top: 0;
  padding-left: var(--pane-expand-size, 22px);
}

/* The strip at the head of the collapsed pane. `.pane__collapsed` pads itself
   clear of it, so the slot's own content starts below rather than under it.
   Follows the same cross-fade — a collapsed pane always shows one, an expanded
   pane never does. */
.pane__expand {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: center;
  height: var(--pane-expand-size, 22px);
  padding: 0;
  border: 0;
  background: var(--pane-expand-bg, var(--pane-indicator-bg, #ececef));
  color: var(--pane-expand-fg, var(--pane-indicator-fg, var(--pane-rail-fg, #8e8e96)));
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--pane-motion-label, 0.18s ease) 0.14s;
}
.pane--collapsed > .pane__expand {
  opacity: 1;
  pointer-events: auto;
}
.pane--column > .pane__expand {
  right: auto;
  bottom: 0;
  width: var(--pane-expand-size, 22px);
  height: auto;
}
.pane__expand:hover {
  background: var(--pane-indicator-bg-hover, #e0e0e5);
  color: var(--pane-indicator-fg-hover, inherit);
}
.pane__expand:focus-visible {
  outline: 2px solid
    var(--pane-indicator-focus-ring, var(--pane-focus-ring, rgba(59, 130, 246, 0.5)));
  outline-offset: -2px;
}

.pane__body {
  /* While it peeks it has a border, which counts in the overlay's size. */
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  /* Fade in behind the slide; out ahead of it. */
  transition: opacity var(--pane-motion-fade, 0.16s ease) 0.1s;
}
.pane--collapsed > .pane__body {
  opacity: 0;
  transition: opacity var(--pane-motion-fade-out, 0.1s ease);
}

/* Peek: the body lifts out of flow and overlays the neighbour. The pane itself
   keeps its indicator width, so nothing in the row moves. */
.pane--peeking {
  overflow: visible;
  z-index: var(--pane-peek-z, 80);
}
.pane--peeking > .pane__body {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 100%;
  opacity: 1;
  pointer-events: auto;
  background: var(--pane-surface, #ffffff);
  border-right: 1px solid var(--pane-border, #e5e7eb);
  box-shadow: var(--pane-peek-shadow, 16px 0 38px rgba(0, 0, 0, 0.16));
  transition: opacity var(--pane-motion-fade, 0.16s ease);
}
.pane--peeking.pane--end:where(:not(.pane--column)) > .pane__body {
  left: auto;
  right: 100%;
  border-right: 0;
  border-left: 1px solid var(--pane-border, #e5e7eb);
  box-shadow: var(--pane-peek-shadow-end, -16px 0 38px rgba(0, 0, 0, 0.16));
}

/* Peek, column axis: the body drops below the pane (above it when docked
   at the end) instead of sliding out beside it. */
.pane--column.pane--peeking > .pane__body {
  top: 100%;
  right: 0;
  bottom: auto;
  left: 0;
  border-right: 0;
  border-bottom: 1px solid var(--pane-border, #e5e7eb);
  box-shadow: var(--pane-peek-shadow-column, 0 16px 38px rgba(0, 0, 0, 0.16));
}
.pane--column.pane--peeking.pane--end > .pane__body {
  top: auto;
  bottom: 100%;
  border-bottom: 0;
  border-top: 1px solid var(--pane-border, #e5e7eb);
  box-shadow: var(--pane-peek-shadow-column-end, 0 -16px 38px rgba(0, 0, 0, 0.16));
}

.pane__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.5rem 0.75rem;
  border-bottom: 1px solid var(--pane-border, #e5e7eb);
  flex-shrink: 0;
}
.pane__title {
  font-size: 0.7rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--pane-header-fg, #6b7280);
}
.pane__collapse {
  border: 0;
  background: transparent;
  cursor: pointer;
  color: var(--pane-header-fg, #6b7280);
  font-size: 0.85rem;
  line-height: 1;
}
/* A finger needs 44px. The header grows to hold it, and so does the expand
   button of a pane with its own collapsed content. */
@media (pointer: coarse) {
  .pane {
    --pane-expand-size: 44px;
  }
  .pane__header {
    padding-block: 0;
  }
  .pane__collapse {
    min-width: 44px;
    min-height: 44px;
    margin-right: -0.75rem;
  }
}
.pane__content {
  flex: 1;
  overflow: auto;
  min-height: 0;
}

@media (prefers-reduced-motion: reduce) {
  .pane,
  .pane::after,
  .pane__body,
  .pane__collapsed {
    transition: none !important;
  }
}
</style>
