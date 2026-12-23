<script setup lang="ts">
/**
 * One terminal session drawn with xterm 6.0 (WebGL, DOM fallback), attached
 * through a `TerminalTransport`. A thin Vue wrapper over `@osdlc/terminal-vue/core`:
 * the view, the client and the metrics are all there; this owns the lifecycle,
 * live theming from the `--terminal-*` tokens and the HUD's data.
 */
import '@xterm/xterm/css/xterm.css'
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  DEFAULT_FONT_FAMILY,
  TerminalClient,
  createTerminalView,
  observeTheme,
  readTerminalTheme,
  type AttachReply,
  type ExitInfo,
  type LinkActivation,
  type TerminalTransport,
  type TerminalViewHandle,
  type ViewMetrics,
} from '../core/index.ts'

const props = withDefaults(
  defineProps<{
    transport: TerminalTransport
    sessionId: string
    /** False releases the WebGL context (a hidden tab); true takes one back. */
    visible?: boolean
    /** Use the WebGL renderer. */
    gpu?: boolean
    fontSize?: number
    fontFamily?: string
    scrollback?: number
    cursorBlink?: boolean
    macOptionIsMeta?: boolean
    /** Which click opens a link: cmd/ctrl-click (`modClick`) or any click. */
    linkActivation?: LinkActivation
    /** Return false to keep a chord from the shell (the keyboard policy). */
    keyHandler?: (event: KeyboardEvent) => boolean
    /** Draw the performance HUD over the corner. */
    showHud?: boolean
    /** Record per-frame flow timings on the client (`client.flowStats()`). */
    instrument?: boolean
  }>(),
  {
    visible: true,
    gpu: true,
    fontSize: 13,
    scrollback: 10_000,
    cursorBlink: true,
    macOptionIsMeta: false,
    linkActivation: 'modClick',
    showHud: false,
    instrument: false,
  },
)

const emit = defineEmits<{
  ready: [reply: AttachReply]
  exit: [info: ExitInfo]
  title: [title: string]
  cwd: [path: string]
  error: [error: unknown]
  /** The terminal's input gained or lost keyboard focus. */
  focus: [focused: boolean]
}>()

const host = ref<HTMLElement | null>(null)
const view = shallowRef<TerminalViewHandle>()
const client = shallowRef<TerminalClient>()
/** The performance HUD's data: keydown to echo, parse time per write, the active renderer. */
const metrics = ref<ViewMetrics>()
const background = ref<string>()
let stopTheme: (() => void) | undefined
let generation = 0
let unmounted = false

/** Tell the host this view has focus. A failure means the session or connection is gone. */
function focusHost(c: TerminalClient | undefined) {
  c?.focus().catch(() => {})
}

/** Draw a red notice into the terminal, below what it shows. */
function notice(v: TerminalViewHandle, text: string) {
  v.write(new TextEncoder().encode(`\r\n\x1b[31m${text}\x1b[0m\r\n`), () => {})
}

function retheme() {
  if (!view.value || !host.value) return
  const theme = readTerminalTheme(host.value)
  view.value.setTheme(theme)
  background.value = theme.background
}

async function attach(sessionId: string) {
  const v = view.value
  if (!v) return
  const mine = generation
  const c = new TerminalClient({
    transport: props.transport,
    sessionId,
    sink: v,
    instrument: props.instrument,
    onClose: () => {
      if (mine !== generation) return
      notice(v, '[connection closed]')
      emit('error', new Error('the terminal connection closed'))
    },
  })
  client.value = c
  try {
    const reply = await c.attach()
    // Superseded or unmounted: `detach` is idempotent, so a second call is safe.
    if (mine !== generation) return void c.detach()
    emit('ready', reply)
    // `attach` resolved after the snapshot was parsed at the PTY's size. Fit to
    // this element now (rows below the cursor are trimmed) and report that size.
    v.fit()
    c.resize(v.term.cols, v.term.rows)
    // The focus event came before there was an attachment to tell: xterm was
    // focused while this attach ran, or kept focus through a session switch.
    if (document.hasFocus() && v.term.textarea?.matches(':focus')) focusHost(c)
  } catch (error) {
    if (mine !== generation) return
    notice(v, `Could not attach: ${String(error)}`)
    emit('error', error)
  }
}

onMounted(async () => {
  const el = host.value!
  // What the view is created with; props may change while xterm loads.
  const initial = {
    visible: props.visible,
    fontSize: props.fontSize,
    fontFamily: props.fontFamily,
    scrollback: props.scrollback,
    cursorBlink: props.cursorBlink,
    macOptionIsMeta: props.macOptionIsMeta,
    linkActivation: props.linkActivation,
    gpu: props.gpu,
  }
  let v: TerminalViewHandle
  try {
    v = await createTerminalView(el, {
      fontSize: props.fontSize,
      ...(props.fontFamily ? { fontFamily: props.fontFamily } : {}),
      scrollback: props.scrollback,
      cursorBlink: props.cursorBlink,
      macOptionIsMeta: props.macOptionIsMeta,
      linkActivation: props.linkActivation,
      ...(props.keyHandler ? { keyHandler: props.keyHandler } : {}),
      gpu: props.gpu,
      hidden: !props.visible,
      theme: readTerminalTheme(el),
      events: {
        title: (t) => emit('title', t),
        cwd: (p) => emit('cwd', p),
        exited: (info) => emit('exit', info),
      },
      onMetrics: (m) => (metrics.value = m),
    })
  } catch (error) {
    if (!unmounted) emit('error', error)
    return
  }
  // Unmounted while xterm was loading.
  if (unmounted) return v.dispose()
  // Catch up with props that changed during the load.
  if (props.visible !== initial.visible) v.setVisible(props.visible)
  if (props.fontSize !== initial.fontSize) v.setOption('fontSize', props.fontSize)
  if (props.fontFamily !== initial.fontFamily)
    v.setOption('fontFamily', props.fontFamily || DEFAULT_FONT_FAMILY)
  if (props.scrollback !== initial.scrollback) v.setOption('scrollback', props.scrollback)
  if (props.cursorBlink !== initial.cursorBlink) v.setOption('cursorBlink', props.cursorBlink)
  if (props.macOptionIsMeta !== initial.macOptionIsMeta)
    v.setOption('macOptionIsMeta', props.macOptionIsMeta)
  if (props.linkActivation !== initial.linkActivation)
    v.setOption('linkActivation', props.linkActivation)
  if (props.gpu !== initial.gpu) v.setOption('gpu', props.gpu)
  view.value = v
  metrics.value = v.metrics()
  background.value = readTerminalTheme(el).background
  stopTheme = observeTheme(retheme)
  v.onData((data) => client.value?.input(data))
  // X10 mouse reports (a click in htop or mc) come as binary, never as data.
  v.onBinary((data) => client.value?.input(data))
  v.onResize(({ cols, rows }) => client.value?.resize(cols, rows))
  v.term.textarea?.addEventListener('focus', () => {
    focusHost(client.value)
    emit('focus', true)
  })
  v.term.textarea?.addEventListener('blur', () => emit('focus', false))
  void attach(props.sessionId)
})

watch(
  () => props.visible,
  (visible) => view.value?.setVisible(visible),
)
watch(
  () => props.fontSize,
  (size) => view.value?.setOption('fontSize', size),
)
watch(
  () => props.fontFamily,
  // '' is the setting's "use the default font".
  (family) => view.value?.setOption('fontFamily', family || DEFAULT_FONT_FAMILY),
)
watch(
  () => props.scrollback,
  (lines) => view.value?.setOption('scrollback', lines),
)
watch(
  () => props.cursorBlink,
  (blink) => view.value?.setOption('cursorBlink', blink),
)
watch(
  () => props.gpu,
  (gpu) => view.value?.setOption('gpu', gpu),
)
watch(
  () => props.macOptionIsMeta,
  (meta) => view.value?.setOption('macOptionIsMeta', meta),
)
watch(
  () => props.linkActivation,
  (activation) => view.value?.setOption('linkActivation', activation),
)
watch(
  () => props.sessionId,
  async (id) => {
    const v = view.value
    // Still loading xterm: `onMounted` attaches to the session named by then.
    if (!v) return
    // Bump first so an in-flight attach, or an earlier run of this watcher, is superseded.
    const mine = ++generation
    const old = client.value
    client.value = undefined
    await old?.detach()
    if (mine !== generation) return
    // ESC c, not `term.reset()`: a reset at once would leave the old session's
    // queued output to be parsed after it, onto the new session's screen. Attach
    // only once that is parsed: xterm answers a query in it (a cursor position
    // request) through `onData`, and there must be no new session to type it into.
    await new Promise<void>((resolve) => v.write(new TextEncoder().encode('\x1bc'), resolve))
    if (mine !== generation) return
    // ESC c keeps what xterm holds as options: the colours, the cursor blink and the
    // newline mode (CSI 20 h) that the old session's output set.
    retheme()
    v.setOption('cursorBlink', props.cursorBlink)
    v.term.options.convertEol = false
    await attach(id)
  },
)

onBeforeUnmount(() => {
  unmounted = true
  generation += 1
  stopTheme?.()
  void client.value?.detach()
  view.value?.dispose()
})

defineExpose({ view, client, metrics, retheme })
</script>

<template>
  <div class="terminal-view" :style="{ background }" data-testid="terminal-view">
    <div ref="host" class="terminal-view__host" />
    <dl v-if="showHud && metrics" class="terminal-view__hud" data-testid="terminal-hud">
      <dt>renderer</dt>
      <dd data-testid="hud-renderer">{{ metrics.renderer }}</dd>
      <dt>echo p95</dt>
      <dd data-testid="hud-echo">{{ metrics.echoP95Ms.toFixed(1) }} ms</dd>
      <dt>parse / write</dt>
      <dd data-testid="hud-parse">{{ metrics.meanParseMs.toFixed(2) }} ms</dd>
    </dl>
  </div>
</template>

<style scoped>
.terminal-view {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
  padding: 6px 0 0 8px;
  box-sizing: border-box;
  overflow: hidden;
  background: var(--terminal-background, transparent);
}

.terminal-view__host {
  width: 100%;
  height: 100%;
}

.terminal-view__hud {
  position: absolute;
  top: 6px;
  right: 10px;
  margin: 0;
  padding: 4px 8px;
  display: grid;
  grid-template-columns: auto auto;
  gap: 0 8px;
  font: 11px/1.5 var(--terminal-font-mono, ui-monospace, monospace);
  color: var(--terminal-hud-foreground, inherit);
  background: var(--terminal-hud-background, transparent);
  border: 1px solid var(--terminal-hud-border, transparent);
  border-radius: var(--terminal-hud-radius, 6px);
  pointer-events: none;
}

.terminal-view__hud dt {
  color: var(--terminal-hud-muted, inherit);
}

.terminal-view__hud dd {
  margin: 0;
  text-align: right;
}
</style>
