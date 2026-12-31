<script setup lang="ts">
/**
 * PaneGroup — the container. Lays out N configured panes in a flex row (or, with
 * `axis="column"`, a flex column) with drag dividers between resizable
 * boundaries, and measures its own extent along that axis with a ResizeObserver
 * so sizes stay clamped (works nested — no dependency on
 * window.innerWidth). Groups nest: a column group is a valid region of a row
 * group and vice versa.
 *
 * Content is supplied per region through a named slot matching each pane id,
 * e.g. `<template #rail>…</template>`. A pane may additionally supply
 * `#<id>-collapsed` — arbitrary content that replaces the collapsed indicator,
 * which is how a functional mini-rail is built without this package learning
 * anything about the app's domain.
 *
 * The controller is exposed via defineExpose so an app-level keyboard/focus
 * registry can drive toggle/resize/focus without this component owning any
 * keyboard listener.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Pane from './Pane.vue'
import PaneDivider from './PaneDivider.vue'
import PaneIndicatorMenu from './PaneIndicatorMenu.vue'
import { providePaneGroup, type PaneAxis, type PaneConfig } from './usePaneGroup.ts'
import type {
  PaneIndicatorDefinition,
  PaneIndicatorId,
  PaneIndicatorMenuRequest,
  PaneIndicatorPreference,
} from './paneIndicators.ts'

const props = withDefaults(
  defineProps<{
    panes: PaneConfig[]
    /**
     * Which way the panes lay out. `'row'` (default) is side by side with
     * vertical dividers; `'column'` stacks them with horizontal dividers. Read
     * once when the group is created, like `panes`.
     */
    axis?: PaneAxis
    /** Animate collapse/expand (open/close only — drags & clamps stay instant). */
    animate?: boolean
    /**
     * Open/close animation window in ms. Keep in step with the duration side of
     * `--pane-motion-panel` if a host re-points that token.
     */
    animateDuration?: number
    /** Indicator styles to register on top of the built-ins. */
    indicators?: PaneIndicatorDefinition[]
    /** Register only `indicators`, dropping the built-in styles entirely. */
    replaceBuiltInIndicators?: boolean
    /** App-configuration layer: the group-wide default indicator style. */
    indicatorDefault?: PaneIndicatorId | null
    /**
     * The `{ default, overrides }` user state to read and write. See
     * {@link PaneGroupController.indicatorPreference} for the wrapping rules.
     */
    indicatorPreference?: PaneIndicatorPreference
    /**
     * `'builtin'` renders the package's minimal right-click override menu;
     * `'none'` renders nothing and leaves it to the `indicator-menu` event.
     */
    indicatorMenu?: 'builtin' | 'none'
    /**
     * Drawer mode, for a narrow container: collapsible panes are drawn folded
     * and open over the page. See {@link PaneGroupController.drawers}. Live.
     */
    drawers?: boolean
  }>(),
  {
    axis: 'row',
    animate: true,
    animateDuration: 320,
    replaceBuiltInIndicators: false,
    indicatorDefault: null,
    indicatorMenu: 'builtin',
    drawers: false,
  },
)

const emit = defineEmits<{
  (e: 'focus', id: string): void
  (e: 'toggle', id: string): void
  (e: 'indicator-menu', request: PaneIndicatorMenuRequest): void
  (e: 'indicator-change', change: { paneId: string; style: PaneIndicatorId | null }): void
  /**
   * A pane's peek overlay opened or closed. Reports the resolved slot, which is
   * exclusive: taking it fires a close for whoever held it, and a host's own
   * `controller.setPeeking()` is reported back the same way.
   */
  (e: 'peek', id: string, open: boolean): void
}>()

// The two optional, non-nullable options are spread in only when set. Both
// are read as `options.x ?? fallback`, so an absent key and an undefined one
// resolve identically — but under exactOptionalPropertyTypes only absence
// typechecks.
const ctl = providePaneGroup(props.panes, {
  axis: props.axis,
  ...(props.indicators !== undefined ? { indicators: props.indicators } : {}),
  replaceBuiltInIndicators: props.replaceBuiltInIndicators,
  indicatorDefault: props.indicatorDefault,
  ...(props.indicatorPreference !== undefined
    ? { indicatorPreference: props.indicatorPreference }
    : {}),
})
ctl.drawers.value = props.drawers
watch(
  () => props.drawers,
  (on) => (ctl.drawers.value = on),
)

const rootRef = ref<HTMLElement | null>(null)
let ro: ResizeObserver | null = null

/** The container's extent along the group's axis. */
function extentOf(el: HTMLElement): number {
  return ctl.axis === 'column' ? el.clientHeight : el.clientWidth
}

onMounted(() => {
  if (!rootRef.value) return
  ctl.containerWidth.value = extentOf(rootRef.value)
  ctl.enforceConstraints()
  ro = new ResizeObserver((entries) => {
    for (const entry of entries) {
      ctl.containerWidth.value =
        ctl.axis === 'column' ? entry.contentRect.height : entry.contentRect.width
    }
    ctl.enforceConstraints()
  })
  ro.observe(rootRef.value)
})

onBeforeUnmount(() => ro?.disconnect())

// The app-configuration layer stays live: a host can flip its default without
// rebuilding the group (which would drop widths and collapse state).
watch(
  () => props.indicatorDefault,
  (value) => {
    ctl.appIndicatorDefault.value = value ?? null
    ctl.enforceConstraints()
  },
)

/**
 * The trailing pane of the divider after `order[i]`, or null for no divider.
 * A divider renders between a visible pane and the next visible one (hidden
 * panes in between are skipped) when neither is collapsed and at least one is
 * resizable.
 */
function dividerRightOf(i: number): string | null {
  const a = ctl.order[i]
  if (!a || ctl.state[a]!.hidden) return null
  const b = ctl.order.slice(i + 1).find((id) => !ctl.state[id]!.hidden)
  if (!b) return null
  if (ctl.state[a]!.collapsed || ctl.state[b]!.collapsed) return null
  if (ctl.isFolded(a) || ctl.isFolded(b)) return null
  return ctl.isResizable(a) || ctl.isResizable(b) ? b : null
}

// ── Closing a drawer. The scrim takes a tap on the page, so the tap does not
// also reach what is under it. The two listeners cover the rest of the window.
const drawerOpen = computed(() => ctl.drawers.value && ctl.peeking.value !== null)

/** The child of <body> this group is in. A menu or dialog teleported out of a drawer is in another. */
function appRoot(): Element | null {
  let el: Element | null = rootRef.value
  while (el?.parentElement && el.parentElement !== document.body) el = el.parentElement
  return el
}

/** Whether a node is in a menu or dialog teleported out of the app. */
function isElsewhere(node: EventTarget | null): boolean {
  return node instanceof Node && node !== document.body && !appRoot()?.contains(node)
}

/** Whether a node opened a list or menu and kept focus, as a combobox does. The key closes that. */
function hasOpenPopup(node: EventTarget | null): boolean {
  if (!(node instanceof Element)) return false
  return !!node.closest(':is([role="combobox"], [aria-haspopup])[aria-expanded="true"]')
}

function onWindowClick(event: MouseEvent) {
  const target = event.target as Node
  if (rootRef.value?.contains(target) || isElsewhere(target)) return
  // After the click's own handlers: one of them may be the host's toggle for
  // this drawer, or for another, and then there is nothing left to close.
  const open = ctl.peeking.value
  setTimeout(() => {
    if (ctl.peeking.value === open) ctl.setPeeking(null)
  })
}

function onWindowKeydown(event: KeyboardEvent) {
  if (!drawerOpen.value || event.key !== 'Escape') return
  if (event.defaultPrevented || event.isComposing) return
  // The key is for the dialog that holds focus, which may listen after this does.
  if (isElsewhere(event.target) || hasOpenPopup(event.target)) return
  event.preventDefault()
  ctl.setPeeking(null)
}

function listen(on: boolean) {
  if (typeof window === 'undefined') return
  const verb = on ? 'addEventListener' : 'removeEventListener'
  window[verb]('click', onWindowClick as EventListener, true)
  window[verb]('keydown', onWindowKeydown as EventListener)
}
watch(drawerOpen, listen)
onBeforeUnmount(() => listen(false))

// ── Indicator override menu.
const menu = ref<{ paneId: string; label: string; x: number; y: number } | null>(null)
const menuStyles = computed(() => ctl.indicators.list().filter((d) => !d.hidden))

/** Whether a per-pane override decides the style. One that names an unregistered style does not. */
function isOverridden(id: string): boolean {
  const override = ctl.indicatorPreference.overrides[id]
  return !!override && ctl.indicators.has(override)
}

function labelOf(id: string) {
  return ctl.configs[id]?.title ?? id
}

function onIndicatorMenu(id: string, event: MouseEvent) {
  const request: PaneIndicatorMenuRequest = {
    paneId: id,
    label: labelOf(id),
    event,
    styles: menuStyles.value,
    current: ctl.indicatorStyleOf(id),
    overridden: isOverridden(id),
    inherited: ctl.inheritedIndicatorStyleOf(id),
  }
  emit('indicator-menu', request)
  if (props.indicatorMenu === 'builtin') {
    menu.value = { paneId: id, label: request.label, x: event.clientX, y: event.clientY }
  }
}

/** The style a pane would show with its override removed — shown in the menu. */
const inheritedLabel = computed(() => {
  const id = menu.value?.paneId
  if (!id) return ''
  const resolved = ctl.inheritedIndicatorStyleOf(id)
  return ctl.indicators.get(resolved)?.label ?? resolved
})

function selectStyle(style: PaneIndicatorId) {
  const id = menu.value?.paneId
  menu.value = null
  if (!id) return
  ctl.setIndicatorOverride(id, style)
  emit('indicator-change', { paneId: id, style })
}

function clearStyle() {
  const id = menu.value?.paneId
  menu.value = null
  if (!id) return
  ctl.clearIndicatorOverride(id)
  emit('indicator-change', { paneId: id, style: null })
}

defineExpose({ controller: ctl })
</script>

<template>
  <div
    ref="rootRef"
    class="pane-group"
    :class="{
      'pane-group--column': ctl.axis === 'column',
      'pane-group--drawer': drawerOpen,
    }"
  >
    <template v-for="(id, i) in ctl.order" :key="id">
      <!-- A hidden pane is withheld entirely: no <Pane>, no collapsed slot, no
           divider beside it — as if it were not in `order` at all (see
           PaneRuntime.hidden). Collapse only swaps in the indicator strip;
           this v-if is what actually removes the DOM and the width claim.
           A pane configured `keepMounted` is the exception: it stays in the
           tree and <Pane> takes it out of layout with display:none instead,
           so its content keeps its state. -->
      <Pane
        v-if="!ctl.state[id]!.hidden || ctl.configs[id]!.keepMounted"
        :pane-id="id"
        :animate="props.animate"
        :duration="props.animateDuration"
        @toggle="emit('toggle', id)"
        @focus="emit('focus', id)"
        @peek="(open: boolean) => emit('peek', id, open)"
        @indicator-menu="(event: MouseEvent) => onIndicatorMenu(id, event)"
      >
        <template #default>
          <slot :name="id" :pane="ctl.state[id]" :controller="ctl" />
        </template>
        <template v-if="$slots[`${id}-collapsed`]" #collapsed="slotProps">
          <slot :name="`${id}-collapsed`" v-bind="slotProps" />
        </template>
      </Pane>
      <PaneDivider v-if="dividerRightOf(i)" :left="id" :right="dividerRightOf(i)!" />
    </template>

    <div v-if="drawerOpen" class="pane-scrim" data-pane-scrim @click="ctl.setPeeking(null)" />

    <PaneIndicatorMenu
      v-if="menu"
      :pane-id="menu.paneId"
      :label="menu.label"
      :x="menu.x"
      :y="menu.y"
      :styles="menuStyles"
      :current="ctl.indicatorStyleOf(menu.paneId)"
      :overridden="isOverridden(menu.paneId)"
      :inherited-label="inheritedLabel"
      @select="selectStyle"
      @clear="clearStyle"
      @close="menu = null"
    />
  </div>
</template>

<style scoped>
.pane-group {
  position: relative;
  display: flex;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--pane-bg, #f9fafb);
  color: var(--pane-fg, #111827);
}
/* What a pane stacks inside itself, e.g. the strips of a nested group, stays
   under the scrim too. */
.pane-group--drawer > .pane:not(.pane--collapsed) {
  isolation: isolate;
}
/* Under the folded strips, so one tap goes from one drawer to the next. */
.pane-scrim {
  position: absolute;
  inset: 0;
  z-index: var(--pane-scrim-z, 69);
  background: var(--pane-scrim, rgba(0, 0, 0, 0.24));
}
.pane-group--column {
  flex-direction: column;
}
</style>
