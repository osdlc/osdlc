<script setup lang="ts">
// @experimental
// `MdSurface` — the one component products mount. `read` renders through
// `MdViewer`; `live`/`source` load `MdEditorPane` on the client, showing the
// note's raw text as a placeholder until the editor is mounted. That
// placeholder is rendered twice over, because two different things hide the
// pane: `<ClientOnly>`'s fallback slot covers the server render and the wait
// for hydration, and a `v-if` on the mirrored `view` covers the async chunk
// fetch that only STARTS at hydration. Miss the second and the pane is blank
// and 0 px tall for the length of the fetch.
//
// Nothing this file reaches statically imports a CodeMirror value: the engine
// lives behind the `defineAsyncComponent` below, so a read-mode render never
// downloads or parses it. `tests/mdSurfaceImportGraph.test.ts` pins that.
//
// Everything vault-shaped comes from the `provider` prop; extension comes from
// the plugin environment (`useMarkdownPlugins`) plus the `plugins` prop.
import type { EditorView } from '@codemirror/view'
import type { LinkResolution, OutlineEntry } from '@osdlc/markdown-editor'
import type {
  MarkdownRenderOptions,
  OutlineEntry as RenderedOutlineEntry,
} from '@osdlc/markdown-render'
import {
  provideNoteSource,
  type ComponentMap,
  type FoldTogglePayload,
  type HastNode,
  type WikilinkTarget,
} from '@osdlc/markdown-render-vue'
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue'
import {
  setActiveMarkdownSurface,
  useActiveMarkdownSurface,
} from '../composables/useActiveMarkdownSurface'
import { useMarkdownFind, type EditorFindAdapter } from '../composables/useMarkdownFind'
import type { MdOutlineEntry } from '../utils/mdOutlineTypes'
import {
  MD_MODES,
  type MarkdownPlugin,
  type MarkdownProvider,
  type MdEditorPaneApi,
  type MdFinding,
  type MdMode,
  type MdSurfaceApi,
} from '../utils/mdTypes'
import MdFindBar from './MdFindBar.vue'
import MdFrontmatterPanel from './MdFrontmatterPanel.vue'
import MdHoverPreview from './MdHoverPreview.vue'

// Both halves are their own chunk, reached by `import()` and nothing else —
// that is what keeps the engine out of a read-mode page and the renderer out
// of an edit-mode one. Spelled out rather than left to Nuxt's `Lazy` prefix:
// the layer's modules also load outside Nuxt, where there are no auto-imports.
const MdEditorPane = defineAsyncComponent(() => import('./MdEditorPane.vue'))
const MdViewer = defineAsyncComponent(() => import('./MdViewer.vue'))

/** A stable number per provider object, for the pane's `:key`. */
const providerIds = new WeakMap<object, number>()
let nextProviderId = 0
function providerId(provider: object): number {
  let id = providerIds.get(provider)
  if (id === undefined) {
    id = nextProviderId++
    providerIds.set(provider, id)
  }
  return id
}

const props = withDefaults(
  defineProps<{
    /** Note body. Frontmatter is the caller's to strip. */
    modelValue: string
    /** `v-model:mode`; internal state defaulting to `'live'` when absent. */
    mode?: MdMode
    /** Which modes `cycleMode` walks, in order. Default all of `MD_MODES`. */
    modes?: MdMode[]
    /** The editor mounts read-only. Gates editing, not which modes show. */
    readonly?: boolean
    /** The vault seam: index, link resolution, assets, optional note loading. */
    provider: MarkdownProvider
    /** Path of this note, forwarded to the resolver and `assetUrl`. */
    notePath?: string
    /** Extra plugins, merged after the environment's (`useMarkdownPlugins`). */
    plugins?: MarkdownPlugin[]
    /** Component overrides for the reading view, merged last. */
    components?: ComponentMap
    /**
     * Renderer pipeline options, forwarded to `MdViewer`. Their `tagDialect`
     * also sets the editor's tag rule, so read and live modes tag alike.
     */
    renderOptions?: MarkdownRenderOptions
    /** Fold chrome pass-through to `MdViewer` — see `MarkdownRender`'s props. */
    foldable?: boolean
    /** Heading ids folded away. Replace the set on change; it is watched by identity. */
    foldedHeadings?: ReadonlySet<string>
    /** Source lines of list items folded away. Same replace-on-change contract. */
    foldedLists?: ReadonlySet<number>
    /** Chords. `cycleMode: false` disables the binding. */
    keys?: { cycleMode?: string | false }
    /** Editor plugin ids to leave out, e.g. `['core.callouts']`. */
    omit?: string[]
    /** Mount `MdToolbar` over the editor in edit modes; `'fixed'` keeps it pinned while scrolling. */
    toolbar?: boolean | 'fixed'
    /** Modal (vim-style) editing; also shows the status-bar mode indicator. */
    vim?: boolean
    /** Raw frontmatter YAML (no `---` fences) for the properties panel. */
    frontmatter?: string
    /** Properties panel visibility; `false`/`'hidden'` suppresses it. */
    frontmatterPanel?: boolean | 'hidden'
    /** Mounts the find bar on demand; `false` leaves find out entirely. */
    find?: boolean
    /** `v-model:findOpen`; internal state when absent (open via `findFocusTick`). */
    findOpen?: boolean
    /** Each change opens the find bar and focuses its input — a host chord's door. */
    findFocusTick?: number
    /** Wikilink hover-preview card. Active only when `provider.loadNote` is present. */
    hoverPreview?: boolean
    /**
     * The scrolling element for read-mode match reveal and find's Escape
     * listener. Defaults to the surface root — a host owning overflow must
     * pass its scroller.
     */
    findContainer?: HTMLElement | null
    // Separate flags rather than one `overlays` object, matching
    // `find`/`hoverPreview`: hosts toggle surface features one at a time.
    /** Floating format strip over a selection (`MdBubbleMenu`; live mode only). */
    bubbleMenu?: boolean
    /** Link edit card at the cursor's link (`MdLinkPopover`; edit modes). */
    linkPopover?: boolean
    /** Table row/column strip at the cursor's table (`MdTableMenu`; edit modes). */
    tableMenu?: boolean
    /**
     * How a table in live mode is edited: `'cell'` (default) keeps it
     * rendered and edits one cell at a time, `'source'` shows its markdown.
     * Followed live.
     */
    tableEditing?: 'source' | 'cell'
    /** Hover bars that add a row or column to a rendered table. Followed live. */
    tableControls?: boolean
  }>(),
  {
    keys: () => ({ cycleMode: 'mod+shift+m' }),
    toolbar: false,
    vim: false,
    frontmatterPanel: true,
    find: true,
    // `undefined`, not Vue's absent-boolean `false`: absent means uncontrolled.
    findOpen: undefined,
    hoverPreview: true,
    bubbleMenu: true,
    linkPopover: true,
    tableMenu: true,
    tableEditing: 'cell',
    tableControls: true,
  },
)

const emit = defineEmits<{
  'update:modelValue': [body: string]
  'update:mode': [mode: MdMode]
  save: []
  'open-link': [resolution: LinkResolution, newTab: boolean]
  'tag-click': [tag: string]
  'task-toggle': [line: number, checked: boolean]
  'fold-toggle': [payload: FoldTogglePayload]
  outline: [entries: OutlineEntry[]]
  ready: [view: EditorView]
  'update:findOpen': [open: boolean]
  rendered: [payload: { tree: HastNode; outline: RenderedOutlineEntry[] }]
  'link-hover': [payload: { resolution: WikilinkTarget; el: HTMLElement } | null]
  /**
   * Find is about to scroll to a match: in read mode only when the active
   * match is off screen; in the edit modes right after `setNoteSearch`
   * dispatches (ahead of the queued `scroll` event) and before each step.
   * Hosts with scroll memory open their suppression window here.
   */
  'find-scroll': []
}>()

// ── Mode ─────────────────────────────────────────────────────────────────

// Controlled when the `mode` prop is set; internal state otherwise.
const internalMode = ref<MdMode>(props.mode ?? 'live')
const mode = computed<MdMode>({
  get: () => props.mode ?? internalMode.value,
  set: (value) => {
    internalMode.value = value
    emit('update:mode', value)
  },
})

// Leaving `read` drops the hover-preview target: the viewer unmounts without a
// `mouseleave`, so nothing else would clear a card armed or showing. The
// engine's own two-state mode is the pane's business.
watch(mode, (value) => {
  if (value !== 'read') hover.value = null
})

/**
 * True while the mounted editor is pinned to source by the engine (a large
 * file), which then refuses `live`. Reported by the pane; false with no pane.
 */
const editorForced = ref(false)

function onPaneView(next: EditorView | null): void {
  view.value = next
  if (!next) editorForced.value = false
}

/**
 * Advance to the next mode of `modes`. Edit modes stay in the cycle when
 * `readonly` — the editor mounts read-only, so `live`/`source` are then
 * read-only views of the markup rather than a way around the flag.
 *
 * On a forced editor the step starts from `source`, the mode on screen, and
 * passes over `live`, which the engine would refuse: either would make a
 * press that changes nothing.
 */
function cycleMode(): void {
  const order = props.modes ?? MD_MODES
  if (order.length === 0) return
  const forced = editorForced.value && mode.value !== 'read'
  const from = order.indexOf(forced ? 'source' : mode.value)
  for (let step = 1; step <= order.length; step += 1) {
    const next = order[(from + step) % order.length]
    if (next === undefined || (forced && next === 'live')) continue
    if (next !== mode.value) mode.value = next
    return
  }
}

const cycleChord = computed<string | false>(() => props.keys.cycleMode ?? 'mod+shift+m')

// Read-mode (and stray-focus) half of the chord. `matchChord` refuses
// editable targets, so a keystroke inside the editor never fires here — the
// pane binds the same chord into the editor's keymap and reports it back
// through `cycle-mode`, no double firing.
const { os } = useDsOs()
function onRootKeydown(e: KeyboardEvent): void {
  const chord = cycleChord.value
  if (chord === false || !matchChord(e, chord, os.value)) return
  e.preventDefault()
  cycleMode()
}

// ── The editor pane ──────────────────────────────────────────────────────

/**
 * The pane's mounted view, mirrored here so `MdSurfaceApi.view` and find keep
 * working without this file importing the engine. `null` whenever no editor
 * is mounted — read mode, and the window before the chunk lands.
 */
const view = shallowRef<EditorView | null>(null)
/** The engine's search functions, handed up by the pane once it is loaded. */
const editorFind = shallowRef<EditorFindAdapter | null>(null)
const editorPane = ref<MdEditorPaneApi | null>(null)

/**
 * Characters of the body the `<ClientOnly>` placeholder renders.
 *
 * Bounded, because laying the text out costs real time and nothing past the
 * first screenful is ever seen: the box is clipped, never scrolled, and it
 * gives way the moment the pane reports a mounted view. 20k characters is
 * several screens of the placeholder's monospace measure on any display. On
 * a 600 KB fixture the whole body costs ~420 ms of layout
 * before the editor can paint; this slice costs single-digit milliseconds.
 */
const FALLBACK_MAX_CHARS = 20_000

const fallbackText = computed(() => props.modelValue.slice(0, FALLBACK_MAX_CHARS))

// The engine reads its provider, `notePath` and syntax once, when the editor
// is created; none of them can be changed on a running view. A new value of
// any of them therefore takes a new pane. Without the provider and path here,
// a surface reused across notes kept resolving links and assets, and saving
// attachments, against the note and provider it was first mounted with.
const editorPaneKey = computed(() =>
  [
    props.renderOptions?.tagDialect ?? 'obsidian',
    providerId(props.provider),
    props.notePath ?? '',
  ].join('\0'),
)

// ── Chrome ───────────────────────────────────────────────────────────────

const showFrontmatter = computed(
  () =>
    (props.frontmatter ?? '') !== '' &&
    props.frontmatterPanel !== false &&
    props.frontmatterPanel !== 'hidden',
)

// ── Find and hover preview ───────────────────────────────────────────────

const rootEl = ref<HTMLElement | null>(null)
/** Wraps the read-mode `MdViewer`; scopes find's reading root and `scrollToHeading`. */
const readingWrapEl = ref<HTMLElement | null>(null)

const {
  open: findOpen,
  query: findQuery,
  total: findTotal,
  index: findIndex,
  capped: findCapped,
  applied: findApplied,
  pending: findPending,
  focusTick: findBarFocusTick,
  foldedCount: findFoldedCount,
  openFind,
  close: closeFind,
  next: findNext,
  previous: findPrevious,
  invalidate: invalidateFind,
  resetForDocument: resetFindForDocument,
} = useMarkdownFind({
  mode: () => mode.value,
  container: () => props.findContainer ?? rootEl.value,
  // The RENDERER's root, not the wrapper — the box around it could grow
  // chrome a find must not count. First in document order is the outermost:
  // an embed's nested `.markdown-render` always sits deeper.
  readingRoot: () => readingWrapEl.value?.querySelector<HTMLElement>('.markdown-render') ?? null,
  editorView: () => view.value,
  editorFind: () => editorFind.value,
  foldedCount: () => (props.foldedHeadings?.size ?? 0) + (props.foldedLists?.size ?? 0),
  suppressForeignScroll: () => emit('find-scroll'),
})

// `v-model:findOpen`, the `mode` prop's controlled/uncontrolled dance with
// one twist: the internal state is the composable's `open` ref rather than a
// local one, because the composable also closes itself (Escape) and an open
// carries a focus bump. The prop is pushed into the ref; every ref change is
// emitted, so a controlled host that echoes the emit stays in step.
watch(
  () => props.findOpen,
  (value) => {
    if (!props.find || value === undefined || value === findOpen.value) return
    if (value) openFind()
    else closeFind()
  },
  { immediate: true },
)
watch(findOpen, (value) => emit('update:findOpen', value))

// No `immediate`: the initial value is where the counter starts, not a request.
watch(
  () => props.findFocusTick,
  () => {
    if (props.find) openFind()
  },
)

// A different document is on screen: drop highlights, ranges and counts.
// `CSS.highlights` is a document-wide registry, so the clear must not rest on
// component identity — a host reusing one surface across notes hits this. In
// the edit modes the pane key holds `notePath`, so a switch mounts a new pane;
// find's editor-view watch reruns the query on the new view, and the re-read
// here catches the counts up once the switch settles.
watch(
  () => props.notePath,
  () => {
    // The viewer swaps its content without a mouseleave, so close a hovered link's card.
    onLinkHover(null)
    resetFindForDocument()
    invalidateEditFind()
  },
)

// The editor engine recounts its matches on every edit; the pane's
// `doc-change` mirrors them into the bar (user edits and external body writes
// alike). This is the same read for a note switch.
function invalidateEditFind(): void {
  if (mode.value !== 'read') void nextTick(invalidateFind)
}

// A fold adds or removes whole blocks, and the renderer emits `rendered` only
// for a source change — so find is told here, on the tick after the re-render
// is in the DOM. Identity watch: hosts replace the sets on toggle (a set
// mutated in place would need `deep`).
watch([() => props.foldedHeadings, () => props.foldedLists], () => {
  void nextTick(invalidateFind)
})

// The renderer's hovered-wikilink payload, feeding `MdHoverPreview`. The card
// self-gates on `provider.loadNote` too; the mount gate keeps the DOM clean.
// Cleared on a link click and whenever `mode` leaves `read` (see the mode watch).
const hover = ref<{ resolution: WikilinkTarget; el: HTMLElement } | null>(null)
const showHoverPreview = computed(() => props.hoverPreview && props.provider.loadNote !== undefined)

// ── Reading view ─────────────────────────────────────────────────────────

// The renderer's vault seam, delegating so a swapped provider is picked up.
provideNoteSource({
  resolveLink: (target, fromPath) => props.provider.resolveLink(target, fromPath),
  assetUrl: (target, fromPath) => props.provider.assetUrl(target, fromPath),
  // Absent `loadNote` = embeds resolve missing.
  loadNote: (path) => props.provider.loadNote?.(path) ?? Promise.resolve(null),
})

function onLinkClick(payload: { resolution: WikilinkTarget; event: MouseEvent }): void {
  // A followed link outlives its hover; the card must not trail into the next note.
  hover.value = null
  emit('open-link', payload.resolution, payload.event.metaKey || payload.event.ctrlKey)
}

function onRendered(payload: { tree: HastNode; outline: RenderedOutlineEntry[] }): void {
  // The renderer emits after its own `await nextTick()`, so the document is
  // committed to the DOM here — the timing find needs to rebuild its ranges.
  invalidateFind()
  emit('rendered', payload)
}

function onLinkHover(payload: { resolution: WikilinkTarget; el: HTMLElement } | null): void {
  hover.value = payload
  emit('link-hover', payload)
}

function onTaskToggle(payload: { line: number; checked: boolean }): void {
  emit('task-toggle', payload.line, payload.checked)
}

const readRedrawTick = ref(0)
let readRedrawQueued = false

// Coalesced to one bump per microtask: a provider that invalidates once per
// indexed file would otherwise drive a full parse and render of the whole
// body per event.
function scheduleReadRedraw(): void {
  if (readRedrawQueued) return
  readRedrawQueued = true
  void Promise.resolve().then(() => {
    readRedrawQueued = false
    readRedrawTick.value += 1
  })
}

const viewerProps = computed(() => ({
  body: props.modelValue,
  notePath: props.notePath,
  components: props.components,
  renderOptions: props.renderOptions,
  plugins: props.plugins,
  foldable: props.foldable,
  foldedHeadings: props.foldedHeadings,
  foldedLists: props.foldedLists,
  redrawTick: readRedrawTick.value,
}))
const viewerHandlers = {
  'link-click': onLinkClick,
  'link-hover': onLinkHover,
  'tag-click': (tag: string) => emit('tag-click', tag),
  'task-toggle': onTaskToggle,
  'fold-toggle': (payload: FoldTogglePayload) => emit('fold-toggle', payload),
  rendered: onRendered,
}

// ── Surface API ──────────────────────────────────────────────────────────

// Each of these has an edit-mode half the pane owns (it holds the engine
// calls) and a read-mode half here. `view` is the switch, and it is null both
// in read mode and before the editor chunk lands. `scrollToLine` and
// `setFindings` have no read-mode meaning; they stay no-ops there.

function focusSurface(): void {
  if (view.value) editorPane.value?.focus()
  else rootEl.value?.focus()
}

/**
 * Re-resolve the note against the provider: the pane rebuilds the editor's
 * decorations, read mode re-runs the renderer's pipeline.
 */
function redraw(): void {
  if (view.value) editorPane.value?.redraw()
  else scheduleReadRedraw()
}

function scrollToLine(line: number): void {
  if (view.value) editorPane.value?.scrollToLine(line)
}

function setFindings(findings: readonly MdFinding[]): void {
  if (view.value) editorPane.value?.setFindings(findings)
}

/** First match of `selector` under `root` that is not inside an embed. */
function outsideEmbed(root: HTMLElement, selector: string): HTMLElement | undefined {
  return [...root.querySelectorAll<HTMLElement>(selector)].find(
    (candidate) => !candidate.closest('.markdown-embed'),
  )
}

/**
 * Land the reader on a heading, in whichever mode is showing.
 *
 * Edit modes: the pane matches the entry against the live outline. Read mode:
 * the rendered element is found by `id` (a string argument is an id) or by
 * `[data-line]`, skipping embed subtrees — an embedded note carries ids and
 * `data-line`s of the embedded source, not this document's — then scrolled
 * within `findContainer` (or whatever ancestor actually overflows).
 */
function scrollToHeading(target: string | MdOutlineEntry): void {
  if (view.value) {
    editorPane.value?.scrollToHeading(target)
    return
  }
  const root = readingWrapEl.value
  if (!root) return
  const id = typeof target === 'string' ? target : target.id
  const line = typeof target === 'string' ? undefined : target.line
  const el =
    (id ? outsideEmbed(root, `[id="${CSS.escape(id)}"]`) : undefined) ??
    (line !== undefined ? outsideEmbed(root, `[data-line="${line}"]`) : undefined)
  if (!el) return
  const scroller = props.findContainer ?? rootEl.value
  if (scroller && scroller.scrollHeight > scroller.clientHeight) {
    scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top
  } else {
    // The surface does not own overflow here; let the browser walk up to the
    // ancestor that does.
    el.scrollIntoView({ block: 'start' })
  }
}

const api: MdSurfaceApi = {
  view,
  focus: focusSurface,
  cycleMode,
  redraw,
  scrollToLine,
  setFindings,
  scrollToHeading,
  mode,
}

function activate(): void {
  setActiveMarkdownSurface(api)
}

let unsubscribeInvalidate: (() => void) | undefined
onMounted(() => {
  activate()
  unsubscribeInvalidate = props.provider.onInvalidate?.(redraw)
})
// A swapped provider brings its own invalidation stream — move the
// subscription over; the unmount hook below still tears down the latest one.
watch(
  () => props.provider,
  (provider) => {
    unsubscribeInvalidate?.()
    unsubscribeInvalidate = provider.onInvalidate?.(redraw)
    // The keyed viewer remounts, so a hovered anchor is removed without a mouseleave.
    onLinkHover(null)
    redraw()
  },
)
onBeforeUnmount(() => {
  unsubscribeInvalidate?.()
  if (useActiveMarkdownSurface().value === api) setActiveMarkdownSurface(null)
  // Close the bar on the way out, from HERE rather than from the composable's
  // `onScopeDispose`. A host's `findOpen` model often outlives one surface (in
  // notes it is `useState`, so a shell command can reach it), and a scope's
  // teardown stops its effects BEFORE running its dispose callbacks — so the
  // composable's own `open.value = false` moves the ref with the emitting
  // watcher already dead, and the host is never told. Left set, the next
  // surface mounts with `findOpen` true, opens on the immediate watcher above,
  // and the bar takes focus from the note the reader just opened.
  if (findOpen.value) emit('update:findOpen', false)
})

defineExpose({
  view,
  focus: focusSurface,
  cycleMode,
  redraw,
  scrollToLine,
  setFindings,
  scrollToHeading,
})
</script>

<template>
  <!-- tabindex, so the surface itself can hold focus and hear the mode chord
       in read mode, where nothing inside is focusable. -->
  <div
    ref="rootEl"
    data-testid="md-surface"
    tabindex="0"
    @focusin="activate"
    @keydown="onRootKeydown"
  >
    <MdFrontmatterPanel v-if="showFrontmatter" :frontmatter="frontmatter" />
    <!-- Between chrome and content, and outside the reading wrapper: the bar
         is a zero-height sticky overlay, and a bar inside the search root
         would match its own query. -->
    <MdFindBar
      v-if="find && findOpen"
      v-model:query="findQuery"
      :total="findTotal"
      :index="findIndex"
      :capped="findCapped"
      :applied="findApplied"
      :pending="findPending"
      :folded-count="findFoldedCount"
      :focus-tick="findBarFocusTick"
      @next="findNext"
      @previous="findPrevious"
      @close="closeFind"
    />
    <div v-if="mode === 'read'" ref="readingWrapEl">
      <MdViewer :key="providerId(props.provider)" v-bind="viewerProps" v-on="viewerHandlers" />
    </div>
    <ClientOnly v-else>
      <!-- Shown until the pane reports a mounted view: covers the chunk fetch
           (see the header) and a chunk that never arrives, where there is no
           view and no error component. -->
      <div v-if="!view" class="md-editor-fallback" data-testid="md-editor-fallback">
        {{ fallbackText }}
      </div>
      <!-- Keyed on the tag dialect, the provider and the note path: each is
           fixed for a view's life, so a change takes a new one. -->
      <MdEditorPane
        :key="editorPaneKey"
        ref="editorPane"
        :model-value="modelValue"
        :mode="mode"
        :modes="modes"
        :readonly="readonly"
        :provider="provider"
        :note-path="notePath"
        :plugins="plugins"
        :omit="omit"
        :toolbar="toolbar"
        :vim="vim"
        :find="find"
        :bubble-menu="bubbleMenu"
        :link-popover="linkPopover"
        :table-menu="tableMenu"
        :table-editing="tableEditing"
        :table-controls="tableControls"
        :tag-dialect="renderOptions?.tagDialect"
        :cycle-chord="cycleChord"
        @update:model-value="emit('update:modelValue', $event)"
        @update:mode="mode = $event"
        @update:view="onPaneView"
        @update:forced="editorForced = $event"
        @update:editor-find="editorFind = $event"
        @ready="emit('ready', $event)"
        @outline="emit('outline', $event)"
        @save="emit('save')"
        @open-link="(resolution, newTab) => emit('open-link', resolution, newTab)"
        @cycle-mode="cycleMode"
        @open-find="openFind"
        @doc-change="invalidateFind"
      >
        <template v-if="$slots['toolbar-leading']" #toolbar-leading>
          <slot name="toolbar-leading" />
        </template>
        <template v-if="$slots['toolbar-trailing']" #toolbar-trailing>
          <slot name="toolbar-trailing" />
        </template>
      </MdEditorPane>
      <!-- The placeholder the server renders and the client shows until the
           editor chunk lands: the note's own text, monospace, at the editor's
           measure, so the pane holds its shape instead of collapsing.
           Rendering `MdViewer` here instead would put the whole
           unified/rehype parse of the body on the critical path of every
           edit-mode load.

           A `<div>`, not a `<pre>`: the HTML parser drops the first newline
           after a `<pre>` tag, and the client would then hydrate against text
           the server's markup no longer holds. -->
      <!-- The server's copy of the same placeholder: `ClientOnly` renders this
           slot, not the default one, until the app mounts. -->
      <template #fallback>
        <div class="md-editor-fallback" data-testid="md-editor-fallback">{{ fallbackText }}</div>
      </template>
    </ClientOnly>
    <MdHoverPreview
      v-if="showHoverPreview"
      :target="hover"
      :provider="provider"
      :render-options="renderOptions"
    />
  </div>
</template>
