<script setup lang="ts">
// @experimental
/**
 * The centre stage, in as many stages as the layout tree holds.
 *
 * The design is `SplitStage.stories.ts` (in
 * : documents
 * side by side inside the ONE `main` pane, one tab strip each, a divider
 * between them. The stages are deliberately NOT more panes — a pane is a
 * region of the shell, persisted, collapsible and addressable by the layout
 * control, and a second document is none of those. It opens with a document
 * and closes with it. `@osdlc/panes-vue` also builds its pane array once from the
 * config it is constructed with, so a pane that came and went with a tab is
 * not a thing it can be asked for.
 *
 * # Boxes, not nesting
 *
 * The tree lives in `useDocumentTabs`; `flattenLayout` turns it into a flat
 * list of absolute boxes, and this file draws one {@link StageColumn} per
 * stage at the box it was given. A recursive renderer would be the obvious
 * shape and is the wrong one: it re-parents the routed stage on every split,
 * and re-parenting remounts the `<NuxtPage>` inside it, throwing away the
 * page's scroll position and any state it holds. Drawn from a flat list, a
 * split changes one stage's `style` and mounts nothing.
 *
 * # Dividers
 *
 * Each split gets a draggable divider on its seam, writing a ratio back into
 * the tree. `@osdlc/panes-vue`'s own `PaneDivider` is not reusable here: it
 * resizes panes through the pane-group controller, which these stages do not
 * belong to. The pointer-capture
 * and full-frame-overlay mechanics below are the same, for the same reason —
 * a drag must keep receiving moves outside the divider's own box, and nothing
 * under the pointer may steal them.
 *
 * # Focus, and the dock
 *
 * Whichever stage was last focused is the one the shell selection follows, so
 * the `aux` rail describes the document you are actually looking at.
 * `focusStage` is the whole of it, and it is a no-op for the stage that
 * already has focus — clicking around inside the stage you are in must not
 * overwrite a selection something else made.
 */
import { computed, onUnmounted, ref } from 'vue'
import {
  resizeSplit,
  useDocumentTabs,
  useStageLayout,
  useTabDrag,
} from '../composables/useDocumentTabs'
import { ratioFromDrag, type DividerPlacement, type StageBox } from '../utils/stageTree'

defineProps<{
  /** The frame is composing a `one-tiled` view: cards in place of the page. */
  tiled: boolean
  /** `useStageScopeCapability()`'s two facts, published for a fleet sweep. */
  kind: string
  arity: string
}>()

const layout = useStageLayout()
const { focusedStage } = useDocumentTabs()
const dragging = useTabDrag()

/** More than one stage. Nothing is drawn as "focused" while there is only one. */
const split = computed(() => layout.value.stages.length > 1)

const frame = ref<HTMLElement | null>(null)

/** The divider being dragged, and what the drag started from. */
const drag = ref<{
  id: string
  direction: DividerPlacement['direction']
  ratio: number
  origin: number
  extent: number
} | null>(null)

function boxStyle(box: StageBox) {
  return {
    left: `${box.left}%`,
    top: `${box.top}%`,
    width: `${box.width}%`,
    height: `${box.height}%`,
  }
}

/**
 * A divider's box, MINUS the axis it divides: the seam is flat there, and an
 * inline `width: 0%` would beat the stylesheet's grab width and draw nothing.
 * The class owns the thickness; this owns where the seam is.
 */
function dividerStyle(divider: DividerPlacement) {
  const { left, top, width, height } = divider.box
  return divider.direction === 'row'
    ? { left: `${left}%`, top: `${top}%`, height: `${height}%` }
    : { left: `${left}%`, top: `${top}%`, width: `${width}%` }
}

function startResize(event: PointerEvent, divider: DividerPlacement): void {
  const host = frame.value
  if (event.button !== 0 || host === null) return
  const rect = host.getBoundingClientRect()
  const along = divider.direction === 'row' ? rect.width : rect.height
  drag.value = {
    id: divider.id,
    direction: divider.direction,
    ratio: divider.ratio,
    origin: divider.direction === 'row' ? event.clientX : event.clientY,
    extent: (along * divider.extent) / 100,
  }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  document.addEventListener('pointermove', onMove)
  document.addEventListener('pointerup', stopResize)
  // `pointercancel` as well as `pointerup`: a touch the system takes over for a
  // gesture of its own ends the drag without ever sending an up, and the shield
  // below would then sit over the whole stage for the rest of the session.
  document.addEventListener('pointercancel', stopResize)
}

function onMove(event: PointerEvent): void {
  const held = drag.value
  if (held === null) return
  const at = held.direction === 'row' ? event.clientX : event.clientY
  resizeSplit(held.id, ratioFromDrag(held.ratio, at - held.origin, held.extent))
}

function stopResize(): void {
  drag.value = null
  document.removeEventListener('pointermove', onMove)
  document.removeEventListener('pointerup', stopResize)
  document.removeEventListener('pointercancel', stopResize)
}

onUnmounted(stopResize)
</script>

<template>
  <div
    ref="frame"
    class="stage-split"
    data-shell-stage-split
    :data-shell-stage-split-on="split"
    :data-shell-stage-count="layout.stages.length"
  >
    <!-- Keyed on the stage id and never re-parented, so the routed stage keeps
         its `<NuxtPage>` across every reshape. -->
    <div
      v-for="placement in layout.stages"
      :key="placement.id"
      class="stage-split__cell"
      :style="boxStyle(placement.box)"
    >
      <StageColumn
        :stage="placement.id"
        :focused="split && focusedStage === placement.id"
        :tiled="tiled"
        :kind="kind"
        :arity="arity"
      >
        <!-- The routed page. Handed to every stage and rendered by one: only
             the routed stage draws its default slot. -->
        <slot />
      </StageColumn>
    </div>

    <div
      v-for="divider in layout.dividers"
      :key="divider.id"
      class="stage-split__divider"
      :class="[
        `stage-split__divider--${divider.direction}`,
        // Out of the way while a tab is in flight: the divider outranks the
        // stages' drop overlays, so left alone it would swallow every drop
        // landing on the few pixels of seam either side of it.
        { 'stage-split__divider--inert': dragging !== null },
      ]"
      role="separator"
      :data-shell-stage-divider="divider.id"
      :aria-orientation="divider.direction === 'row' ? 'vertical' : 'horizontal'"
      :style="dividerStyle(divider)"
      @pointerdown="startResize($event, divider)"
    />

    <!-- Laid over everything for the duration of a divider drag so an iframe or
         a scroll container cannot swallow the pointer moves. -->
    <div
      v-if="drag !== null"
      class="stage-split__shield"
      :class="`stage-split__shield--${drag.direction}`"
    />
  </div>
</template>

<style scoped>
/* Every stage and divider is placed absolutely from the flattened tree, so the
   box each one gets is the whole of the layout decision. */
.stage-split {
  position: relative;
  height: 100%;
  width: 100%;
  min-height: 0;
  overflow: hidden;
}

.stage-split__cell {
  position: absolute;
  overflow: hidden;
}

/* Centred on the seam rather than inset into it: the boxes either side are the
   tree's own percentages, and taking a few pixels out of them would make the
   layout depend on the frame's pixel size. The pane package's 5px, struck in
   `--ds-border-strong` — this one separates two documents rather than two
   regions, so it has to read against the focused stage's own ring. */
.stage-split__divider {
  position: absolute;
  z-index: 90;
  background: var(--ds-border-strong);
}

.stage-split__divider--row {
  width: 5px;
  margin-left: -2.5px;
  cursor: col-resize;
}

.stage-split__divider--column {
  height: 5px;
  margin-top: -2.5px;
  cursor: row-resize;
}

.stage-split__divider:hover {
  background: var(--ds-focus-ring-color);
}

.stage-split__divider--inert {
  pointer-events: none;
}

.stage-split__shield {
  position: absolute;
  inset: 0;
  z-index: 9999;
  user-select: none;
}

.stage-split__shield--row {
  cursor: col-resize;
}

.stage-split__shield--column {
  cursor: row-resize;
}
</style>
