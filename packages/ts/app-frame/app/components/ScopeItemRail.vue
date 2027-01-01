<script setup lang="ts">
// @experimental
/**
 * The collapsed scope-item mini-rail: one hue tile per item, ~56px wide.
 *
 * This component knows nothing about panes. It is DESIGNED to be dropped into
 * `@osdlc/panes-vue`'s `#<paneId>-collapsed` slot — the slot that exists exactly
 * so a collapsed pane can be app content instead of a registered indicator —
 * but it renders anywhere, and the panes package needed no change to host it
 * (extension contract §2b.3: *a pane with a custom collapsed slot, not a
 * special case baked into the pane*).
 *
 * The rail stays FUNCTIONAL while collapsed: a tile carries scope, so the user
 * can re-scope without re-opening the column. A tile click toggles scope once
 * the double-click window has passed, and a double-click focuses instead, so
 * focusing never toggles scope on the way in (see `createSingleClickGate`).
 * Any other tile action runs a waiting toggle first, so actions land in the
 * order they were made; focus changed from outside drops it instead.
 *
 * The 56px width is the PANE's business (`PaneConfig.collapsedWidth`), which is
 * why the rail sizes to 100% of whatever strip it is given rather than pinning
 * a width of its own.
 */
import { nextTick, onBeforeUnmount, watch } from 'vue'
import { nextScope, isScopeItemAvailable, type ScopeItem } from '../composables/useScopeSelection'
import { createSingleClickGate, scopeItemHueStyle, scopeItemInitials } from '../utils/scopeItems'

const props = withDefaults(
  defineProps<{
    items: readonly ScopeItem[]
    scope?: readonly string[]
    focused?: string | null
    allowEmpty?: boolean
    /** STRATEGY — may this item be put in or out of scope? */
    canScope?: (item: ScopeItem) => boolean
    /** STRATEGY — may this item be focused? */
    canFocus?: (item: ScopeItem) => boolean
    /** STRATEGY — the tile glyph. Default: the label's first two characters, uppercased. */
    initials?: (item: ScopeItem) => string
    /** STRATEGY — the tile's native tooltip. */
    itemTitle?: (item: ScopeItem, state: { inScope: boolean; focused: boolean }) => string
    /** STRATEGY — extra attributes per tile (app-owned e2e hooks, ids). */
    itemAttrs?: (item: ScopeItem) => Record<string, unknown>
    label?: string
  }>(),
  {
    scope: () => [],
    focused: null,
    allowEmpty: false,
    canScope: undefined,
    canFocus: undefined,
    initials: undefined,
    itemTitle: undefined,
    itemAttrs: undefined,
    label: 'Scope items',
  },
)

const emit = defineEmits<{
  (e: 'update:scope', ids: string[]): void
  (e: 'update:focused', id: string | null): void
  (e: 'item-context', item: ScopeItem, event: MouseEvent): void
}>()

const mayScope = (item: ScopeItem) => (props.canScope ?? isScopeItemAvailable)(item)
const mayFocus = (item: ScopeItem) => (props.canFocus ?? isScopeItemAvailable)(item)
const glyphOf = (item: ScopeItem) => (props.initials ?? scopeItemInitials)(item)

const inScope = (item: ScopeItem) => props.scope.includes(item.id)
const isFocused = (item: ScopeItem) => props.focused === item.id

function titleOf(item: ScopeItem) {
  return props.itemTitle
    ? props.itemTitle(item, { inScope: inScope(item), focused: isFocused(item) })
    : item.label
}

function toggle(item: ScopeItem) {
  if (!mayScope(item)) return
  emit('update:scope', nextScope(props.scope, item.id, { allowEmpty: props.allowEmpty }))
}

function focus(item: ScopeItem) {
  if (!mayFocus(item)) return
  emit('update:focused', isFocused(item) ? null : item.id)
}

const tileClicks = createSingleClickGate()
onBeforeUnmount(tileClicks.flush)
// Focus moved by someone else (a band, a shortcut) has already stashed the
// scope; a toggle landing now would edit the focused scope behind it.
watch(() => props.focused, tileClicks.cancelAll)

/**
 * Run `act` after any tile click still waiting. When one ran, its scope has to
 * come back down as props first, or `act` would build on the scope before it.
 */
async function afterWaitingClicks(act: () => void) {
  if (tileClicks.flush()) await nextTick()
  act()
}

function onTileClick(item: ScopeItem, event: MouseEvent) {
  // An item that cannot be focused has no double-click to wait for.
  if (!mayFocus(item)) void afterWaitingClicks(() => toggle(item))
  else tileClicks.click(item.id, event, () => toggle(item))
}

function onTileDblclick(item: ScopeItem) {
  tileClicks.cancel(item.id)
  void afterWaitingClicks(() => focus(item))
}
</script>

<template>
  <div class="scope-rail" role="list" :aria-label="label">
    <slot name="top" />

    <button
      v-for="item in items"
      :key="item.id"
      type="button"
      class="scope-tile touch-target touch-menu"
      :class="{
        'scope-tile--in-scope': inScope(item),
        'scope-tile--focused': isFocused(item),
        'scope-tile--unavailable': !isScopeItemAvailable(item),
      }"
      :style="scopeItemHueStyle(item)"
      v-bind="props.itemAttrs?.(item) ?? {}"
      data-scope-tile
      :data-scope-item="item.id"
      :data-scope-in="inScope(item) ? '' : undefined"
      :data-scope-focused="isFocused(item) ? '' : undefined"
      :data-scope-unavailable="isScopeItemAvailable(item) ? undefined : ''"
      role="listitem"
      :title="titleOf(item)"
      :aria-pressed="inScope(item)"
      @click.stop="onTileClick(item, $event)"
      @dblclick.stop="onTileDblclick(item)"
      @contextmenu="emit('item-context', item, $event)"
    >
      <!-- Whole-tile override for a domain that wants more than a glyph
           (a health arc, a badge, an icon). -->
      <slot name="tile" :item="item" :in-scope="inScope(item)" :focused="isFocused(item)">
        {{ glyphOf(item) }}
      </slot>
    </button>

    <slot name="bottom" />
  </div>
</template>

<style scoped>
/* `.vmini{width:56px;gap:8px;padding:12px 0}` — width comes from the pane. */
.scope-rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 12px 0;
  width: 100%;
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  background: var(--ds-bg-rail);
}

/* `.vmini .tile{width:36px;height:36px;border-radius:11px;font-size:11px;
   font-weight:700;color:#fff}` — 11px IS `--ds-radius-tile`, so tiles ride
   the radius axis with every other chrome corner. */
.scope-tile {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border: 0;
  border-radius: var(--ds-radius-tile);
  background: var(--ds-vault-color);
  color: var(--ds-vault-fg);
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
  box-shadow: var(--ds-shadow-control);
}
/* `.tile.sel` — a 2px gap in the rail's own ground, then the accent ring, so
   the ring reads as separate from the tile rather than as a thick border. */
.scope-tile--in-scope {
  box-shadow:
    0 0 0 2px var(--ds-bg-rail),
    0 0 0 4px var(--ds-accent);
}
/* `.tile.foc` — same shape, the item's own hue instead of the accent. */
.scope-tile--focused {
  box-shadow:
    0 0 0 2px var(--ds-bg-rail),
    0 0 0 4px var(--ds-vault-color);
}
/* `.tile.off{opacity:.45}`. The mock also applies `grayscale(1)`; here the
   fill is already the flat offline stop, so the filter would be a no-op. */
.scope-tile--unavailable {
  opacity: 0.45;
  cursor: default;
}

.scope-tile:focus-visible {
  outline: var(--ds-focus-ring-width) solid var(--ds-focus-ring-color);
  outline-offset: 2px;
}
</style>
