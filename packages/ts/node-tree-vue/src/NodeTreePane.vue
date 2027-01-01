<script setup lang="ts">
/**
 * The browse column: a pane that draws the tree.
 *
 * It renders the flat {@link TreeRow} list `useNodeTree` produces and supplies
 * LAYOUT, INDENTATION, DISCLOSURE and SELECTION. Everything a domain wants on a
 * row — a badge, a pin, an icon that means something — arrives through a slot
 * or a strategy prop, the same way. No domain noun
 * appears in this file and none ever should.
 *
 * Controlled by design: `rows` and `selected` come in as props, and every
 * gesture leaves as an event, so the host owns the state.
 *
 * # The body and the triangle are separate buttons
 *
 * The row's body activates (select / open), and
 * the disclosure triangle is a separate button beside it, so opening a
 * container is not the same gesture as selecting it. A leaf has no triangle,
 * and a container whose `hasChildren` is false has a placeholder rather than a
 * triangle that does nothing.
 *
 * # Truncation renders, it does not hide
 *
 * A `more` row is a real, focusable control that states what it knows: how many
 * are shown, and out of how many when the source said.
 *
 * # Long lists mount a window
 *
 * From `virtualizeAt` rows on, only the rows near the viewport mount
 * (`useRowWindow`). Each treeitem carries `aria-level`, `aria-setsize` and
 * `aria-posinset`, so assistive tech still knows where a row sits. Arrow keys
 * scroll the row they move to into the window before focusing it. When a
 * scroll unmounts the focused row, the list takes focus, so the arrows keep
 * working. `rowBox` tells a host where any row is, mounted or not.
 *
 * # The keyboard reports where it went
 *
 * When an arrow key, Home or End moves focus onto a node row, the pane emits
 * `cursor` with that row. A host whose selection follows the keyboard selects
 * on it; a click emits `activate` only. `focusNode` lets a host move focus to
 * a row by `(scopeId, address)` — `reveal` uses it.
 */
import { computed, nextTick, ref, useSlots, watch, type Component } from 'vue'
import { branchKey, type TreeRow } from './useNodeTree.ts'
import type { ScopeTarget } from './useScopedRead.ts'
import { useRowWindow } from './useRowWindow.ts'
import TreeGlyph from './TreeGlyph.vue'

const props = withDefaults(
  defineProps<{
    rows: readonly TreeRow<ScopeTarget>[]
    /**
     * The node currently selected, as `(scope item, address)` rather than as a
     * row key — so a host can point at a node it did not get from this list
     * (a deep link, a lint row, a restored tab) without reproducing the pane's
     * internal key format.
     */
    selected?: { scopeId: string; address: string } | null
    /** A root read is in flight and nothing has landed yet. */
    loading?: boolean
    /** STRATEGY — the row's native tooltip. Domain wording lives here. */
    rowTitle?: (row: TreeRow<ScopeTarget>) => string
    /** STRATEGY — the glyph for a row. Absent = the built-in container/leaf pair. */
    rowIcon?: (row: TreeRow<ScopeTarget>) => string | undefined
    /**
     * STRATEGY — extra attributes per rendered part. The seam a host uses to
     * hang its own e2e hooks on generated rows; the package's own
     * `data-node-*` hooks stay put.
     */
    rowAttrs?: (row: TreeRow<ScopeTarget>, part: 'root' | 'disclosure') => Record<string, unknown>
    /** STRATEGY — extra attributes on a section header row. */
    sectionAttrs?: (row: TreeRow<ScopeTarget>) => Record<string, unknown>
    /**
     * The host's icon component, rendered with a `name` prop for CUSTOM row
     * icons (`rowIcon`). Absent, custom names fall back to the built-in
     * folder/file glyphs — the tree's own chrome never needs it.
     */
    iconComponent?: Component
    /**
     * Opt in to the middle button: it emits `activate-aside` and the browser's
     * autoscroll is suppressed. Off, a middle-click does nothing.
     */
    asideClick?: boolean
    /** Accessible name for the tree. */
    label?: string
    /** Indent in px per level. */
    indent?: number
    /** Row count from which only the rows near the viewport mount. */
    virtualizeAt?: number
  }>(),
  {
    selected: null,
    loading: false,
    asideClick: false,
    // The strategy props and `iconComponent` get no entry: an explicit
    // `undefined` default changes nothing, and under exactOptionalPropertyTypes
    // it is a type error.
    label: 'Browse',
    indent: 13,
    virtualizeAt: 200,
  },
)

const emit = defineEmits<{
  /** The disclosure triangle. The host opens or closes the branch. */
  (e: 'toggle', row: TreeRow<ScopeTarget>): void
  /**
   * The row body. A leaf opens; a container is selected (and the host may also
   * open it). `event` is the click, so a host can read its modifiers.
   */
  (e: 'activate', row: TreeRow<ScopeTarget>, event: MouseEvent): void
  /** A middle-click on the row body; only with `asideClick`. The host opens beside. */
  (e: 'activate-aside', row: TreeRow<ScopeTarget>, event: MouseEvent): void
  /** A `more` row. The host appends the next page. */
  (e: 'load-more', row: TreeRow<ScopeTarget>): void
  /** Right-click — the host's hook for a per-row menu. */
  (e: 'row-context', row: TreeRow<ScopeTarget>, event: MouseEvent): void
  /** A key moved focus onto this node row. Not emitted for clicks or `focusNode`. */
  (e: 'cursor', row: TreeRow<ScopeTarget>): void
}>()

const slots = useSlots()

const attrsOf = (row: TreeRow<ScopeTarget>, part: 'root' | 'disclosure') =>
  props.rowAttrs?.(row, part) ?? {}

/** Both halves must match: the same address in a different scope item is a different node. */
function isSelected(row: TreeRow<ScopeTarget>): boolean {
  const target = props.selected
  return (
    target !== null &&
    target !== undefined &&
    row.node !== undefined &&
    row.scopeId === target.scopeId &&
    row.node.address === target.address
  )
}

function titleOf(row: TreeRow<ScopeTarget>): string {
  if (props.rowTitle) return props.rowTitle(row)
  if (row.role === 'more') return moreText(row)
  return row.label
}

function customIconOf(row: TreeRow<ScopeTarget>): string | undefined {
  return props.rowIcon?.(row)
}

function defaultGlyphOf(row: TreeRow<ScopeTarget>): 'folder' | 'file' {
  return row.node?.kind === 'container' ? 'folder' : 'file'
}

/**
 * What a truncated branch says out loud.
 *
 * Never "…and more": a caller that cannot say how many is a caller that has to
 * say it cannot. When the source gave a total, the row states both halves; when
 * it did not, it states the half it has. An inexact total is marked as such,
 * because `NodeCount.exact` exists so a UI can tell the difference.
 */
function moreText(row: TreeRow<ScopeTarget>): string {
  const shown = row.shown ?? 0
  if (!row.total) return `Showing ${shown} — load more`
  const about = row.total.exact ? '' : 'about '
  return `Showing ${shown} of ${about}${row.total.value} — load more`
}

const empty = computed(() => props.rows.length === 0)

/** A container's count, spelled the way the envelope says it: `~` = estimate. */
function countOf(row: TreeRow<ScopeTarget>): string | null {
  const count = row.node?.childCount
  if (!count) return null
  return count.exact ? String(count.value) : `~${count.value}`
}

// Roving tabindex: one row (node or more) holds tabindex 0, and arrows move
// focus between them.
// Enter/Space need no handling: the focus target IS the row's own button, so
// activation is the native click.

const listEl = ref<HTMLElement | null>(null)
const cursor = ref<string | null>(null)

/** Before measuring: a node row is 22 px, a header or `more` row about 30 with its margins. */
const coarse = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches
const ESTIMATE: Record<TreeRow<ScopeTarget>['role'], number> = {
  node: coarse ? 44 : 22,
  section: 30,
  more: coarse ? 50 : 31,
  error: 22,
  empty: 21,
}
/** `.node-tree__list`'s top padding. */
const LIST_PAD_TOP = 4

const view = useRowWindow({
  rows: () => props.rows,
  enabled: () => props.rows.length >= props.virtualizeAt,
  scroller: listEl,
  estimate: (row) => ESTIMATE[row.role],
  padStart: LIST_PAD_TOP,
})
const { rows: windowRows, start: windowStart, padTop, padBottom, measure } = view

/**
 * The list's ARIA: each node row's `aria-setsize` and `aria-posinset`, by key,
 * and the list's own `role` and `aria-label`. `role="tree"` requires a
 * `treeitem` descendant (axe `aria-required-children`), so a failed or empty
 * list shows its message without the role and label.
 */
const treeAria = computed(() => {
  const sets = new Map<string, string[]>()
  let hasTreeItems = false
  for (const row of props.rows) {
    if (row.role !== 'node') continue
    hasTreeItems = true
    const set = branchKey(row.scopeId, row.parent)
    const keys = sets.get(set)
    if (keys) keys.push(row.key)
    else sets.set(set, [row.key])
  }
  const items = new Map<string, { size: number; pos: number }>()
  for (const keys of sets.values())
    keys.forEach((key, i) => items.set(key, { size: keys.length, pos: i + 1 }))
  return {
    items,
    role: hasTreeItems ? 'tree' : undefined,
    label: hasTreeItems ? props.label : undefined,
  }
})

const focusable = computed(() =>
  props.rows.filter((row) => row.role === 'node' || row.role === 'more'),
)

/**
 * Which row holds tabindex 0. The held cursor only counts while its row is
 * still in the list: a collapse can delete the cursor row out from under us
 * (the host, or an unfocused click on a triangle, closing one of the cursor
 * row's ancestors), and a tree where every row is `tabindex=-1` cannot be
 * tabbed into at all.
 */
const cursorKey = computed(() => {
  const rows = focusable.value
  const held = cursor.value
  if (held !== null && rows.some((row) => row.key === held)) return held
  return rows[0]?.key
})

/**
 * The row that takes Tab: the cursor row, or the first mounted one while the
 * cursor row is scrolled out of the window, so the tree stays reachable.
 */
const tabStopKey = computed(() => {
  const key = cursorKey.value
  const mounted = windowRows.value
  if (mounted === props.rows || mounted.some((row) => row.key === key)) return key
  return mounted.find((row) => row.role === 'node' || row.role === 'more')?.key
})

/**
 * The key of the row `el` sits in, for any part of it: the body, the
 * triangle, or host content in `row-meta`.
 */
function rowKeyOf(el: Element): string | undefined {
  const row = el.closest?.('[data-node-row-key]')
  return row instanceof HTMLElement ? row.dataset['nodeRowKey'] : undefined
}

// Scrolling the focused row out of the window unmounts it, and focus would
// fall to <body>, where the arrows no longer reach `onKeydown`. The list
// takes focus instead; the arrows carry on from `cursor`.
watch(
  windowRows,
  (mounted) => {
    const list = listEl.value
    const focused = document.activeElement
    if (!list || !(focused instanceof HTMLElement) || !list.contains(focused)) return
    const key = rowKeyOf(focused)
    if (key === undefined || mounted.some((row) => row.key === key)) return
    void nextTick(() => {
      if (!list.contains(document.activeElement)) list.focus({ preventScroll: true })
    })
  },
  { flush: 'pre' },
)

function tabindexOf(row: TreeRow<ScopeTarget>): number {
  return row.key === tabStopKey.value ? 0 : -1
}

/**
 * Focus follows pointer/tab too, so arrows continue from wherever focus is —
 * including a triangle a click focused, which moves the cursor to its row.
 * Host content in `row-meta` taking focus leaves the cursor alone.
 */
function onFocusin(event: FocusEvent): void {
  const own = (event.target as Element).closest?.('[data-node-focus], [data-node-disclosure]')
  const key = own ? rowKeyOf(own) : undefined
  if (key) cursor.value = key
}

/** The mounted element that takes focus for row `key`, if it is mounted. */
function focusTargetOf(key: string): HTMLElement | undefined {
  // Scanned, not selected. A row key joins its halves with U+0000, and no
  // attribute selector can name that character — `CSS.escape` rewrites it to
  // U+FFFD, so a selector built from a key matches nothing.
  const nodes = listEl.value?.querySelectorAll<HTMLElement>('[data-node-focus]') ?? []
  for (const el of nodes) if (el.dataset['nodeFocus'] === key) return el
  return undefined
}

function focusRow(key: string): void {
  cursor.value = key
  // A row outside the window mounts once scrolled to.
  const index = props.rows.findIndex((row) => row.key === key)
  if (index >= 0) view.scrollTo(index)
  // rAF, not nextTick: the row may be created by a toggle this same gesture
  // asked for, and focus needs the element painted. A windowed row can take a
  // few more frames to mount after the scroll.
  let tries = 4
  const attempt = () => {
    const el = focusTargetOf(key)
    if (el) {
      el.focus()
      el.scrollIntoView({ block: 'nearest' })
    } else if (tries-- > 0) requestAnimationFrame(attempt)
  }
  requestAnimationFrame(attempt)
}

/**
 * Where the row for `(scopeId, address)` sits in the list's scrolled
 * content: its top and height in px. A mounted row is measured; a windowed
 * row that is not mounted comes from the window's measurements. Null when
 * the list has no such row.
 */
function rowBox(scopeId: string, address: string): { top: number; height: number } | null {
  const index = props.rows.findIndex(
    (row) => row.role === 'node' && row.scopeId === scopeId && row.node?.address === address,
  )
  if (index < 0) return null
  const list = listEl.value
  const el = list?.querySelector<HTMLElement>(`[data-index="${index}"]`)
  if (list && el) {
    const r = el.getBoundingClientRect()
    return {
      top: list.scrollTop + r.top - list.getBoundingClientRect().top,
      height: r.bottom - r.top,
    }
  }
  return view.boxOf(index)
}

/**
 * Scroll the row for `(scopeId, address)` into the window and focus it. False
 * when the list has no such row — a host revealing a node expands it first.
 */
function focusNode(scopeId: string, address: string): boolean {
  const row = props.rows.find(
    (r) => r.role === 'node' && r.scopeId === scopeId && r.node?.address === address,
  )
  if (!row) return false
  focusRow(row.key)
  return true
}

defineExpose({ rowBox, focusNode })

const FIELD = 'input, textarea, select, [contenteditable]'
/** The fields that have no use for the arrows, Home or End. */
const PLAIN =
  '[contenteditable="false"], [type="button"], [type="checkbox"], [type="file"], ' +
  '[type="image"], [type="reset"], [type="submit"]'

/** Whether `el` is in a field of a slot that uses the arrows itself, as a text input does. */
function inArrowField(el: Element): boolean {
  const field = el.closest?.(FIELD)
  // A field around the pane is not a slot's: the pane may sit in an editor.
  return !!field && !!listEl.value?.contains(field) && !field.matches(PLAIN)
}

function onKeydown(event: KeyboardEvent): void {
  // Not the tree's: a key that a slot's content handled or needs, and a
  // browser or system shortcut such as Alt+Left (Back).
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
  if (inArrowField(event.target as Element)) return
  const rows = focusable.value
  if (rows.length === 0) return
  // `cursorKey` is computed over this same list and falls back to its first
  // row, so with a non-empty list the index is always found.
  const index = rows.findIndex((row) => row.key === cursorKey.value)
  const row = rows[index]!
  /** Focus `to` and, when focus moved onto a node row, tell the host. */
  const moveTo = (to: TreeRow<ScopeTarget>) => {
    focusRow(to.key)
    if (to.key !== row.key && to.role === 'node') emit('cursor', to)
  }
  const focusAt = (at: number) => moveTo(rows[Math.min(rows.length - 1, Math.max(0, at))]!)

  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault()
      focusAt(index + 1)
      break
    case 'ArrowUp':
      event.preventDefault()
      focusAt(index - 1)
      break
    case 'Home':
      event.preventDefault()
      focusAt(0)
      break
    case 'End':
      event.preventDefault()
      focusAt(rows.length - 1)
      break
    case 'ArrowRight':
      if (row.role === 'node' && row.node?.kind === 'container') {
        event.preventDefault()
        if (!row.expanded && row.node.hasChildren) {
          emit('toggle', row)
        } else if (row.expanded) {
          // Only onto a child: an open branch with no child rows yet (still
          // loading, or empty) leaves the next row a sibling, and Right on a
          // node with no children does nothing.
          const next = rows[index + 1]
          if (next && next.scopeId === row.scopeId && next.parent === row.node.address)
            focusAt(index + 1)
        }
      }
      break
    case 'ArrowLeft':
      if (row.role !== 'node') break
      event.preventDefault()
      if (row.node?.kind === 'container' && row.expanded) {
        emit('toggle', row)
      } else if (row.parent !== null) {
        const parent = rows.find(
          (candidate) =>
            candidate.role === 'node' &&
            candidate.scopeId === row.scopeId &&
            candidate.node?.address === row.parent,
        )
        if (parent) moveTo(parent)
      }
      break
  }
}
</script>

<template>
  <div class="node-tree" data-node-tree>
    <div v-if="slots.toolbar" class="node-tree__toolbar">
      <slot name="toolbar" />
    </div>

    <div
      ref="listEl"
      class="node-tree__list"
      :role="treeAria.role"
      tabindex="-1"
      :aria-label="treeAria.label"
      @keydown="onKeydown"
      @focusin="onFocusin"
    >
      <div
        v-if="padTop"
        class="node-tree__spacer"
        :style="{ height: `${padTop}px` }"
        aria-hidden="true"
      />
      <template v-for="(row, i) in windowRows" :key="row.key">
        <!-- A per-scope-item header. The host fills it, because the only thing
             the pane knows about a scope item here is its id. -->
        <div
          v-if="row.role === 'section'"
          class="node-tree__section"
          v-bind="sectionAttrs?.(row) ?? {}"
          data-node-section
          :ref="measure"
          :data-index="windowStart + i"
          :data-node-scope="row.scopeId"
          role="presentation"
        >
          <slot name="section" :row="row">{{ row.label }}</slot>
        </div>

        <!-- `aria-disabled` while its page loads, not `disabled`: the browser
             takes focus away from a button that becomes disabled, and the
             arrows would stop working. -->
        <button
          v-else-if="row.role === 'more'"
          type="button"
          class="node-tree__more"
          data-node-more
          :ref="measure"
          :data-index="windowStart + i"
          :data-node-focus="row.key"
          :data-node-row-key="row.key"
          :tabindex="tabindexOf(row)"
          :data-node-scope="row.scopeId"
          :data-node-more-shown="row.shown"
          :data-node-more-total="row.total?.value"
          :data-node-more-exact="row.total ? String(row.total.exact) : undefined"
          :style="{ paddingLeft: `${8 + row.depth * indent}px` }"
          :aria-disabled="row.loading || undefined"
          :title="titleOf(row)"
          @click="row.loading || emit('load-more', row)"
        >
          <TreeGlyph :name="row.loading ? 'loader' : 'chevron-down'" class="node-tree__glyph" />
          <span class="node-tree__more-text">{{ moreText(row) }}</span>
        </button>

        <p
          v-else-if="row.role === 'error'"
          class="node-tree__error"
          data-node-error
          :ref="measure"
          :data-index="windowStart + i"
          :data-node-scope="row.scopeId"
          :style="{ paddingLeft: `${8 + row.depth * indent}px` }"
          :title="row.message"
        >
          <TreeGlyph name="alert" class="node-tree__glyph" />
          <span class="node-tree__error-text">{{ row.message }}</span>
        </p>

        <p
          v-else-if="row.role === 'empty'"
          class="node-tree__empty-row"
          data-node-empty-row
          :ref="measure"
          :data-index="windowStart + i"
          :data-node-scope="row.scopeId"
          :style="{ paddingLeft: `${8 + row.depth * indent}px` }"
        >
          <slot name="empty-row" :row="row">{{ row.label }}</slot>
        </p>

        <div
          v-else
          class="node-tree__row"
          :class="{
            'node-tree__row--on': isSelected(row),
            'node-tree__row--container': row.node?.kind === 'container',
          }"
          v-bind="attrsOf(row, 'root')"
          data-node-row
          :data-node-row-key="row.key"
          :ref="measure"
          :data-index="windowStart + i"
          :data-node-scope="row.scopeId"
          :data-node-kind="row.node?.kind"
          :data-node-expanded="row.node?.kind === 'container' ? String(!!row.expanded) : undefined"
          :data-node-has-children="row.node ? String(row.node.hasChildren) : undefined"
          :data-node-depth="row.depth"
          :data-node-address="row.node?.address"
          :data-node-selected="isSelected(row) ? '' : undefined"
          :style="{ paddingLeft: `${8 + row.depth * indent}px` }"
          role="treeitem"
          :aria-level="row.depth + 1"
          :aria-setsize="treeAria.items.get(row.key)?.size"
          :aria-posinset="treeAria.items.get(row.key)?.pos"
          :aria-expanded="row.node?.kind === 'container' ? !!row.expanded : undefined"
          :aria-selected="isSelected(row)"
          :title="titleOf(row)"
          @contextmenu="emit('row-context', row, $event)"
        >
          <!-- The disclosure control. A container that says it has no children
               gets the spacer instead: a triangle that opens onto nothing is
               worse than no triangle. Never a tab stop: the roving tabindex
               gives the tree one, and the keyboard opens with ArrowRight. -->
          <button
            v-if="row.node?.kind === 'container' && row.node.hasChildren"
            type="button"
            class="node-tree__twist"
            v-bind="attrsOf(row, 'disclosure')"
            data-node-disclosure
            tabindex="-1"
            :aria-label="`${row.expanded ? 'Collapse' : 'Expand'} ${row.label}`"
            @click.stop="emit('toggle', row)"
          >
            <TreeGlyph
              :name="row.expanded ? 'chevron-down' : 'chevron-right'"
              class="node-tree__twist-glyph"
            />
          </button>
          <span v-else class="node-tree__twist node-tree__twist--none" aria-hidden="true" />

          <button
            type="button"
            class="node-tree__body"
            :data-node-focus="row.key"
            :tabindex="tabindexOf(row)"
            @click="emit('activate', row, $event)"
            @mousedown="asideClick && $event.button === 1 && $event.preventDefault()"
            @auxclick="asideClick && $event.button === 1 && emit('activate-aside', row, $event)"
          >
            <slot name="row-lead" :row="row">
              <component
                :is="iconComponent"
                v-if="iconComponent && customIconOf(row)"
                :name="customIconOf(row)"
                class="node-tree__glyph"
              />
              <TreeGlyph v-else :name="defaultGlyphOf(row)" class="node-tree__glyph" />
            </slot>
            <!--
            The label, overridable whole: a row whose label is more than one
            string — a hook's event beside its name, with what it runs under
            it — replaces this rather than encoding the extra lines into
            `row.label`.
          -->
            <slot name="row-label" :row="row">
              <span class="node-tree__label">{{ row.label }}</span>
            </slot>
          </button>

          <span
            v-if="countOf(row) !== null"
            class="node-tree__count"
            data-node-count
            aria-hidden="true"
          >
            {{ countOf(row) }}
          </span>
          <span v-if="slots['row-meta']" class="node-tree__meta">
            <slot name="row-meta" :row="row" />
          </span>
        </div>
      </template>
      <div
        v-if="padBottom"
        class="node-tree__spacer"
        :style="{ height: `${padBottom}px` }"
        aria-hidden="true"
      />

      <slot v-if="empty" name="empty">
        <p class="node-tree__empty">{{ loading ? 'Loading…' : 'Nothing to browse.' }}</p>
      </slot>
    </div>

    <div v-if="slots.footer" class="node-tree__footer">
      <slot name="footer" />
    </div>
  </div>
</template>

<style scoped>
/* The colours are always tokens, each with a fallback. */
.node-tree {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--ds-bg-rail, transparent);
}

/* Set here, not left to a host reset: a row is `width: 100%` plus an inline
   indent, and overflows the pane under `content-box`. Vue leaves the `*`
   unscoped, so this also covers the consumer's slot content. */
.node-tree,
.node-tree * {
  box-sizing: border-box;
}

.node-tree__toolbar {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--ds-border, rgba(128, 128, 128, 0.35));
}

/* `.btree` — the scrolling body, narrower than the mock's 8px gutter. */
.node-tree__list {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 4px 4px 16px;
}

/* `.bsect` — the per-scope-item divider in a multi-root tree. */
.node-tree__section {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  padding: 5px 8px 4px;
  color: var(--ds-text-label, #8a919c);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  white-space: nowrap;
}
.node-tree__section:first-child {
  margin-top: 0;
}

/* `.brow` / `.frow` — one 22px line, the twist then the body. */
.node-tree__row {
  display: flex;
  align-items: center;
  gap: 2px;
  width: 100%;
  min-width: 0;
  border-radius: var(--ds-radius-xs, 4px);
  padding-right: 6px;
  color: var(--ds-text-secondary, inherit);
}
.node-tree__row:hover {
  background: var(--ds-bg-hover, rgba(128, 128, 128, 0.12));
  color: var(--ds-text-primary, inherit);
}
/* The selected row takes the accent. */
.node-tree__row--on {
  background: var(
    --ds-row-current-bg,
    color-mix(in srgb, var(--ds-accent, #3b82f6) 12%, transparent)
  );
  color: var(--ds-text-primary, inherit);
}
.node-tree__row--container {
  font-weight: 550;
}

.node-tree__twist {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 22px;
  flex: 0 0 auto;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--ds-text-dim, #9aa2ad);
  cursor: pointer;
}
.node-tree__twist:hover {
  color: var(--ds-text-primary, inherit);
}
.node-tree__twist--none {
  cursor: default;
}
.node-tree__twist-glyph {
  width: 11px;
  height: 11px;
}

.node-tree__body {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 6px;
  min-width: 0;
  border: 0;
  padding: 3px 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.node-tree__glyph {
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
  color: var(--ds-text-muted, #7b828c);
}

.node-tree__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}

.node-tree__meta {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
}

/* The container's child count — the envelope's number, drawn by default so
   every host says it the same way. */
.node-tree__count {
  flex: 0 0 auto;
  color: var(--ds-text-dim, #9aa2ad);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

/* THE TRUNCATION ROW. Deliberately not styled as a node: it is chrome about
   the list, and a row that looked like a node would be read as one. */
.node-tree__more {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  border: 1px dashed var(--ds-border, rgba(128, 128, 128, 0.35));
  border-radius: var(--ds-radius-xs, 4px);
  margin: 3px 0;
  padding-top: 4px;
  padding-bottom: 4px;
  padding-right: 6px;
  background: transparent;
  color: var(--ds-text-muted, #7b828c);
  cursor: pointer;
}
.node-tree__more:hover:not([aria-disabled='true']) {
  border-color: var(--ds-accent, #3b82f6);
  color: var(--ds-text-primary, inherit);
}
.node-tree__more[aria-disabled='true'] {
  cursor: default;
  opacity: 0.6;
}
.node-tree__more-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
}

/* A finger needs rows 44px high. Its long press asks for the row's menu, so the
   browser's own answers to it stay away. */
@media (pointer: coarse) {
  .node-tree__row {
    min-height: 44px;
    -webkit-touch-callout: none;
    -webkit-user-drag: none;
    -webkit-user-select: none;
    user-select: none;
  }
  .node-tree__twist {
    width: 28px;
    height: 44px;
  }
  .node-tree__body {
    min-height: 44px;
  }
  .node-tree__more {
    min-height: 44px;
  }
}

.node-tree__error {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 2px 0;
  padding-right: 6px;
  color: var(--ds-status-warning-ink, var(--ds-status-warning, var(--ds-text-muted, #7b828c)));
  font-size: 11px;
}
.node-tree__error-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-tree__empty-row {
  margin: 0;
  padding-top: 3px;
  padding-bottom: 3px;
  color: var(--ds-text-dim, #9aa2ad);
  font-size: 11px;
  font-style: italic;
}

.node-tree__empty {
  margin: 0;
  padding: 18px 10px;
  text-align: center;
  color: var(--ds-text-muted, #7b828c);
  font-size: 11.5px;
}

.node-tree__footer {
  flex: 0 0 auto;
  border-top: 1px solid var(--ds-border, rgba(128, 128, 128, 0.35));
  padding: 8px 10px;
}

:focus-visible {
  outline: var(--ds-focus-ring-width, 2px) solid var(--ds-focus-ring-color, #3b82f6);
  outline-offset: -1px;
}
</style>
