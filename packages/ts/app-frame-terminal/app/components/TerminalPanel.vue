<script setup lang="ts">
/**
 * The terminal module's bottom panel: one contributed panel that holds its own
 * tabs and splits. The frame keeps the panel mounted while another tab or a
 * collapsed region hides it, so every session stays attached and keeps its
 * scrollback; only a hidden tab's WebGL context is released
 * (`TerminalView`'s `visible`).
 *
 * The module's handles come from `useTerminalRuntime()`: the frame mounts a
 * panel with no props.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { layout as layoutOps, type SessionInfo } from '@osdlc/terminal-vue/core'
import { useTerminalRuntime } from '@osdlc/terminal-vue/module'
import TerminalLayoutNode from './TerminalLayoutNode.vue'

const runtime = useTerminalRuntime()
const { controller, keyHandler, detach, startIn, splitIn } = runtime

const layout = shallowRef(controller.layout())
const settings = shallowRef(controller.settings.get())
const ui = shallowRef(controller.ui())
/** Bumped on every controller change, so tab titles (read from `meta`) redraw. */
const tick = ref(0)

const stopLayout = controller.subscribe(() => {
  layout.value = controller.layout()
  ui.value = controller.ui()
  tick.value++
})
const stopSettings = controller.settings.subscribe((s) => (settings.value = s))
onBeforeUnmount(() => {
  stopLayout()
  stopSettings()
})

// A tab detached to its own window is not drawn here once that window reports
// in, so its terminals detach from this window; the layout still holds the tab.
const tabs = computed(() => {
  void tick.value
  return layout.value.tabs
    .filter((tab) => !detach.isTabHidden(tab.id))
    .map((tab) => {
      const leaf = layoutOps.leaves(tab.root).find((l) => l.id === tab.activeLeaf)
      return { tab, title: controller.meta(leaf?.sessionId ?? '')?.title || 'terminal' }
    })
})
/**
 * The tab bodies in a fixed order, not the strip's: moving a focused element in
 * the DOM drops its focus, so a tab move must not move the bodies.
 */
const bodies = computed(() =>
  [...tabs.value].sort((a, b) => (a.tab.id < b.tab.id ? -1 : a.tab.id > b.tab.id ? 1 : 0)),
)
/** The active tab as drawn: a hidden one falls back to the first that shows. */
const shownTab = computed(() =>
  tabs.value.some((t) => t.tab.id === layout.value.activeTab)
    ? layout.value.activeTab
    : tabs.value[0]?.tab.id,
)
// Keep the controller's active tab on one drawn here, so kill, split and find
// act on what shows. Both sides are watched: `shownTab` does not change when
// the active tab moves to a hidden one and the fallback was already showing.
watch(
  [shownTab, () => layout.value.activeTab],
  ([id, active]) => {
    if (id && id !== active) controller.activateTab(id)
  },
  { immediate: true },
)

// The strip's mouse verbs, as the notes strip has them: the close button and a
// middle click close a tab, a drag reorders, a right click opens the tab menu.
function closeTab(tabId: string) {
  void controller.closeTab(tabId)
}

// `auxclick` fires for every non-primary button; 1 is the middle one.
function onAux(event: MouseEvent, tabId: string) {
  if (event.button !== 1) return
  event.preventDefault()
  closeTab(tabId)
}

function onContextMenu(event: MouseEvent, tabId: string) {
  if (!runtime.openTabMenu) return
  event.preventDefault()
  runtime.openTabMenu(tabId, event.clientX, event.clientY)
}

const dragFrom = ref<number | null>(null)
const dragOver = ref<number | null>(null)
function onDragStart(index: number, event: DragEvent) {
  dragFrom.value = index
  event.dataTransfer?.setData('text/plain', String(index))
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
}
function onDragOver(index: number, event: DragEvent) {
  if (dragFrom.value === null) return
  event.preventDefault()
  dragOver.value = index
}
function onDrop(index: number) {
  const from = dragFrom.value
  onDragEnd()
  if (from !== null && from !== index) runtime.moveTab(from, index)
}
function onDragEnd() {
  dragFrom.value = null
  dragOver.value = null
}

// Sessions that outlive a closed detached window (`detachedClose: background`).
const background = ref<SessionInfo[]>([])
const backgroundOpen = ref(false)
async function refreshBackground() {
  background.value = await controller.background()
}
// A detached window's sessions look attached until the host drops its socket;
// the controller polls for that and notifies subscribers when it settles.
onMounted(() => void refreshBackground())
// A change in the layout (a tab opened, killed or handed back) may change what is
// unattached; one list per burst of changes.
let backgroundTimer: ReturnType<typeof setTimeout> | undefined
const stopBackground = controller.subscribe(() => {
  clearTimeout(backgroundTimer)
  backgroundTimer = setTimeout(() => void refreshBackground(), 400)
})
onBeforeUnmount(() => {
  clearTimeout(backgroundTimer)
  stopBackground()
})
async function reattach(id: string) {
  backgroundOpen.value = false
  await controller.reattach(id)
}

const findInput = ref<HTMLInputElement>()
const query = ref('')

function find(forward: boolean) {
  const v = controller.activeView()
  if (!query.value || !v) return
  if (forward) v.findNext(query.value)
  else v.findPrevious(query.value)
}

function closeFind() {
  controller.activeView()?.clearSearch()
  controller.setUi({ find: false })
  controller.activeView()?.focus()
}

// Opening the bar (terminal.find) focuses its input.
const findOpen = computed(() => ui.value.find)
async function focusFind() {
  await nextTick()
  findInput.value?.focus()
  findInput.value?.select()
}
defineExpose({ focusFind })
</script>

<template>
  <div class="terminal-panel" data-testid="terminal-panel">
    <header class="terminal-panel__bar">
      <div class="terminal-panel__tabs" role="tablist" aria-label="Terminals">
        <div
          v-for="(entry, index) in tabs"
          :key="entry.tab.id"
          class="terminal-panel__tab touch-menu"
          :class="{
            'terminal-panel__tab--active': entry.tab.id === shownTab,
            'terminal-panel__tab--over': dragOver === index && dragFrom !== index,
          }"
          draggable="true"
          :data-terminal-tab="entry.tab.id"
          @auxclick="onAux($event, entry.tab.id)"
          @contextmenu="onContextMenu($event, entry.tab.id)"
          @dragstart="onDragStart(index, $event)"
          @dragover="onDragOver(index, $event)"
          @drop="onDrop(index)"
          @dragend="onDragEnd"
        >
          <button
            type="button"
            role="tab"
            :aria-selected="entry.tab.id === shownTab"
            :data-testid="`terminal-tab-${index}`"
            @click="controller.activateTab(entry.tab.id)"
          >
            {{ entry.title }}
          </button>
          <button
            type="button"
            class="terminal-panel__tab-close"
            tabindex="-1"
            aria-hidden="true"
            :aria-label="`Close ${entry.title}`"
            :title="`Close ${entry.title}`"
            :data-testid="`terminal-tab-close-${index}`"
            @click.stop="closeTab(entry.tab.id)"
          >
            &times;
          </button>
        </div>
      </div>
      <div class="terminal-panel__actions">
        <button
          type="button"
          title="New terminal"
          data-testid="terminal-new"
          @click="controller.open(startIn())"
        >
          +
        </button>
        <button
          type="button"
          title="Split right"
          data-testid="terminal-split-right"
          :disabled="tabs.length === 0"
          @click="controller.split('right', splitIn())"
        >
          |
        </button>
        <button
          type="button"
          title="Split down"
          data-testid="terminal-split-down"
          :disabled="tabs.length === 0"
          @click="controller.split('down', splitIn())"
        >
          &mdash;
        </button>
        <button
          v-if="shownTab && detach.canDetachTab(shownTab)"
          type="button"
          title="Move tab to a new window"
          data-testid="terminal-detach-tab"
          @click="detach.detachTab(shownTab)"
        >
          &#x2197;
        </button>
        <span v-if="background.length > 0" class="terminal-panel__background">
          <button
            type="button"
            title="Terminals running without a window"
            data-testid="terminal-background"
            @click="backgroundOpen = !backgroundOpen"
          >
            Background ({{ background.length }})
          </button>
          <ul v-if="backgroundOpen" class="terminal-panel__background-list" role="menu">
            <li v-for="s in background" :key="s.id" role="none">
              <button
                type="button"
                role="menuitem"
                :data-testid="`terminal-background-${s.id}`"
                @click="reattach(s.id)"
              >
                {{ s.title || s.cwd || s.id }}
              </button>
            </li>
          </ul>
        </span>
        <button
          type="button"
          title="Kill terminal"
          data-testid="terminal-kill"
          :disabled="tabs.length === 0"
          @click="controller.kill()"
        >
          &times;
        </button>
      </div>
    </header>

    <div v-if="findOpen" class="terminal-panel__find" data-testid="terminal-find">
      <input
        ref="findInput"
        v-model="query"
        type="text"
        placeholder="Find"
        aria-label="Find in terminal"
        @vue:mounted="focusFind"
        @keydown.enter.exact.prevent="find(true)"
        @keydown.shift.enter.prevent="find(false)"
        @keydown.esc.prevent="closeFind"
      />
    </div>

    <div class="terminal-panel__bodies">
      <p v-if="tabs.length === 0" class="terminal-panel__empty">
        No terminals.
        <button type="button" data-testid="terminal-empty-new" @click="controller.open(startIn())">
          New terminal
        </button>
      </p>
      <div
        v-for="entry in bodies"
        v-show="entry.tab.id === shownTab"
        :key="entry.tab.id"
        class="terminal-panel__body"
      >
        <TerminalLayoutNode
          :node="entry.tab.root"
          :controller="controller"
          :settings="settings"
          :tab-active="entry.tab.id === shownTab"
          :active-leaf="entry.tab.activeLeaf"
          :show-hud="ui.hud"
          :key-handler="keyHandler"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.terminal-panel__background {
  position: relative;
}

.terminal-panel__background-list {
  position: absolute;
  right: 0;
  z-index: 10;
  margin: 2px 0 0;
  padding: 2px;
  list-style: none;
  min-width: 180px;
  background: var(--ds-bg-control, var(--pane-bg, Canvas));
  border: 1px solid var(--pane-border, var(--ds-border, currentColor));
  border-radius: var(--ds-radius-xs, 4px);
}

.terminal-panel__background-list button {
  width: 100%;
  text-align: left;
}

.terminal-panel {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  color: var(--pane-fg, var(--ds-text-primary, inherit));
  background: var(--pane-bg, var(--ds-bg-stage, transparent));
  font-size: 12px;
}

.terminal-panel__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 6px;
  border-bottom: 1px solid var(--pane-border, var(--ds-border, transparent));
}

.terminal-panel__tabs {
  display: flex;
  gap: 2px;
  min-width: 0;
  overflow-x: auto;
}

.terminal-panel__tab button,
.terminal-panel__actions button,
.terminal-panel__empty button {
  font: inherit;
  color: var(--pane-header-fg, var(--ds-text-secondary, inherit));
  background: transparent;
  border: 0;
  border-radius: var(--ds-radius-xs, 4px);
  padding: 3px 8px;
  cursor: pointer;
}

.terminal-panel__tab {
  display: flex;
  align-items: center;
  border-radius: var(--ds-radius-xs, 4px);
}

.terminal-panel__tab--active button[role='tab'] {
  color: var(--pane-fg, var(--ds-text-primary, inherit));
  box-shadow: inset 0 -2px 0 var(--ds-accent, currentColor);
}

.terminal-panel__tab--over {
  outline: 1px solid var(--ds-accent, currentColor);
  outline-offset: -1px;
}

/* Shown on the active tab, on hover and on keyboard focus, as the notes strip does. */
.terminal-panel__tab .terminal-panel__tab-close {
  padding: 0 4px;
  margin-left: -4px;
  opacity: 0;
}

.terminal-panel__tab--active .terminal-panel__tab-close,
.terminal-panel__tab:hover .terminal-panel__tab-close,
.terminal-panel__tab-close:focus-visible {
  opacity: 1;
}

.terminal-panel__actions {
  display: flex;
  gap: 2px;
}

.terminal-panel__actions button:disabled {
  opacity: 0.4;
  cursor: default;
}

.terminal-panel__find {
  padding: 4px 8px;
  border-bottom: 1px solid var(--pane-border, var(--ds-border, transparent));
}

.terminal-panel__find input {
  font: inherit;
  width: 240px;
  color: inherit;
  background: var(--ds-bg-control, transparent);
  border: 1px solid var(--ds-border-control, var(--ds-border, currentColor));
  border-radius: var(--ds-radius-xs, 4px);
  padding: 2px 6px;
}

.terminal-panel__bodies {
  position: relative;
  flex: 1;
  min-height: 0;
}

.terminal-panel__body {
  position: absolute;
  inset: 0;
}

.terminal-panel__empty {
  margin: 0;
  padding: 12px;
  color: var(--pane-header-fg, var(--ds-text-muted, inherit));
}

@media (pointer: coarse) {
  .terminal-panel__tab button,
  .terminal-panel__actions button,
  .terminal-panel__empty button {
    min-width: 32px;
    min-height: 44px;
  }
  .terminal-panel__tab .terminal-panel__tab-close {
    opacity: 1;
  }
}
</style>
