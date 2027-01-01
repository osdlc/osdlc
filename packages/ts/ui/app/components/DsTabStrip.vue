<script lang="ts">
// Shared item shape for `DsTabStrip`. Kept in this file so the one canonical
// tab shape lives beside its only renderer (same convention as `DsMenuItem`
// living in `DsMenu.vue`).
export interface DsTabStripTab {
  /** Stable identity. Emitted by `select`/`close`, matched against `active`. */
  key: string
  /** Visible label. Truncated — keep it short (a filename, not a path). */
  label: string
  /** Optional leading icon name (`i-lucide-*`). */
  icon?: string
  /** Renders the unsaved-changes dot in place of the close affordance. */
  dirty?: boolean
  /** Full-text tooltip when the label alone is ambiguous. */
  title?: string
  /**
   * A pinned tab cannot be closed (no close button, middle-click does
   * nothing) and cannot be dragged. Use it for the one tab a workspace always
   * keeps, such as an overview.
   */
  pinned?: boolean
}
</script>

<script setup lang="ts">
// @experimental
// `DsTabStrip` — a horizontal strip of closable document tabs for an
// editor-shaped workspace (open notes, open files, open queries). Owns
// only tab chrome: which tab looks active, how one is closed, how the row
// scrolls when tabs outgrow it. It never owns the tab list — the caller
// keeps `tabs`/`active` and reacts to `select`/`close`/`reorder`.
//
// Do NOT use for view switching inside one document (that is a segmented
// control / `UTabs` job — those tabs are not closable and not reorderable),
// and do NOT use for navigation between pages (that is `DsSidebar`).
//
// Keyboard: Left/Right/Home/End select (and move focus with the selection);
// Enter or Space selects a focused tab that is not active;
// Delete closes a closable, unpinned, clean tab; mod+shift+Left/Right reorder (never a
// pinned tab, and never to or past one). The reorder chord exists because
// drag-to-reorder alone fails WCAG 2.2 SC 2.5.7; consumers are expected to
// surface it somewhere visible too (a host may put Move left/right
// on the tab's context menu).
//
// The close button is a mouse-only affordance, hidden from the accessibility
// tree with aria-hidden; keyboard and AT users close with Delete. It shows on
// the active tab and on any tab that is hovered or holds focus, and on every tab of a touch screen.
//
// Overflowing tabs scroll sideways, with a fade on each edge that has tabs past it.
// The active tab scrolls into view when it changes.
//
// Consumes: focusRingCompact, `--ds-*` tokens.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { focusRingCompact } from '../utils/dsSemantics'

const props = withDefaults(
  defineProps<{
    tabs: DsTabStripTab[]
    /** Key of the active tab. `undefined` renders the strip with none active. */
    active?: string
    /** Show the per-tab close affordance. Middle-click closes regardless. */
    closable?: boolean
    /** Allow drag-to-reorder. Emits `reorder`; the caller applies the move. */
    reorderable?: boolean
    /**
     * Gives each tab the id `<idPrefix>-tab-<key>` and points the active tab's
     * `aria-controls` at `<idPrefix>-panel`. The caller puts `role="tabpanel"`
     * with that id and `aria-labelledby` the active tab on the content below.
     */
    idPrefix?: string
  }>(),
  { active: undefined, closable: true, reorderable: true, idPrefix: undefined },
)

const emit = defineEmits<{
  select: [key: string]
  close: [key: string]
  reorder: [from: number, to: number]
}>()

const dragFrom = ref<number | null>(null)
const dragOver = ref<number | null>(null)
const root = ref<HTMLElement | null>(null)
// The sideways-scrolling row of tabs, inside `root` so the `#trailing` slot
// sits beside it rather than scrolling and fading with it.
const scroller = ref<HTMLElement | null>(null)
// The `#trailing` region, so `onKeydown` can tell slotted content from a tab.
const trailing = ref<HTMLElement | null>(null)

const moreBefore = ref(false)
const moreAfter = ref(false)

function measureOverflow() {
  const el = scroller.value
  if (!el) return
  moreBefore.value = el.scrollLeft > 1
  moreAfter.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
}

function revealActive() {
  void nextTick(() => {
    const key = props.active
    const strip = scroller.value
    if (key !== undefined && strip) {
      const tab = strip.querySelector<HTMLElement>(`[data-tab-key="${CSS.escape(key)}"]`)
      if (tab) {
        // Set the strip's own scrollLeft: scrollIntoView would also scroll the
        // page when the strip is below the fold.
        const chip = tab.parentElement ?? tab
        // The strip is positioned, so the chip's offsetLeft is within it.
        const left = chip.offsetLeft
        const right = left + chip.offsetWidth
        if (left < strip.scrollLeft) strip.scrollLeft = left
        else if (right > strip.scrollLeft + strip.clientWidth)
          strip.scrollLeft = right - strip.clientWidth
      }
    }
    measureOverflow()
  })
}

let resizeObserver: ResizeObserver | undefined
onMounted(() => {
  revealActive()
  if (typeof ResizeObserver !== 'undefined' && root.value) {
    resizeObserver = new ResizeObserver(measureOverflow)
    resizeObserver.observe(scroller.value ?? root.value)
  }
})
onBeforeUnmount(() => resizeObserver?.disconnect())
watch(() => [props.active, props.tabs.length], revealActive)

// Masks the scrolling row rather than adding overlay elements, so there is
// nothing extra to focus, hit-test or announce.
const fadeStyle = computed(() => {
  if (!moreBefore.value && !moreAfter.value) return undefined
  const edge = '1.5rem'
  const gradient = `linear-gradient(to right, ${moreBefore.value ? 'transparent' : '#000'}, #000 ${edge}, #000 calc(100% - ${edge}), ${moreAfter.value ? 'transparent' : '#000'})`
  return { maskImage: gradient, WebkitMaskImage: gradient }
})

const activeIndex = computed(() => props.tabs.findIndex((t) => t.key === props.active))
/** The tab holding `tabindex="0"`: the active one, or the first when `active` names no tab. */
const tabStop = computed(() => Math.max(0, activeIndex.value))

/**
 * Move DOM focus onto a tab, after the render that made it the active one.
 *
 * The roving `tabindex` below is only half of the roving-tabindex pattern:
 * flipping `:tabindex` to the new tab leaves focus physically on the old one,
 * because setting `tabindex="-1"` on the focused element does not blur it.
 * The visible ring and the app's selection would then disagree, and a screen
 * reader would hear nothing, because the `aria-selected` flip happens on an
 * element that does not have focus.
 *
 * Looks the tab up by `data-tab-key` rather than a v-for'd ref array, which
 * would be one more thing to keep in step with the list.
 */
function focusTab(key: string) {
  void nextTick(() => {
    root.value?.querySelector<HTMLElement>(`[data-tab-key="${CSS.escape(key)}"]`)?.focus()
  })
}

/** The tab last closed from the keyboard, until the caller removes it. */
let closing: string | null = null
// Give focus back to the strip once the caller has removed the tab that held
// it, which can be some time later (a save first). Nothing moves while the
// caller keeps the tab, or when focus is somewhere else, such as a dialog the
// caller asked with.
watch(
  () => props.tabs.map((t) => t.key),
  (keys) => {
    if (closing === null || keys.includes(closing)) return
    closing = null
    if (document.activeElement && document.activeElement !== document.body) return
    const next = props.tabs[tabStop.value]
    if (next) focusTab(next.key)
  },
  { flush: 'post' },
)

// Middle-click closes, matching every tabbed editor. `click` does not fire
// for the middle button; `auxclick` fires for every non-primary button,
// right-click included, so the handler checks for button 1.
function onAux(event: MouseEvent, tab: DsTabStripTab) {
  if (event.button !== 1 || tab.pinned) return
  event.preventDefault()
  emit('close', tab.key)
}

// Left/right wrap around; Home/End jump to the ends. Arrow keys move the
// selection itself (not a separate focus cursor) because a tab strip has no
// "activate" step — looking at a tab IS opening it. Focus follows, which is
// what makes it the roving-tabindex pattern rather than half of one.
//
// mod+shift+left/right MOVES the active tab instead, and is the whole
// non-pointer path to reordering, for a keyboard user, a switch user, or
// anyone who cannot press-drag-release (WCAG 2.2 SC 2.5.7, and SC 2.1.1).
// Deliberately does NOT wrap —
// a tab shoved off the left end reappearing on the right is a move nobody
// asked for, where selection wrapping is a navigation people expect.
//
// The handler is bound on the strip's ROOT, which wraps the `#trailing` slot as
// well as the tabs, so it first drops anything that came from that slot.
// Without this, an Arrow/Home/End pressed on slotted trailing content (a host
// may put a back button there) bubbles up, changes the selection
// and has its default suppressed — from a control that is not a tab. Scoped to
// the trailing region rather than "did not come from a tab", so a keystroke
// that reaches the strip any other way — the root itself, focused by a
// consumer — still navigates.
function onKeydown(event: KeyboardEvent) {
  const from = event.target as Node | null
  if (from !== null && trailing.value?.contains(from)) return

  const count = props.tabs.length
  if (count === 0) return
  const current = tabStop.value

  if ((event.metaKey || event.ctrlKey) && event.shiftKey) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (step === 0 || !props.reorderable) return
    const to = current + step
    if (to < 0 || to >= count) return
    // A pinned tab neither moves nor gets something moved onto or before it.
    if (props.tabs[current]!.pinned || props.tabs[to]!.pinned) return
    // The strip owns this chord while it has focus: stopping it keeps an app's
    // window-level move-tab command from moving the tab a second time.
    event.preventDefault()
    event.stopPropagation()
    emit('reorder', current, to)
    // The consumer reorders `tabs`, and the v-for is keyed by `tab.key`, so
    // Vue moves the element rather than rebuilding it — focus rides along. The
    // call is here for the consumer that rebuilds instead.
    focusTab(props.tabs[current]!.key)
    return
  }

  if (event.key === 'Delete') {
    const tab = props.tabs[current]!
    if (canClose(tab)) {
      event.preventDefault()
      closing = tab.key
      emit('close', tab.key)
    }
    return
  }

  // With Alt, Ctrl or Meta the rest are the browser's keys: Alt+Left goes back.
  if (event.altKey || event.ctrlKey || event.metaKey) return

  if (event.key === 'Enter' || event.key === ' ') {
    const focused = (event.target as Element | null)?.closest?.<HTMLElement>('[role="tab"]')
    const key = focused?.dataset.tabKey
    if (key === undefined || key === props.active) return
    event.preventDefault()
    emit('select', key)
    return
  }

  const targets: Record<string, number> = {
    ArrowRight: (current + 1) % count,
    ArrowLeft: (current - 1 + count) % count,
    Home: 0,
    End: count - 1,
  }
  const tab = props.tabs[targets[event.key] ?? -1]
  if (!tab) return
  event.preventDefault()
  emit('select', tab.key)
  focusTab(tab.key)
}

function onDragStart(index: number, event: DragEvent) {
  if (!props.reorderable || props.tabs[index]?.pinned) return
  dragFrom.value = index
  event.dataTransfer?.setData('text/plain', String(index))
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
}

/** A move onto or past a pinned tab would shift it, so none between the two ends may be pinned. */
function crossesPinned(from: number, to: number) {
  return props.tabs.slice(Math.min(from, to), Math.max(from, to) + 1).some((t) => t.pinned)
}

function onDragOver(index: number, event: DragEvent) {
  if (!props.reorderable || dragFrom.value === null) return
  if (crossesPinned(dragFrom.value, index)) {
    dragOver.value = null
    return
  }
  event.preventDefault()
  dragOver.value = index
}

function onDrop(index: number, event: DragEvent) {
  const from = dragFrom.value
  onDragEnd()
  if (from === null) return
  // Firefox opens dropped text as an address unless the drop is prevented.
  event.preventDefault()
  if (from === index || crossesPinned(from, index)) return
  emit('reorder', from, index)
}

function onDragEnd() {
  dragFrom.value = null
  dragOver.value = null
}

function chipClass(tab: DsTabStripTab, index: number) {
  const isActive = tab.key === props.active
  return [
    'group relative flex shrink-0 items-center gap-1.5 border-r border-(--ds-border-subtle)',
    'text-xs whitespace-nowrap transition-colors',
    'h-(--ds-control-h-md) cursor-pointer touch-menu select-none',
    isActive
      ? 'bg-(--ds-bg-surface) text-(--ds-text-primary)'
      : 'bg-(--ds-bg-base) text-(--ds-text-secondary) hover:bg-(--ds-bg-hover)',
    dragOver.value === index && dragFrom.value !== index
      ? 'outline outline-1 -outline-offset-1 outline-(--ds-accent)'
      : '',
  ]
}

// A tab the strip can close, by the mouse button or by Delete. Dirty tabs
// show their dot instead, so Delete refuses them too.
function canClose(tab: DsTabStripTab) {
  return !tab.dirty && props.closable && !tab.pinned
}

// The tab fills the chip; it keeps its right padding only when no close
// button follows it.
function tabClass(tab: DsTabStripTab) {
  // The ring is inset: the scrolling row clips anything painted outside it.
  return [
    'flex h-full items-center gap-1.5 pl-3',
    canClose(tab) ? '' : 'pr-3',
    focusRingCompact,
    'focus-visible:ring-inset',
  ]
}
</script>

<template>
  <!-- The tablist is the scroller, which holds only the tabs: the `#trailing` slot is
       its sibling, since a tablist may own only tabs. -->
  <div
    ref="root"
    class="flex w-full min-w-0 border-b border-(--ds-border) bg-(--ds-bg-base)"
    :data-overflow-before="moreBefore ? 'true' : undefined"
    :data-overflow-after="moreAfter ? 'true' : undefined"
    @keydown="onKeydown"
  >
    <div
      ref="scroller"
      class="relative flex min-w-0 flex-1 overflow-x-auto"
      role="tablist"
      aria-orientation="horizontal"
      :aria-keyshortcuts="
        reorderable ? 'Control+Shift+ArrowLeft Control+Shift+ArrowRight' : undefined
      "
      :style="fadeStyle"
      @scroll.passive="measureOverflow"
    >
      <!-- Each chip is a presentational wrapper holding the tab and, as its
         SIBLING, the close button: a control nested inside `role="tab"` is an
         axe `nested-interactive` violation. The wrapper owns the chip chrome,
         drag and middle-click. -->
      <div
        v-for="(tab, index) in tabs"
        :key="tab.key"
        :draggable="reorderable && !tab.pinned"
        :data-pinned="tab.pinned ? 'true' : undefined"
        :class="chipClass(tab, index)"
        @auxclick="onAux($event, tab)"
        @dragstart="onDragStart(index, $event)"
        @dragover="onDragOver(index, $event)"
        @drop="onDrop(index, $event)"
        @dragend="onDragEnd"
      >
        <!-- Active tab wears an accent rule along its top edge; the strip
           itself stays flat so the row never grows on selection. -->
        <span
          v-if="tab.key === active"
          class="absolute inset-x-0 top-0 h-px bg-(--ds-accent)"
          aria-hidden="true"
        />
        <div
          role="tab"
          :aria-selected="tab.key === active"
          :tabindex="index === tabStop ? 0 : -1"
          :title="tab.title ?? tab.label"
          :id="idPrefix ? `${idPrefix}-tab-${tab.key}` : undefined"
          :aria-controls="idPrefix && tab.key === active ? `${idPrefix}-panel` : undefined"
          :data-tab-key="tab.key"
          :aria-keyshortcuts="canClose(tab) ? 'Delete' : undefined"
          :class="tabClass(tab)"
          @click="$emit('select', tab.key)"
        >
          <UIcon v-if="tab.icon" :name="tab.icon" class="size-3.5 shrink-0" />
          <span class="max-w-40 truncate">{{ tab.label }}</span>

          <span
            v-if="tab.dirty"
            class="size-1.5 shrink-0 rounded-full bg-(--ds-text-secondary)"
            role="img"
            aria-label="Unsaved changes"
          />
        </div>
        <button
          v-if="canClose(tab)"
          type="button"
          tabindex="-1"
          aria-hidden="true"
          class="flex h-4 w-6 shrink-0 items-center justify-center rounded-(--ds-radius-xs) pr-2 text-(--ds-text-muted) opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 pointer-coarse:h-full pointer-coarse:w-9 pointer-coarse:opacity-100 hover:bg-(--ds-bg-hover)"
          :class="[
            tab.key === active ? 'opacity-100' : '',
            focusRingCompact,
            'focus-visible:ring-inset',
          ]"
          @click.stop="$emit('close', tab.key)"
        >
          <UIcon name="i-lucide-x" class="size-3" />
        </button>
      </div>
    </div>

    <div v-if="$slots.trailing" ref="trailing" class="flex shrink-0 items-center px-1">
      <slot name="trailing" />
    </div>
  </div>
</template>
