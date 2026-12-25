<script setup lang="ts">
/**
 * One node of a tab's split tree: a split lays its children out in a row
 * (`right`) or a column (`down`); a leaf is one `<TerminalView>` attached to its
 * session and wired to the module's controller.
 */
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { ExitInfo, TerminalSettings, layout } from '@osdlc/terminal-vue/core'
import type { TerminalController } from '@osdlc/terminal-vue/module'
import { TerminalView } from '@osdlc/terminal-vue/view'

const props = defineProps<{
  node: layout.LayoutNode
  controller: TerminalController
  settings: TerminalSettings
  /** The tab holding this node is the showing one. */
  tabActive: boolean
  /** The focused leaf of this tab. */
  activeLeaf: string
  showHud: boolean
  keyHandler: (event: KeyboardEvent) => boolean
}>()

const view = ref<InstanceType<typeof TerminalView>>()
const leaf = ref<HTMLElement>()
let stop: Array<() => void> = []

function release() {
  for (const s of stop) s()
  stop = []
}

/** The attach succeeded: hand the client and the view to the controller. */
function onReady() {
  if (props.node.kind !== 'leaf' || !view.value) return
  const { sessionId } = props.node
  release()
  const v = view.value.view
  const c = view.value.client
  // A session drawn again (its split collapsed around it because a neighbour
  // exited) must not take the keyboard from an editor; a new one is to be typed in.
  const mayFocus = !props.controller.wasAttached(sessionId) || focusIsOurs()
  if (c) stop.push(props.controller.registerClient(sessionId, c))
  if (v) stop.push(props.controller.registerView(sessionId, v))
  if (props.activeLeaf === props.node.id && props.tabActive && mayFocus) v?.focus()
}

/** The shell ended: the pane closes, or stays and says how it ended (`closeOnExit`). */
async function onExit(info: ExitInfo) {
  if (props.node.kind !== 'leaf') return
  const v = view.value?.view
  if (await props.controller.sessionExited(props.node.sessionId, info)) return
  // The pane was split, or left, while the host was asked: this view is gone.
  if (view.value?.view !== v) return
  const how = info.signal ? `ended by ${info.signal}` : `exited with code ${info.code ?? 'unknown'}`
  v?.write(new TextEncoder().encode(`\r\n\x1b[2m[${how}]\x1b[0m\r\n`), () => {})
}

function onReport(patch: { title?: string; cwd?: string }) {
  if (props.node.kind === 'leaf') props.controller.report(props.node.sessionId, patch)
}

function onFocus(focused: boolean) {
  if (props.node.kind !== 'leaf') return
  if (focused) props.controller.activateLeaf(props.node.id)
  props.controller.setFocused(focused)
}

// The connection closed, or the attach failed: the client is dead, so stop
// handing it (and its view) to `sendText` and the commands.
function onError() {
  release()
}

// This instance stays mounted when its leaf becomes a split, or another leaf:
// the leaf's `<TerminalView>` goes (detaching its client, disposing its view),
// so its registrations go with it. The leaf that replaces it registers its own.
watch(
  () => (props.node.kind === 'leaf' ? `${props.node.id}:${props.node.sessionId}` : undefined),
  release,
)

/**
 * Whether keyboard focus is in this terminal panel, or nowhere: a tab change
 * may then move it. One elsewhere (an editor) stays put, since this change may
 * not be the user's (a redock, the panel moving off a detached tab); the
 * controller's own `focus`/`focusStep` focus the view themselves.
 */
function focusIsOurs(): boolean {
  const el = document.activeElement
  if (!el || el === document.body) return true
  return leaf.value?.closest('.terminal-panel')?.contains(el) ?? false
}

// Switching to this tab, or a split, moves keyboard focus to its active leaf.
// After the DOM update: the tab body's `v-show` drops `display: none` only then,
// and the browser ignores a focus inside a hidden subtree.
watch(
  () => props.tabActive && props.node.kind === 'leaf' && props.activeLeaf === props.node.id,
  (on) => {
    if (on)
      void nextTick(() => {
        if (focusIsOurs()) view.value?.view?.focus()
      })
  },
)

onBeforeUnmount(release)
</script>

<template>
  <div
    v-if="node.kind === 'split'"
    class="terminal-split"
    :class="`terminal-split--${node.dir}`"
    data-testid="terminal-split"
  >
    <TerminalLayoutNode
      v-for="(child, i) in node.children"
      :key="child.kind === 'leaf' ? child.id : `s${i}`"
      :node="child"
      :controller="controller"
      :settings="settings"
      :tab-active="tabActive"
      :active-leaf="activeLeaf"
      :show-hud="showHud"
      :key-handler="keyHandler"
    />
  </div>
  <div
    v-else
    ref="leaf"
    class="terminal-leaf"
    :class="{ 'terminal-leaf--active': activeLeaf === node.id }"
    data-testid="terminal-leaf"
  >
    <TerminalView
      ref="view"
      :transport="controller.transport"
      :session-id="node.sessionId"
      :visible="tabActive"
      :gpu="settings.gpu"
      :font-size="settings.fontSize"
      :font-family="settings.fontFamily"
      :scrollback="settings.scrollback"
      :cursor-blink="settings.cursorBlink"
      :mac-option-is-meta="settings.macOptionIsMeta"
      :link-activation="settings.linkActivation"
      :key-handler="keyHandler"
      :show-hud="showHud && activeLeaf === node.id"
      @ready="onReady"
      @error="onError"
      @exit="onExit"
      @focus="onFocus"
      @title="(t) => onReport({ title: t })"
      @cwd="(p) => onReport({ cwd: p })"
    />
  </div>
</template>

<style scoped>
.terminal-split {
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

.terminal-split--right {
  flex-direction: row;
}

.terminal-split--down {
  flex-direction: column;
}

.terminal-split > * {
  flex: 1 1 0;
  min-width: 0;
  min-height: 0;
}

.terminal-split--right > * + * {
  border-left: 1px solid var(--pane-border, var(--ds-border, currentColor));
}

.terminal-split--down > * + * {
  border-top: 1px solid var(--pane-border, var(--ds-border, currentColor));
}

.terminal-leaf {
  position: relative;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}
</style>
