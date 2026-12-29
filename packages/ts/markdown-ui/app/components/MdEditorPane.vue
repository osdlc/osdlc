<script setup lang="ts">
// @experimental
// `MdEditorPane` — internal to `MdSurface`, loaded as its edit-mode chunk.
// Everything that needs a CodeMirror value lives here: the editor mount, the
// toolbar and overlay chrome, the command and anchors windows, the attachment
// picker, and the engine calls behind the surface's edit-mode API. The
// surface reaches this file only through `defineAsyncComponent`, so a read
// mode render never loads the editor.
import type { EditorView } from '@codemirror/view'
import {
  activeCellEditor,
  clearNoteSearch,
  defineEditorPlugin,
  noteSearchStatus,
  requestRedraw,
  runCommand,
  scrollLineToTop,
  setNoteFindings,
  setNoteSearch,
  stepNoteSearch,
} from '@osdlc/markdown-editor'
import type {
  EditorMode,
  LinkResolution,
  MarkdownEditorOptions,
  OutlineEntry,
} from '@osdlc/markdown-editor'
import { toCodeMirrorKey } from '@osdlc/markdown-editor'
import { useMarkdownEditor } from '@osdlc/markdown-editor/vue'
import type { MermaidTheme } from '@osdlc/markdown-render'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useMarkdownAnchors } from '../composables/useMarkdownAnchors'
import { useMarkdownCommands } from '../composables/useMarkdownCommands'
import { useMarkdownEditorSync } from '../composables/useMarkdownEditorSync'
import type { EditorFindAdapter } from '../composables/useMarkdownFind'
import {
  mdEditorPlugins,
  mdMergePlugins,
  useMarkdownPlugins,
} from '../composables/useMarkdownPlugins'
import { mdRenderIcon } from '../utils/mdIcons'
import type { MdOutlineEntry } from '../utils/mdOutlineTypes'
import { MD_TOOLBAR_DEFAULT_LAYOUT, type MdToolbarGroup } from '../utils/mdToolbarLayout'
import type {
  MarkdownPlugin,
  MarkdownProvider,
  MdEditorPaneApi,
  MdFinding,
  MdMode,
} from '../utils/mdTypes'
import MdBubbleMenu from './MdBubbleMenu.vue'
import MdLinkPopover from './MdLinkPopover.vue'
import MdTableMenu from './MdTableMenu.vue'
import MdToolbar from './MdToolbar.vue'

// Props mirror the surface's, already defaulted there; see `MdSurface` for
// what each means.
const props = defineProps<{
  modelValue: string
  /** The surface's mode. Only `live`/`source` reach the engine; `read` is ignored. */
  mode: MdMode
  modes?: MdMode[]
  readonly?: boolean
  provider: MarkdownProvider
  notePath?: string
  plugins?: MarkdownPlugin[]
  omit?: string[]
  toolbar: boolean | 'fixed'
  /** See the vim prop on MdSurface in app/components/MdSurface.vue. */
  vim?: boolean
  /** Whether the surface's find is on; gates the engine's find chord. */
  find: boolean
  bubbleMenu: boolean
  linkPopover: boolean
  tableMenu: boolean
  tableEditing: 'source' | 'cell'
  tableControls: boolean
  /** The live-preview tag rule; the surface passes its render options' `tagDialect`. */
  tagDialect?: MarkdownEditorOptions['tagDialect']
  /** The mode-cycle chord bound inside the editor; `false` binds nothing. */
  cycleChord: string | false
}>()

const emit = defineEmits<{
  'update:modelValue': [body: string]
  /** From the toolbar's mode toggle. */
  'update:mode': [mode: MdMode]
  /** The mounted view, `null` when it is destroyed. Emitted synchronously. */
  'update:view': [view: EditorView | null]
  /** The engine's search functions for the surface's `useMarkdownFind`. */
  'update:editorFind': [adapter: EditorFindAdapter]
  ready: [view: EditorView]
  outline: [entries: OutlineEntry[]]
  save: []
  'open-link': [resolution: LinkResolution, newTab: boolean]
  /** The cycle chord fired inside the editor. */
  'cycle-mode': []
  /** The find chord fired inside the editor; the bar is the surface's. */
  'open-find': []
  /**
   * The editor's document changed (a user edit or an external write), after
   * the engine has applied it. Find re-reads its counts on this.
   */
  'doc-change': []
  /**
   * Whether the engine has pinned this editor to source (a large file), so
   * `live` is refused. The surface's mode cycle steps from that.
   */
  'update:forced': [forced: boolean]
}>()

// The surface's `useMarkdownFind` has no engine imports (it must stay in the
// read-mode graph), so the search functions go up from here. Static, so one
// emit in setup — before the view exists — is enough.
const EDITOR_FIND: EditorFindAdapter = {
  set: setNoteSearch,
  step: stepNoteSearch,
  status: noteSearchStatus,
  clear: clearNoteSearch,
}
emit('update:editorFind', EDITOR_FIND)

// ── Mode ─────────────────────────────────────────────────────────────────

// The engine's two-state mode, following `mode` while it names an edit mode.
// Untouched on `read` — this pane is unmounting then anyway.
const editorMode = ref<EditorMode>(props.mode === 'source' ? 'source' : 'live')
watch(
  () => props.mode,
  (value) => {
    if (value !== 'read') editorMode.value = value
  },
)

// Editor half of the mode-cycle chord (the surface's root handler is the read
// half). The chrome OWNS the binding: the engine's `editor.toggle-mode` ships
// unbound, and the two-state engine mode knows nothing of `read`. Built per
// editor creation (see `options.plugins`) so a custom chord reaches the keymap.
const modeCyclePlugin = (chord: string) =>
  defineEditorPlugin({
    id: 'markdown-ui.mode-cycle',
    keymap: [
      {
        key: toCodeMirrorKey(chord),
        run: () => {
          emit('cycle-mode')
          return true
        },
      },
    ],
  })

// ── Attachments ──────────────────────────────────────────────────────────

// The one hidden file input: `insert.attachment` run without a payload
// (toolbar row, `/attachment`, palette) asks the engine's `onPickAttachment`
// to open it, and the picked files go back through `runCommand` as the
// payload — the engine saves each via `provider.saveAttachment(file,
// notePath)` and inserts the `![[target]]`.
const attachmentInput = ref<HTMLInputElement | null>(null)

/** Stable identity: the engine reads `onFind` once per editor creation. */
const requestFind = (): void => emit('open-find')

function openAttachmentPicker(): void {
  attachmentInput.value?.click()
}

function onAttachmentFiles(event: Event): void {
  const input = event.target as HTMLInputElement
  const files = input.files ? [...input.files] : []
  input.value = ''
  const current = view.value
  if (!current || files.length === 0) return
  runCommand(current, 'insert.attachment', files)
}

// ── Editor ───────────────────────────────────────────────────────────────

const model = computed<string>({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value),
})
const { text } = useMarkdownEditorSync(model)

const environment = useMarkdownPlugins()

// Mermaid paints its own palette instead of reading `--ds-*` tokens, so dark
// mode has to be handed to it. `MdMermaidBlock` does that for the reading
// view; this is the edit modes' half — seeded into a fresh editor by the
// getter below, and pushed into a running one by the `setOptions` watch.
// Without it the same diagram is themed in read mode and unthemed in live.
const { isDark } = useDsTheme()
const mermaidTheme = computed<MermaidTheme>(() => (isDark.value ? 'dark' : 'default'))

const allPlugins = computed<MarkdownPlugin[]>(() =>
  mdMergePlugins(environment.value, props.plugins),
)

// Getters, because `useMarkdownEditor` spreads this object once per editor
// creation: each (re)mount reads the props and plugin environment of that
// moment instead of the setup-time snapshot. Only `mermaidTheme`,
// `tableEditing`, `tableControls` and `vim` are followed live on the running
// editor (the watches below, and the engine's own `vim` watch). Everything
// else waits for the next editor creation: a switch to read mode and back, or
// a remount. `MdSurface` keys this pane on the provider and `notePath` for
// that reason, so a swapped provider or a different note gets an editor that
// resolves against them.
const options: MarkdownEditorOptions = {
  get provider() {
    return props.provider
  },
  get notePath() {
    return props.notePath
  },
  get readOnly() {
    return props.readonly
  },
  get plugins() {
    const merged = mdEditorPlugins(allPlugins.value)
    const chord = props.cycleChord
    return chord === false ? merged : [...merged, modeCyclePlugin(chord)]
  },
  get omit() {
    return props.omit
  },
  get vim() {
    return props.vim
  },
  get mermaidTheme() {
    return mermaidTheme.value
  },
  get tableEditing() {
    return props.tableEditing
  },
  get tableControls() {
    return props.tableControls
  },
  get tagDialect() {
    return props.tagDialect
  },
  // Present only while the provider can persist a file, so the engine's
  // `insert.attachment` enabled state tracks `saveAttachment` presence.
  get onPickAttachment() {
    return props.provider.saveAttachment ? openAttachmentPicker : undefined
  },
  // Present only while `find` is on: the engine binds the find chord to this
  // and otherwise keeps its stock search. The bar itself belongs to the
  // surface — find spans read mode too — so this hands the chord back up.
  get onFind() {
    return props.find ? requestFind : undefined
  },
  onSave: () => emit('save'),
  onOpenLink: (resolution, newTab) => emit('open-link', resolution, newTab),
  renderIcon: mdRenderIcon,
}

const host = ref<HTMLElement | null>(null)
const {
  view,
  focus: focusEditor,
  getOutline,
  outline,
  setOptions: setEditorOptions,
  anchors: engineAnchors,
  vimMode,
  modeForced,
} = useMarkdownEditor(host, {
  doc: text,
  mode: editorMode,
  options,
})

// `mermaidTheme` is a runtime-mutable option, so a theme toggle reaches a
// mounted editor without rebuilding it. `setOptions` is a no-op while
// unmounted — the next mount picks the current value up from the getter. It
// redraws every decoration layer, not just mermaid's; that is one rebuild per
// toggle, and the editor exposes no narrower signal.
watch(mermaidTheme, (theme) => setEditorOptions({ mermaidTheme: theme }))
// Runtime-mutable too; a switch to `'source'` closes an open cell editor.
watch(
  () => props.tableEditing,
  (tableEditing) => setEditorOptions({ tableEditing }),
)
watch(
  () => props.tableControls,
  (tableControls) => setEditorOptions({ tableControls }),
)

// Sync, so a view swap reaches the surface's mirror in the same tick.
watch(view, (value) => emit('update:view', value), { flush: 'sync' })

// Unmount needs its own emit: the engine nulls `view` from `onScopeDispose`,
// by which point every watcher in this scope — sync ones included — is already
// stopped, so the watch above never fires on the way out. Without this the
// surface's mirror (and `MdSurfaceApi.view`, and find's `editorView`) would
// keep a destroyed EditorView after a switch to read mode.
onBeforeUnmount(() => emit('update:view', null))

watch(view, (value) => {
  if (!value) return
  emit('ready', value)
})

// Set on mount, on every doc change, and once more when the rest of a long note
// is parsed. Registered after the watch above, so `ready` comes first.
watch(outline, (entries) => {
  if (view.value) emit('outline', entries)
})

// Doc change in the edit modes; `text` moves on user edits and external
// `modelValue` writes alike. Registered after `useMarkdownEditor`'s own `doc`
// watch, so an external write is already in the view when this runs.
watch(text, () => {
  if (view.value) emit('doc-change')
})

// The mode the editor is really in. The engine pins a large document to
// source (`modeForced`) and refuses `live`, so chrome that follows `mode` —
// the bubble strip's live-only rule, the toolbar's toggle — reads this.
const effectiveMode = computed<MdMode>(() =>
  modeForced.value && props.mode !== 'read' ? 'source' : props.mode,
)
const modeDisabled = computed<Partial<Record<MdMode, string>>>(() =>
  modeForced.value === 'large-file' ? { live: 'Too large for live preview' } : {},
)
watch(
  () => modeForced.value !== null,
  (forced) => emit('update:forced', forced),
  { immediate: true },
)

// ── Chrome (toolbar, overlays) ───────────────────────────────────────────

// The ONE command window over the engine catalogue (plugin `commands` are
// already in it via `mdEditorPlugins`); the toolbar, bubble, insert, and
// table menus all read it.
const { commands, states, run: runInWindow } = useMarkdownCommands(view)
// A successful dispatch hands focus back to the editor: menu rows leave it on
// the popover trigger, and the engine's commands never refocus themselves. An
// open cell editor takes it, since focusing the outer view would close it.
function run(id: string): boolean {
  const ran = runInWindow(id)
  if (!ran) return ran
  const cell = view.value && activeCellEditor(view.value)
  if (cell) cell.focus()
  else focusEditor()
  return ran
}

// Default layout plus plugin-appended groups; the toolbar prunes per render.
const toolbarLayout = computed<readonly MdToolbarGroup[]>(() => {
  const extra = allPlugins.value.flatMap((plugin) => plugin.toolbar ?? [])
  return extra.length > 0 ? [...MD_TOOLBAR_DEFAULT_LAYOUT, ...extra] : MD_TOOLBAR_DEFAULT_LAYOUT
})

// The engine wrapper's anchors, re-read on scroll/resize; the three overlays
// share it by prop. Nulls with the view.
const anchors = useMarkdownAnchors(view, engineAnchors)

// ── Edit-mode half of the surface API ────────────────────────────────────

function redraw(): void {
  const current = view.value
  if (current) requestRedraw(current)
}

function scrollToLine(line: number): void {
  const current = view.value
  if (current) scrollLineToTop(current, line)
}

function setFindings(findings: readonly MdFinding[]): void {
  const current = view.value
  if (current) setNoteFindings(current, findings)
}

/**
 * An entry with a `line` goes straight there; a string (or a lineless entry)
 * is matched against the live outline by text.
 */
function scrollToHeading(target: string | MdOutlineEntry): void {
  const current = view.value
  if (!current) return
  const entry = typeof target === 'string' ? null : target
  if (entry?.line !== undefined) {
    scrollLineToTop(current, entry.line)
    return
  }
  const wanted = (typeof target === 'string' ? target : target.text).trim().toLowerCase()
  const match = getOutline().find((candidate) => candidate.text.trim().toLowerCase() === wanted)
  if (match) scrollLineToTop(current, match.line)
}

const api: MdEditorPaneApi = {
  focus: focusEditor,
  redraw,
  scrollToLine,
  setFindings,
  scrollToHeading,
}
defineExpose(api)
</script>

<template>
  <MdToolbar
    v-if="toolbar !== false"
    :class="toolbar === 'fixed' ? 'sticky top-0 z-10' : ''"
    :layout="toolbarLayout"
    :commands="commands"
    :states="states"
    :run="run"
    :provider="provider"
    :mode="effectiveMode"
    :modes="modes"
    :mode-disabled="modeDisabled"
    @update:mode="emit('update:mode', $event)"
  >
    <template v-if="$slots['toolbar-leading']" #leading>
      <slot name="toolbar-leading" />
    </template>
    <template v-if="$slots['toolbar-trailing']" #trailing>
      <slot name="toolbar-trailing" />
    </template>
  </MdToolbar>
  <div ref="host" data-testid="md-editor" class="md-editor" />
  <!-- The active vim mode: present only while `vim` is on, absent the
       instant it is off — there is no vim state to show then, not an empty
       indicator. -->
  <div
    v-if="vim && vimMode"
    class="flex h-5 shrink-0 items-center justify-end border-t border-(--ds-border) bg-(--ds-bg-elevated) px-2 text-[10px] font-medium tracking-wide text-(--ds-text-secondary) uppercase"
    data-testid="md-vim-status"
  >
    {{ vimMode }}
  </div>
  <input
    ref="attachmentInput"
    type="file"
    multiple
    class="hidden"
    aria-hidden="true"
    tabindex="-1"
    data-testid="md-attachment-input"
    @change="onAttachmentFiles"
  />
  <!-- Overlay chrome, fed by the one `useMarkdownAnchors` window. The bubble
       menu additionally hides itself in source mode (its rule), including the
       source mode the engine forces on a large file. -->
  <MdBubbleMenu
    v-if="bubbleMenu"
    :anchors="anchors"
    :mode="effectiveMode"
    :commands="commands"
    :states="states"
    :run="run"
  />
  <MdLinkPopover
    v-if="linkPopover"
    :anchors="anchors"
    :view="view"
    :provider="provider"
    :note-path="notePath"
    :readonly="readonly"
    @open-link="(resolution, newTab) => emit('open-link', resolution, newTab)"
  />
  <MdTableMenu
    v-if="tableMenu"
    :anchors="anchors"
    :commands="commands"
    :states="states"
    :run="run"
  />
</template>
