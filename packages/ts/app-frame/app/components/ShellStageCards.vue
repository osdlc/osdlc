<script setup lang="ts">
// @experimental
/**
 * The stage-card renderer — the frame COMPOSING a `one-tiled` view.
 *
 * : a view that accepts `one-tiled` is handed one item at a time, and
 * the shell renders one instance per item in scope. This is that, and it is
 * the frame's second slot renderer: `<ShellContextDock>` paints `panel` into
 * the layout's `aux` rail, this paints `stage-card` onto the centre stage.
 *
 * One registry query — `resolveStageCards(view)`, whose subject is pinned to
 * `scopeItem` — crossed with the active scope. Each instance is handed the one
 * `context` prop the dock already established, naming its OWN item.
 *
 * It resolves, fetches, filters and sorts nothing: `resolveStageCards` is the
 * whole of the resolution and `order` the whole of the ordering. A card reads
 * its own item from the handle its context carries, and `useScopedRead`
 * already owns reading ACROSS items, so this must not become a second.
 *
 * ── Two policies left open
 *
 * **Every item in scope gets a tile.** No cap, no pagination, no "and 5 more".
 * A cap would repeat the honesty failure one level down: the scope would say N
 * and the stage would show fewer.  puts the revisit at eight items.
 *
 * **The frame owns the grid.** A card fills its tile and influences nothing
 * outside it — not the column count, not the order, not how many columns it
 * spans. The tile itself is a separator and nothing more: no background, so a
 * card that paints its own ground still gets it.
 *
 * Each tile's card is provider code, so it sits in a `ShellSlotBoundary`: a
 * card that throws costs its own tile. The boundary's `resetKey` is the tile's
 * context, so a card that failed for one scope or view is tried again when
 * either changes, rather than staying failed until the tile remounts.
 */
import { useActiveScope } from '../composables/useActiveScope'
import ShellSlotBoundary from './ShellSlotBoundary.vue'
import {
  capabilityContextKey,
  stageCardContext,
  useCapabilityContext,
  useStageCards,
} from '../composables/useCapabilities'

const cards = useStageCards()
const scope = useActiveScope()
// For the view alone — the subject and selection on it are the LIVE ones, and
// a tile's are its own. `stageCardContext` builds those.
const context = useCapabilityContext()
</script>

<template>
  <div
    v-if="cards.length && scope.length"
    class="shell-stage-cards grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3"
    data-shell-stage-cards
  >
    <template v-for="card in cards" :key="card.id">
      <div
        v-for="item in scope"
        :key="`${card.id}:${item.id}`"
        class="shell-stage-cards__tile"
        :data-shell-stage-card="card.id"
        :data-shell-stage-card-item="item.id"
      >
        <ShellSlotBoundary
          v-if="card.component"
          :label="card.title"
          :reset-key="capabilityContextKey(stageCardContext(item, scope, context.view))"
          source="shell-stage-cards"
        >
          <component
            :is="card.component as any"
            :context="stageCardContext(item, scope, context.view)"
          />
        </ShellSlotBoundary>
        <p v-else class="shell-stage-cards__empty">{{ card.title }} registered no renderer.</p>
      </div>
    </template>
  </div>
</template>

<style scoped>
/* The stage's own padding: the routed page this replaces brings its own, and
   a grid flush against the pane edges would read as a layout bug. */
.shell-stage-cards {
  padding: 12px;
}

.shell-stage-cards__tile {
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--ds-border-subtle);
  border-radius: var(--ds-radius-surface);
}

/* The dock's wording, for the same case: a capability that claimed a slot and
   shipped nothing to paint in it. */
.shell-stage-cards__empty {
  margin: 0;
  padding: 12px;
  color: var(--ds-text-muted);
  font-size: 11.5px;
}
</style>
