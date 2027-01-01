<script setup lang="ts">
// @experimental
/**
 * The expanded scope-item pane: one card per scope item.
 *
 * The framework half of the mock's scope column (`m9-collapse.html`). It
 * supplies LAYOUT, SELECTION and HUE and nothing else — every domain-specific
 * thing the mock's card shows (the health ring, the error/warning counts, the
 * aspect badges, the "Open ▾" menu, the filesystem path) arrives through a
 * named slot or a strategy prop. No domain noun appears anywhere in this file,
 * and none ever should: an app's binding decides what a scope item IS
 * (extension contract §2b.3, §2b.8).
 *
 * The card is a plain clickable div, not a `role="button"`. It carries two
 * REAL buttons — the `●/○` scope toggle and the `⌖` focus affordance — and
 * nesting interactive controls inside a button would break both of them. The
 * card-body click is a mouse convenience; the buttons are the accessible path.
 * The card-body click toggles scope only once the double-click window has
 * passed, and a double-click cancels it, so double-click-to-focus never
 * toggles scope on the way in (see `createSingleClickGate`). Any other action
 * this pane takes runs a waiting toggle first, so actions land in the order
 * they were made; focus changed from outside drops it instead.
 * Each button stops its `dblclick` as well as its clicks, so a double press on
 * one of them never reaches the card's own double-click-to-focus.
 *
 * Controlled by design: `scope` and `focused` come in as props and go out as
 * `update:*` events, so the app owns the state and its persistence
 * (§2b.4). `useScopeSelection()` ships the default store for apps that do not
 * want to hand-roll the toggle rules.
 */
import { computed, nextTick, onBeforeUnmount, useSlots, watch } from 'vue'
import { isScopeItemAvailable, nextScope, type ScopeItem } from '../composables/useScopeSelection'
import { createSingleClickGate, scopeItemHueStyle } from '../utils/scopeItems'

const props = withDefaults(
  defineProps<{
    items: readonly ScopeItem[]
    /** The multi-select scope set (ids). */
    scope?: readonly string[]
    /** The single focused item, orthogonal to `scope`. */
    focused?: string | null
    /** Let the last item leave scope. Off by default — see `nextScope`. */
    allowEmpty?: boolean
    /** Render the `●/○` toggle. */
    toggleable?: boolean
    /** Render the `⌖` focus affordance. */
    focusable?: boolean
    /** STRATEGY — may this item be put in or out of scope? */
    canScope?: (item: ScopeItem) => boolean
    /** STRATEGY — may this item be focused? */
    canFocus?: (item: ScopeItem) => boolean
    /** STRATEGY — the card's native tooltip. Domain wording lives here. */
    itemTitle?: (item: ScopeItem, state: { inScope: boolean; focused: boolean }) => string
    /**
     * STRATEGY — extra attributes per rendered part. The seam an app uses to
     * hang its own e2e hooks or analytics ids on generated rows without
     * forking the component; the package's own `data-scope-*` hooks stay put.
     */
    itemAttrs?: (item: ScopeItem, part: 'root' | 'toggle' | 'focus') => Record<string, unknown>
    /** Accessible name for the list. */
    label?: string
  }>(),
  {
    scope: () => [],
    focused: null,
    allowEmpty: false,
    toggleable: true,
    focusable: true,
    canScope: undefined,
    canFocus: undefined,
    itemTitle: undefined,
    itemAttrs: undefined,
    label: 'Scope items',
  },
)

const emit = defineEmits<{
  (e: 'update:scope', ids: string[]): void
  (e: 'update:focused', id: string | null): void
  /**
   * Fired for EVERY card click, including one the strategies refuse and both
   * clicks of a double-click. It fires at once, ahead of the scope toggle the
   * click may make once the double-click window has passed.
   */
  (e: 'item-click', item: ScopeItem, event: MouseEvent): void
  /** Right-click — the app's hook for a per-item menu. */
  (e: 'item-context', item: ScopeItem, event: MouseEvent): void
}>()

const slots = useSlots()

/** Availability is the DEFAULT of both strategies, never the rule itself. */
const mayScope = (item: ScopeItem) => (props.canScope ?? isScopeItemAvailable)(item)
const mayFocus = (item: ScopeItem) => (props.canFocus ?? isScopeItemAvailable)(item)

const inScope = (item: ScopeItem) => props.scope.includes(item.id)
const isFocused = (item: ScopeItem) => props.focused === item.id
const attrsOf = (item: ScopeItem, part: 'root' | 'toggle' | 'focus') =>
  props.itemAttrs?.(item, part) ?? {}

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

const cardClicks = createSingleClickGate()
onBeforeUnmount(cardClicks.flush)
// Focus moved by someone else (a band, a shortcut) has already stashed the
// scope; a toggle landing now would edit the focused scope behind it.
watch(() => props.focused, cardClicks.cancelAll)

/**
 * Run `act` after any card click still waiting. When one ran, its scope has to
 * come back down as props first, or `act` would build on the scope before it.
 */
async function afterWaitingClicks(act: () => void) {
  if (cardClicks.flush()) await nextTick()
  act()
}

function onCardClick(item: ScopeItem, event: MouseEvent) {
  emit('item-click', item, event)
  // An item that cannot be focused has no double-click to wait for.
  if (!mayFocus(item)) void afterWaitingClicks(() => toggle(item))
  else cardClicks.click(item.id, event, () => toggle(item))
}

function onCardDblclick(item: ScopeItem) {
  cardClicks.cancel(item.id)
  void afterWaitingClicks(() => focus(item))
}

/** The meta row exists only if the app filled it — an empty strip reads as a bug. */
const hasMetaRow = computed(
  () => !!(slots['item-meta'] || slots['item-actions'] || slots['item-badges']),
)
</script>

<template>
  <div class="scope-pane">
    <div v-if="slots.toolbar" class="scope-pane__toolbar">
      <slot name="toolbar" />
    </div>

    <div class="scope-pane__list" role="list" :aria-label="label">
      <div
        v-for="item in items"
        :key="item.id"
        class="scope-card touch-menu"
        :class="{
          'scope-card--in-scope': inScope(item),
          'scope-card--focused': isFocused(item),
          'scope-card--unavailable': !isScopeItemAvailable(item),
        }"
        :style="scopeItemHueStyle(item)"
        v-bind="attrsOf(item, 'root')"
        data-scope-card
        :data-scope-item="item.id"
        :data-scope-in="inScope(item) ? '' : undefined"
        :data-scope-focused="isFocused(item) ? '' : undefined"
        :data-scope-unavailable="isScopeItemAvailable(item) ? undefined : ''"
        role="listitem"
        :title="titleOf(item)"
        @click="onCardClick(item, $event)"
        @dblclick="onCardDblclick(item)"
        @contextmenu="emit('item-context', item, $event)"
      >
        <div class="scope-card__top">
          <!-- LEAD — the mock's 40px health ring lands here. The framework
               default is the hue dot, because a scope item's colour is the one
               thing the framework itself knows about it. -->
          <slot
            name="item-lead"
            :item="item"
            :in-scope="inScope(item)"
            :focused="isFocused(item)"
            :available="isScopeItemAvailable(item)"
          >
            <span class="scope-dot" />
          </slot>

          <div class="scope-card__ident">
            <div class="scope-card__name-row">
              <span class="scope-card__name">{{ item.label }}</span>
              <button
                v-if="focusable && mayFocus(item)"
                type="button"
                class="scope-card__focus touch-target"
                :aria-pressed="isFocused(item)"
                :aria-label="`Focus ${item.label}`"
                data-scope-focus
                v-bind="attrsOf(item, 'focus')"
                @click.stop="afterWaitingClicks(() => focus(item))"
                @dblclick.stop
              >
                ⌖
              </button>
              <button
                v-if="toggleable"
                type="button"
                class="scope-card__toggle touch-target"
                :aria-pressed="inScope(item)"
                :aria-label="`${inScope(item) ? 'Remove' : 'Add'} ${item.label} ${inScope(item) ? 'from' : 'to'} scope`"
                :disabled="!mayScope(item)"
                data-scope-toggle
                v-bind="attrsOf(item, 'toggle')"
                @click.stop="afterWaitingClicks(() => toggle(item))"
                @dblclick.stop
              >
                {{ inScope(item) ? '●' : '○' }}
              </button>
            </div>
            <div v-if="slots['item-subtitle']" class="scope-card__subtitle">
              <slot name="item-subtitle" :item="item" />
            </div>
          </div>
        </div>

        <div v-if="hasMetaRow" class="scope-card__meta">
          <!-- Leading meta is the part that gives way when the column narrows;
               actions and badges hold their size, because a clipped "Open ▾"
               is a broken control while a clipped count is just a count. -->
          <span class="scope-card__meta-lead">
            <slot name="item-meta" :item="item" :in-scope="inScope(item)" />
          </span>
          <slot name="item-actions" :item="item" />
          <span v-if="slots['item-badges']" class="scope-card__badges">
            <slot name="item-badges" :item="item" />
          </span>
        </div>
      </div>

      <slot v-if="!items.length" name="empty" />
    </div>

    <div v-if="slots.footer" class="scope-pane__footer">
      <slot name="footer" />
    </div>
  </div>
</template>

<style scoped>
/* Geometry ported from `m9-collapse.html` — `.vpane` / `.vlist` / `.vcard`.
   The numbers are the design; the colours are always tokens. */
.scope-pane {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: var(--ds-bg-rail);
}

/* `.filters` — the mock's chip strip, here an app slot. Its inset rides the
   density axis (`--ds-density-sp` = 15px at cozy, the mock's `--sp`). */
.scope-pane__toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 0 var(--ds-density-sp) 11px;
  border-bottom: 1px solid var(--ds-border);
  flex: 0 0 auto;
}

/* `.vlist{padding:13px 11px 10px;gap:11px}` */
.scope-pane__list {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 11px;
  padding: 13px 11px 10px;
}

.scope-pane__footer {
  flex: 0 0 auto;
  padding: 10px 13px;
  border-top: 1px solid var(--ds-border);
}

/* `.vcard{border-radius:11px;padding:12px 14px}` — 11px IS `--ds-radius-surface`
   at the default radius step, so the card rides the radius axis for free. */
.scope-card {
  background: var(--ds-bg-elevated);
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-surface);
  padding: 12px 14px;
  cursor: pointer;
  box-shadow: var(--ds-shadow-card);
  transition:
    box-shadow var(--ds-motion-fast),
    border-color var(--ds-motion-fast);
}
.scope-card:hover {
  border-color: var(--ds-border-strong);
}
/* `.vcard.sel` — accent border + a 3px accent wash ring. */
.scope-card--in-scope {
  border-color: var(--ds-accent);
  box-shadow:
    0 0 0 3px color-mix(in srgb, var(--ds-accent) 12%, transparent),
    var(--ds-shadow-card);
}
/* Focus is the HUE's state, not the accent's: the mock's focus stereotype is
   a hue-tinted band everywhere, so the ring takes the item's own colour. */
.scope-card--focused {
  border-color: var(--ds-vault-color);
  box-shadow:
    0 0 0 3px color-mix(in srgb, var(--ds-vault-color) var(--ds-vault-edge-strength), transparent),
    var(--ds-shadow-card);
}
/* `.vcard.off{opacity:.5}` — plus the flat offline stop from the hue style. */
.scope-card--unavailable {
  opacity: 0.5;
  cursor: default;
}

/* `.vcard .top{gap:9px}` */
.scope-card__top {
  display: flex;
  align-items: center;
  gap: 9px;
}
.scope-card__ident {
  flex: 1;
  min-width: 0;
}
.scope-card__name-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
/* `.vcard .nm{font-weight:700;font-size:14px;letter-spacing:-.1px}` */
.scope-card__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 700;
  letter-spacing: -0.1px;
  color: var(--ds-text-primary);
}
/* `.vcard .pth{font-size:10px;margin:3px 0 8px}` — mono, lowest text tier. */
.scope-card__subtitle {
  margin: 3px 0 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--ds-font-mono);
  font-size: 10px;
  color: var(--ds-text-dim);
}

/* `.vdot{width:7px;height:7px}` with its inset hairline mixed from the ink
   rather than hardcoded black, so it survives dark and Mono. */
.scope-dot {
  width: 7px;
  height: 7px;
  flex: 0 0 auto;
  border-radius: var(--ds-radius-pill);
  background: var(--ds-vault-color);
  box-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--ds-text-primary) 15%, transparent);
}

/* `.fxbtn` — 16px, hidden until the card is hovered, so the row stays quiet. */
.scope-card__focus {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex: 0 0 auto;
  border: 0;
  border-radius: var(--ds-radius-xs);
  background: transparent;
  color: var(--ds-text-dim);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  visibility: hidden;
}
.scope-card:hover .scope-card__focus,
.scope-card__focus:focus-visible {
  visibility: visible;
}
@media (pointer: coarse) {
  /* As high as the buttons' touch areas, so that they cover nothing below. */
  .scope-card__name-row {
    min-height: 44px;
  }
  .scope-card__focus,
  .scope-card__toggle {
    min-width: 32px;
  }
}
@media (hover: none) {
  .scope-card__focus {
    visibility: visible;
  }
}
.scope-card__focus:hover {
  background: var(--ds-bg-hover);
  color: var(--ds-text-primary);
}
/* A focused item keeps its affordance lit — it is the way back out. */
.scope-card--focused .scope-card__focus {
  visibility: visible;
  color: var(--ds-vault-color);
}

/* `.vcard .ck{font-size:14px;color:#c9c9d0}` → the dim text tier. */
.scope-card__toggle {
  flex: 0 0 auto;
  border: 0;
  padding: 0;
  background: transparent;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  color: var(--ds-text-dim);
}
.scope-card__toggle:disabled {
  cursor: default;
}
.scope-card--in-scope .scope-card__toggle {
  color: var(--ds-accent-text);
}

/* `.vcard .meta{gap:7px;font-size:10.5px}` — ONE line, like the mock's.
   `white-space` is inherited, which is the only lever a scoped stylesheet has
   over slot content (slotted nodes carry the PROVIDER's scope id, so a
   `.scope-card__meta > *` rule here would never match app markup). Without it
   a 258px column breaks "3 err" across two lines and the row reads as noise. */
.scope-card__meta {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  font-size: 10.5px;
  color: var(--ds-text-muted);
}
.scope-card__meta-lead {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* `.vcard .aspects{gap:4px;margin-left:auto}` */
.scope-card__badges {
  display: flex;
  flex: 0 0 auto;
  gap: 4px;
}

:focus-visible {
  outline: var(--ds-focus-ring-width) solid var(--ds-focus-ring-color);
  outline-offset: 1px;
}

@media (prefers-reduced-motion: reduce) {
  .scope-card {
    transition: none;
  }
}
</style>
