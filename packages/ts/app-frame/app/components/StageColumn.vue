<script setup lang="ts">
// @experimental
/**
 * One stage of the split layout: a tab strip over a document, plus the drop
 * target that reshapes the layout around it.
 *
 * # Routed, or not
 *
 * Exactly one stage is ROUTED — the tree's root ({@link ROOT_STAGE}) — and it
 * renders the default slot, which is the host's `<NuxtPage>`, so a deep link
 * and a reload still land on a document. It also carries the
 * window's own chrome, the sub-function strip and the scope banner, because
 * those belong to the experience the route is on and the route is this stage.
 *
 * No other stage can be routed: one router serves one page. They render their
 * active document through the capability registry's `lens` slot instead —
 * `resolveLens` is asked what draws the document's own `view` key, and the
 * answer is mounted.
 *
 * That asymmetry is the cost of splitting, and it has one visible edge: a
 * document whose tab names no `view` has no renderer to mount here, so the
 * stage says so rather than guessing. The frame cannot read a document — what
 * is inside one is the host's business — and a host that wants every document
 * to open in any stage registers a lens for it.
 *
 * # Getting in, and reshaping
 *
 * A tab dragged over the body picks one of five landings: the four edges split
 * this stage in the direction the edge names and open the document in the new
 * half, and the middle moves it in beside the ones already here. The overlay
 * is drawn only while a document is in flight, and it covers the body alone —
 * the tab strip stays its own drop target, where a drop reorders rather than
 * reshapes.
 *
 * When the layout's limits are already reached, the edges are not offered: the
 * overlay reads as the middle wherever the pointer is, so the only gesture on
 * offer is the one the layout can honour.
 */
import { computed, ref, watch } from 'vue'
import {
  canSplitFrom,
  documentTabSource,
  droppedDocumentKey,
  endTabDrag,
  focusStage,
  splitToStage,
  useDocumentTabs,
  useTabDrag,
} from '../composables/useDocumentTabs'
import { dropEdgeAt, hintBox, ROOT_STAGE, type DropEdge, type StageId } from '../utils/stageTree'
import {
  capabilityContextKey,
  resolveLens,
  useDocumentCapabilityContext,
} from '../composables/useCapabilities'
import { registerTabSource } from '../composables/useTabSources'
import ShellSlotBoundary from './ShellSlotBoundary.vue'

const props = defineProps<{
  stage: StageId
  /** Whether this stage has focus, drawn only while the layout is split. */
  focused: boolean
  /** The frame is composing a `one-tiled` view: cards in place of the page. */
  tiled: boolean
  /** `useStageScopeCapability()`'s two facts, published for a fleet sweep. */
  kind: string
  arity: string
}>()

const routed = computed(() => props.stage === ROOT_STAGE)

const { active } = useDocumentTabs(props.stage)
const dragging = useTabDrag()

// This stage's strip takes the peer-tab commands while focus is inside it.
const root = ref<HTMLElement | null>(null)
registerTabSource(documentTabSource(props.stage, () => root.value))

/** What draws this stage's document, if its host registered anything. */
const lens = computed(() => resolveLens(active.value?.view))

/**
 * The lens's context names THIS stage's document, not the window's selection:
 * the two disagree whenever another stage has focus, and a lens reads the
 * selection to find out which document it was mounted for.
 */
const lensContext = useDocumentCapabilityContext(() => active.value)

/**
 * The landing the pointer is over, and the whole of what the hint draws: none
 * means the pointer is somewhere else and this stage draws nothing.
 *
 * Cleared when the gesture ends as well as on the way out, because a drag
 * abandoned with Escape fires neither `dragleave` nor `drop` — and a stale
 * edge would paint the next drag's hint before that drag had said anything.
 */
const edge = ref<DropEdge | null>(null)
watch(dragging, (key) => {
  if (key === null) edge.value = null
})

/**
 * Read a drag position as a landing. An edge the layout would refuse reads as
 * the middle, so the hint never promises a split that the drop will not make.
 */
function landingAt(event: DragEvent): DropEdge {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const at = dropEdgeAt(box, event.clientX, event.clientY)
  if (at === 'centre') return at
  const key = dragging.value
  return key !== null && canSplitFrom(key, props.stage) ? at : 'centre'
}

function track(event: DragEvent): void {
  edge.value = landingAt(event)
}

function land(event: DragEvent): void {
  // Read from the drop's own position rather than the last `dragover`: a drop
  // can arrive after a move the overlay never saw.
  const at = landingAt(event)
  const key = droppedDocumentKey(event)
  edge.value = null
  endTabDrag()
  if (key !== null) splitToStage(key, props.stage, at)
}

const hintStyle = computed(() => {
  const box = hintBox(edge.value ?? 'centre')
  return {
    left: `${box.left}%`,
    top: `${box.top}%`,
    width: `${box.width}%`,
    height: `${box.height}%`,
  }
})

/** What the hint promises: a new stage, or a place among the ones here. */
const hintLabel = computed(() => (edge.value === 'centre' ? 'Open here' : 'Split'))
</script>

<template>
  <section
    ref="root"
    class="stage-col"
    :class="{ 'stage-col--focused': focused }"
    :data-shell-stage="stage"
    :data-shell-stage-routed="routed ? 'true' : 'false'"
    @pointerdown="focusStage(stage)"
    @focusin="focusStage(stage)"
  >
    <ShellDocumentTabs :stage="stage" />
    <template v-if="routed">
      <ShellSubFunctionTabs />
      <ShellScopeNotice />
    </template>

    <div class="stage-col__frame">
      <!-- `kind` and `arity` are published for EVERY view under the strip,
           banner or no banner, and only by the routed stage: a banner renders
           only over a `scoped` surface that cannot cover the scope, so the two
           facts a fleet sweep has to judge are exactly the two a bannerless
           view would otherwise never state. -->
      <div
        v-if="routed"
        class="stage-col__body"
        :data-shell-stage-kind="kind"
        :data-shell-stage-arity="arity"
      >
        <ShellStageCards v-if="tiled" />
        <slot v-else />
      </div>
      <div v-else class="stage-col__body stage-col__body--lens" data-shell-stage-lens>
        <!-- Keyed on the document, so switching tabs REMOUNTS the lens: a lens
             holds a read and an edit buffer for one document, and carrying
             either across a tab switch is how an edit lands in the wrong file.
             Same rule as the routed stage's own. The key sits on the boundary,
             so a lens that failed for one document gets a fresh verdict for
             the next; `reset-key` does the same when the context changes
             under one document (the scope, the view). -->
        <ShellSlotBoundary
          v-if="lens?.component && active"
          :key="active.key"
          :label="lens.title"
          :reset-key="capabilityContextKey(lensContext)"
          source="shell-stage"
        >
          <component :is="lens.component as any" :context="lensContext" />
        </ShellSlotBoundary>
        <!-- "the main stage", not "the first": after a left or top drop the
             routed stage is no longer the one on the left. -->
        <p v-else class="stage-col__unrendered" data-shell-stage-no-lens>
          Nothing here can draw this document. Drag its tab back to the main stage to read it.
        </p>
      </div>

      <!-- Drawn only mid-drag, so it costs the stage no layout the rest of the
           time and never stands between a pointer and the document. -->
      <div
        v-if="dragging !== null"
        class="stage-col__drop"
        data-shell-stage-drop
        :data-shell-stage-drop-edge="edge ?? 'centre'"
        @dragover.prevent="track"
        @dragleave="edge = null"
        @drop.prevent.stop="land"
      >
        <!-- Only the stage the pointer is actually over draws one: a hint on
             every stage at once says nothing about where the drop will land. -->
        <div v-if="edge !== null" class="stage-col__hint" :style="hintStyle">
          <span class="stage-col__hint-label">{{ hintLabel }}</span>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* `m6`'s `.main` is a column: a fixed-height tab row and notice above a stage
   that takes the rest. Each stage of the split is one of those. */
.stage-col {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

/* The focused stage, drawn rather than borrowed from the pane package: inside
   one pane, which stage has focus is the frame's own concern. With a single
   stage there is nothing to distinguish, so nothing is drawn. */
.stage-col--focused {
  box-shadow: inset 0 0 0 1px var(--ds-focus-ring-color);
}

/* The drop overlay's containing block, so a hint's percentages are the
   document area's rather than the whole stage's — the tab strip above stays
   its own drop target. */
.stage-col__frame {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
}

.stage-col__body {
  height: 100%;
  overflow: auto;
}

/* A lens fills its stage, the way `/apps/browse` lets one fill the frame. The
   routed stage stays a plain scroll box, because every host page already lays
   itself out inside one. */
.stage-col__body--lens {
  display: flex;
  flex-direction: column;
}

.stage-col__unrendered {
  margin: 0;
  padding: 14px 16px;
  color: var(--ds-text-muted);
  font-size: 12px;
}

.stage-col__drop {
  position: absolute;
  inset: 0;
  z-index: 80;
}

/* The half (or whole) of the stage the drop would land in. */
.stage-col__hint {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px dashed var(--ds-border-strong);
  background: color-mix(in srgb, var(--ds-accent) 12%, transparent);
  pointer-events: none;
}

.stage-col__hint-label {
  padding: 4px 10px;
  border-radius: var(--ds-radius-surface);
  background: var(--ds-bg-surface);
  color: var(--ds-text-secondary);
  font-size: 12px;
}
</style>
