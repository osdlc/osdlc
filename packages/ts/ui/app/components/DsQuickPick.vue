<script setup lang="ts">
// @experimental
// `DsQuickPick` — the type-to-filter picker every quick-entry screen opens
// with: a text field, rows ranked recent → frequent → alphabetical, `Enter`
// on the top row, `Esc` to clear. Used for exercises, foods, activity kinds,
// measure kinds, locations, routes and people.
//
// Two tail rows are optional and off by default. `createLabel` offers the
// typed text as a new row; `onlineLabel` offers a lookup somewhere else. Both
// only emit — this component never creates or fetches anything.
//
// Do NOT use for a small closed set (`DsChipChoice` is one tab stop and needs
// no typing) or for a settings-row dropdown (`DsSelect`). This is the picker
// for a list too long to scan, where the answer is usually one of the last
// few rows used.
//
// Rows come from ONE of two props, never both. `items` is a catalog the page
// already holds: this component filters and ranks it as you type, with no
// round trip. `source` is a server-backed search: it is asked on every query
// change and its rows are ranked but NOT filtered again, because the server
// already decided what matches.
//
// Consumes: rankQuickPick, isImeKeydown, isUnmodifiedKey, DsMenuRow,
// surfaceClasses('overlay'), focusRing, `--ds-*` tokens.
import { computed, onMounted, ref, useAttrs, useId, watch, type StyleValue } from 'vue'

import DsMenuRow from './DsMenuRow.vue'
import { focusRing, surfaceClasses } from '../utils/dsSemantics'
import { isImeKeydown, isUnmodifiedKey } from '../utils/keys'
import { rankQuickPick, type QuickPickItem } from '../utils/rankQuickPick'

const props = withDefaults(
  defineProps<{
    /** Rows the page already holds. Filtered and ranked locally. */
    items?: QuickPickItem[]
    /** Server-backed search. Asked per query; its rows are ranked, not refiltered. */
    source?: (query: string) => Promise<QuickPickItem[]>
    placeholder?: string
    /** Accessible name for the field. */
    label?: string
    /** Set to offer a tail row creating the typed text, e.g. `Create`. */
    createLabel?: string
    /** Set to offer a tail row searching elsewhere, e.g. `Search online`. */
    onlineLabel?: string
    /** Shown in place of the list when nothing matches. */
    emptyLabel?: string
    /**
     * An attribute stamped on every row, carrying that row's id — the handle
     * a page needs to address one row.
     * Fallthrough attributes land on the input, so without this a page can
     * reach the field but not the list.
     */
    optionAttr?: string
    disabled?: boolean
    autofocus?: boolean
  }>(),
  {
    items: () => [],
    source: undefined,
    placeholder: 'Search…',
    label: 'Search',
    createLabel: undefined,
    onlineLabel: undefined,
    emptyLabel: 'No matches',
    optionAttr: undefined,
    disabled: false,
    autofocus: false,
  },
)

const emit = defineEmits<{
  /** The typed text, when the create tail row is chosen. */
  create: [query: string]
  /** The typed text, when the online tail row is chosen. */
  online: [query: string]
}>()

const model = defineModel<QuickPickItem | null>({ default: null })
const query = defineModel<string>('query', { default: '' })

// `class` and `style` describe the box, so they stay on the wrapper;
// everything else a caller passes — `data-*`, `name`, `id`, a listener —
// describes the control, so it lands on the `input`. Without the split a
// test hook or a form name would sit on a div that cannot be typed into.
// The combobox's own `type`, `role` and `aria-*` are bound after these and
// win: the accessible name comes from the `label` prop, not from an
// attribute.
defineOptions({ inheritAttrs: false })
const attrs = useAttrs()
const wrapperClass = computed(() => attrs.class as string | undefined)
const wrapperStyle = computed(() => attrs.style as StyleValue | undefined)
const controlAttrs = computed(() => {
  const { class: _class, style: _style, ...rest } = attrs
  return rest
})

const inputEl = ref<HTMLInputElement | null>(null)
const activeIndex = ref(0)
const sourceRows = ref<QuickPickItem[]>([])
/** The query `sourceRows` answers. Until it matches `query`, the rows are stale. */
const sourceQuery = ref<string | null>(null)
const pending = ref(false)

/**
 * Newest-request wins. A slow response for `chi` must not overwrite the rows
 * for `chick` typed after it, so every call carries a token and a stale one
 * drops its result.
 */
let requestToken = 0

async function refresh(text: string): Promise<void> {
  if (!props.source) return
  const mine = ++requestToken
  pending.value = true
  try {
    const rows = await props.source(text)
    if (mine === requestToken) {
      sourceRows.value = rows
      sourceQuery.value = text
    }
  } catch {
    // A failing source leaves the last rows in place, still marked stale, so
    // Enter cannot pick from them; the tail rows still work. Reporting the
    // failure is the page's job — this component has no error surface and
    // inventing one would put a second, quieter error channel beside the
    // page's own.
  } finally {
    if (mine === requestToken) pending.value = false
  }
}

const ranked = computed<QuickPickItem[]>(() =>
  props.source ? rankQuickPick(sourceRows.value) : rankQuickPick(props.items, query.value),
)

interface TailRow {
  kind: 'create' | 'online'
  label: string
}

const tail = computed<TailRow[]>(() => {
  const typed = query.value.trim()
  if (!typed) return []
  const rows: TailRow[] = []
  if (props.createLabel) rows.push({ kind: 'create', label: `${props.createLabel} “${typed}”` })
  if (props.onlineLabel) rows.push({ kind: 'online', label: props.onlineLabel })
  return rows
})

/** Everything `Enter` and the arrows can land on, ranked rows first. */
const entryCount = computed(() => ranked.value.length + tail.value.length)

// When the rows change, the highlight stays on the row it was on: a tail row by
// its kind, a ranked row by its id. The top row is the exception: it is
// highlighted for being on top, so the highlight stays there whatever row that
// now is. A row that is gone resets the highlight to the top.
watch([ranked, tail], ([rows, tailRows], [oldRows, oldTailRows]) => {
  const index = activeIndex.value
  if (index === 0 && oldRows.length > 0) return
  const activeTail = oldTailRows[index - oldRows.length]
  const at = activeTail
    ? tailRows.findIndex((row) => row.kind === activeTail.kind)
    : rows.findIndex((row) => row.id === oldRows[index]?.id)
  activeIndex.value = at < 0 ? 0 : activeTail ? rows.length + at : at
})

watch(query, (text) => {
  activeIndex.value = 0
  void refresh(text)
})

onMounted(() => {
  void refresh(query.value)
})

function pick(item: QuickPickItem): void {
  if (props.disabled || item.disabled) return
  model.value = item
  query.value = ''
}

function chooseTail(row: TailRow): void {
  const typed = query.value.trim()
  // Spelled out rather than `emit(row.kind, …)`: the two events are separate
  // overloads, and a union of their names matches neither.
  if (row.kind === 'create') emit('create', typed)
  else emit('online', typed)
}

/** Activate whatever the arrows (or nothing at all) left active. A source row
 * is not taken while the rows still answer an earlier query: it is not a match
 * for what was typed. The tail rows use only the typed text, so they work. */
function activate(): void {
  const index = activeIndex.value
  const item = ranked.value[index]
  if (item) {
    if (props.source && sourceQuery.value !== query.value) return
    pick(item)
    return
  }
  const row = tail.value[index - ranked.value.length]
  if (row) chooseTail(row)
}

function move(step: number): void {
  const count = entryCount.value
  if (count === 0) return
  activeIndex.value = (activeIndex.value + step + count) % count
  // Focus stays in the input, and `aria-activedescendant` does not scroll.
  document.getElementById(optionId(activeIndex.value))?.scrollIntoView?.({ block: 'nearest' })
}

/** Esc clears the query; with nothing typed it clears the picked row instead.
 * Returns whether there was anything to clear. */
function clear(): boolean {
  if (query.value) {
    query.value = ''
    activeIndex.value = 0
    return true
  }
  if (model.value == null) return false
  model.value = null
  return true
}

// Arrows move the list, but only unmodified: ⌘↑/⌥↓/⇧↑ are text navigation
// inside the field, and taking them makes this input behave unlike every
// other one on the machine. Enter and Escape stay modifier-blind.
function onKeydown(event: KeyboardEvent): void {
  if (isImeKeydown(event)) {
    // Escape discards the composition; a dialog around the picker would close on it.
    if (event.key === 'Escape') event.stopPropagation()
    return
  }
  if (event.key === 'ArrowDown' && isUnmodifiedKey(event)) {
    event.preventDefault()
    move(1)
  } else if (event.key === 'ArrowUp' && isUnmodifiedKey(event)) {
    event.preventDefault()
    move(-1)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    activate()
  } else if (event.key === 'Escape') {
    // Marked only when it cleared something: a host reads a prevented Esc as
    // "the picker used it", so an Esc with nothing to clear has to reach the
    // host's own Esc-to-cancel (or a dialog's dismiss) untouched.
    if (clear()) event.preventDefault()
  }
}

/** The caller's per-row handle, when it asked for one. */
function optionAttrs(item: QuickPickItem): Record<string, string> {
  return props.optionAttr ? { [props.optionAttr]: item.id } : {}
}

const listId = `ds-quick-pick-${useId()}`
const optionId = (index: number): string => `${listId}-${index}`

// A page owns the focus rules — `/` on a list page, `⌘K` on the shell — so it
// needs a handle on the field rather than a guess at its selector.
defineExpose({ focus: () => inputEl.value?.focus() })
</script>

<template>
  <div class="relative flex flex-col gap-1" :class="wrapperClass" :style="wrapperStyle">
    <div
      class="flex h-(--ds-control-h-sm) items-center gap-1.5 rounded-(--ds-radius-sm) border border-(--ds-border) bg-(--ds-bg-surface) px-2 focus-within:border-(--ds-accent)"
      :class="disabled ? 'opacity-50' : ''"
    >
      <UIcon name="i-lucide-search" class="size-3.5 shrink-0 text-(--ds-text-muted)" />
      <input
        ref="inputEl"
        v-model="query"
        v-bind="controlAttrs"
        type="text"
        role="combobox"
        aria-autocomplete="list"
        :aria-label="label"
        :aria-expanded="entryCount > 0"
        :aria-controls="listId"
        :aria-activedescendant="entryCount > 0 ? optionId(activeIndex) : undefined"
        class="min-w-0 flex-1 border-0 bg-transparent p-0 text-xs text-(--ds-text-primary) outline-none placeholder:text-(--ds-text-muted)"
        :class="focusRing"
        :placeholder="placeholder"
        :disabled="disabled"
        :autofocus="autofocus"
        @keydown="onKeydown"
      />
      <span v-if="model" class="max-w-[45%] truncate text-xs text-(--ds-text-secondary)">
        {{ model.label }}
      </span>
    </div>

    <!-- A listbox only while it has options: an empty one is not a valid listbox, and
         the empty or searching line is then plain text in its place. -->
    <div
      :id="listId"
      :role="entryCount > 0 ? 'listbox' : undefined"
      :aria-label="entryCount > 0 ? label : undefined"
      class="max-h-64 overflow-y-auto overscroll-contain p-1"
      :class="surfaceClasses('overlay')"
    >
      <p
        v-if="entryCount === 0"
        class="m-0 px-3 py-4 text-center text-xs text-(--ds-text-muted)"
        aria-live="polite"
      >
        {{ pending ? 'Searching…' : emptyLabel }}
      </p>
      <template v-else>
        <DsMenuRow
          v-for="(item, index) in ranked"
          :id="optionId(index)"
          :key="item.id"
          v-bind="optionAttrs(item)"
          role="option"
          tabindex="-1"
          :aria-selected="index === activeIndex"
          :selected="index === activeIndex"
          :disabled="disabled || item.disabled"
          @click="pick(item)"
          @mouseenter="activeIndex = index"
        >
          {{ item.label }}
          <template v-if="item.secondary" #trailing>
            <span class="text-[11px] text-(--ds-text-muted)">{{ item.secondary }}</span>
          </template>
        </DsMenuRow>
        <DsMenuRow
          v-for="(row, offset) in tail"
          :id="optionId(ranked.length + offset)"
          :key="row.kind"
          role="option"
          tabindex="-1"
          :aria-selected="ranked.length + offset === activeIndex"
          :selected="ranked.length + offset === activeIndex"
          :disabled="disabled"
          @click="chooseTail(row)"
          @mouseenter="activeIndex = ranked.length + offset"
        >
          <template #leading>
            <UIcon
              :name="row.kind === 'create' ? 'i-lucide-plus' : 'i-lucide-globe'"
              class="size-3.5 text-(--ds-text-muted)"
            />
          </template>
          {{ row.label }}
        </DsMenuRow>
      </template>
    </div>
  </div>
</template>
