<script setup lang="ts">
/**
 * Draggable divider that resizes its resizable neighbour(s). Vertical in a row
 * group, horizontal in a column group (the controller's `axis` decides).
 *
 * Rendered inline between two panes. During a drag it lays a full-viewport
 * overlay so iframes/other content can't steal the pointer, and captures the
 * pointer so it keeps receiving moves outside its own box. See `END_EVENTS` for
 * what ends a drag.
 *
 * This is structural only — it hands the drag to applyDividerDrag(), which
 * resizes whichever adjacent pane is resizable.
 *
 * Keyboard: in a column group the divider is a focusable ARIA separator and
 * ArrowUp / ArrowDown move it by {@link KEY_STEP} px (Shift: {@link KEY_STEP_LARGE}).
 * This is the divider's own focus-local behaviour, not a global key registry.
 * Row dividers stay pointer-only.
 */
import { onUnmounted, ref, watch } from 'vue'
import { applyDividerDrag } from './dividerDrag.ts'
import { usePaneGroup } from './usePaneGroup.ts'

const props = defineProps<{ left: string; right: string }>()

const ctl = usePaneGroup()
const dragging = ref(false)
const column = ctl.axis === 'column'

/** Pixels moved per arrow press. */
const KEY_STEP = 16
/** Pixels moved per arrow press with Shift held. */
const KEY_STEP_LARGE = 64

/**
 * Events that end a drag. A touch or pen gesture the browser takes over fires
 * `pointercancel` (and drops the capture) instead of `pointerup`.
 */
const END_EVENTS = ['pointerup', 'pointercancel', 'lostpointercapture'] as const

/** The pointer that started the drag. Any other pointer on the screen is ignored. */
let dragPointer: number | undefined
let startPos = 0
let startLeft = 0
let startRight = 0

/** Size along the group's axis (width in a row, height in a column). */
function widthOf(id: string): number {
  return ctl.isResizable(id) ? ctl.state[id]!.width : 0
}

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0) return
  if (dragging.value && e.pointerId !== dragPointer) return
  // First, because it throws for a pointer that is already gone.
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  dragPointer = e.pointerId
  dragging.value = true
  ctl.isDragging.value = true
  startPos = column ? e.clientY : e.clientX
  startLeft = widthOf(props.left)
  startRight = widthOf(props.right)
  document.addEventListener('pointermove', onPointerMove)
  for (const type of END_EVENTS) document.addEventListener(type, onPointerEnd)
}

function onPointerMove(e: PointerEvent) {
  if (e.pointerId !== dragPointer) return
  applyDividerDrag(
    ctl,
    props.left,
    props.right,
    startLeft,
    startRight,
    (column ? e.clientY : e.clientX) - startPos,
  )
}

function onPointerEnd(e: PointerEvent) {
  if (e.pointerId === dragPointer) endDrag()
}

function endDrag() {
  dragging.value = false
  ctl.isDragging.value = false
  document.removeEventListener('pointermove', onPointerMove)
  for (const type of END_EVENTS) document.removeEventListener(type, onPointerEnd)
}

function onKeyDown(e: KeyboardEvent) {
  if (!column) return
  // Leave Cmd/Ctrl/Alt+Arrow to the app (window and editor shortcuts).
  if (e.ctrlKey || e.metaKey || e.altKey) return
  let direction = 0
  if (e.key === 'ArrowDown') direction = 1
  else if (e.key === 'ArrowUp') direction = -1
  else return
  e.preventDefault()
  const step = (e.shiftKey ? KEY_STEP_LARGE : KEY_STEP) * direction
  applyDividerDrag(ctl, props.left, props.right, widthOf(props.left), widthOf(props.right), step)
}

// Hiding a neighbour can hand this divider another pane. The drag's start sizes
// belong to the old pair, so the drag ends there.
watch(
  () => [props.left, props.right],
  () => {
    if (dragging.value) endDrag()
  },
)

// Only this divider's own drag: another divider of the group may be mid-drag.
onUnmounted(() => {
  if (dragging.value) endDrag()
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="dragging"
      class="pane-divider__overlay"
      :class="{ 'pane-divider__overlay--column': column }"
    />
  </Teleport>

  <div
    class="pane-divider"
    :class="{ 'pane-divider--dragging': dragging, 'pane-divider--column': column }"
    :role="column ? 'separator' : undefined"
    :aria-orientation="column ? 'horizontal' : undefined"
    :tabindex="column ? 0 : undefined"
    :aria-label="column ? 'Resize panes' : undefined"
    @pointerdown="onPointerDown"
    @keydown="onKeyDown"
  >
    <div class="pane-divider__line" />
  </div>
</template>

<style scoped>
.pane-divider {
  /* 5px with the padding, the size the controller reserves for a divider. */
  box-sizing: border-box;
  flex: 0 0 5px;
  display: flex;
  align-items: stretch;
  justify-content: center;
  cursor: col-resize;
  position: relative;
  z-index: 10;
  padding: 0 2px;
  /* Keep touch drags from turning into a browser pan, which cancels the pointer. */
  touch-action: none;
}

/* Column axis: the divider is a horizontal bar between stacked panes. */
.pane-divider--column {
  flex: 0 0 5px;
  flex-direction: column;
  cursor: row-resize;
  padding: 2px 0;
}
.pane-divider--column:focus-visible {
  outline: 2px solid var(--pane-focus-ring, rgba(59, 130, 246, 0.5));
  outline-offset: -2px;
}

.pane-divider__line {
  width: 1px;
  background: var(--pane-border, #e5e7eb);
  transition:
    background-color 0.15s ease,
    opacity 0.15s ease;
}

.pane-divider--column .pane-divider__line {
  width: auto;
  height: 1px;
}

.pane-divider:hover .pane-divider__line,
.pane-divider:focus-visible .pane-divider__line,
.pane-divider--dragging .pane-divider__line {
  background: var(--pane-divider-hover, var(--pane-accent, #3b82f6));
}

.pane-divider__overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
  cursor: col-resize;
  user-select: none;
}
.pane-divider__overlay--column {
  cursor: row-resize;
}
</style>
