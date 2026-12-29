<script setup lang="ts">
/**
 * One CodeMirror 6 editor over a file's text.
 *
 * The view is built in `onMounted` and never rebuilt. What can change
 * afterwards moves through a `Compartment` (the language, the read-only pair,
 * the label, vim mode and the host's own extensions), because rebuilding the
 * state would drop the selection, the scroll position and the undo history on
 * every prop change. `gutter` is read once, at mount. The scroller's attributes
 * (tabindex, role, aria-label) follow `readOnly`, `maxHeight` and `label`: no
 * facet exists for them, so `applyScrollerAttributes` sets them on the DOM.
 *
 * The grammar loads asynchronously, so the first paint is plain text and the
 * colours arrive after it. `token` guards that: a load that resolves after the
 * path moved on writes nothing.
 */
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from '@codemirror/language'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state'
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

import {
  codeContentSyncAnnotation,
  codeEmitsContentChange,
  codeLabelExtension,
  codeReadOnlyExtension,
  codeSaveKeymap,
} from '../editing.ts'
import { fileTextField, fileTextOf, openFileText } from '../fileText.ts'
import { codeHiddenCharacters } from '../hiddenCharacters.ts'
import { codeLanguageForPath, loadCodeLanguage, type CodeLanguageId } from '../languages.ts'
import { codeSurfaceTheme } from '../theme.ts'
import { codeVimExtension } from '../vim.ts'

const props = withDefaults(
  defineProps<{
    /** The file's text. A new value replaces the document and starts a new undo history. */
    content: string
    /** The accessible name of the editor: the file's path or name. */
    label: string
    /**
     * The file's path. It picks the grammar when `language` is unset. A new path is a new file:
     * the surface shows `content` again and starts a new undo history.
     */
    path?: string | undefined
    /** Overrides the path's grammar. `plain` forces no highlighting. */
    language?: CodeLanguageId | null | undefined
    /** Blocks every edit: no typing, no paste, no undo of one. */
    readOnly?: boolean
    /**
     * Your own CodeMirror extensions, ahead of the surface's. They win ties at the default
     * precedence. The save key is `Prec.high`: to take `Mod-s`, wrap yours in `Prec.high` too.
     * No keymap goes ahead of `vim`. Pass a stable array: a new one replaces the old extensions and
     * drops their state. Leave out `history()`, `EditorState.lineSeparator` and
     * `highlightSpecialChars` with options: the surface handles undo, line breaks and hidden
     * characters itself.
     */
    extensions?: readonly Extension[] | undefined
    /** The line-number and fold gutters. Read once, at mount. */
    gutter?: boolean
    /**
     * Vim keys, through `@replit/codemirror-vim`. `:w` emits `save`. Vim sees each key before any
     * keymap, yours included.
     */
    vim?: boolean
    /**
     * A CSS length. The surface grows to it, then scrolls inside itself. Unset, it has no limit
     * of its own.
     */
    maxHeight?: string | undefined
  }>(),
  {
    path: '',
    language: null,
    readOnly: true,
    extensions: () => [],
    gutter: true,
    vim: false,
    maxHeight: undefined,
  },
)

const emit = defineEmits<{
  /** `Mod-s` was pressed, or vim's `:w` run. Carries the current text. */
  save: [value: string]
  /** The user edited the document. A new `content` from the host does not emit. */
  'update:content': [value: string]
}>()

const host = ref<HTMLDivElement | null>(null)
/** Not a `ref`: Vue would put a reactive proxy in front of CodeMirror's own state. */
let view: EditorView | null = null

const languageSlot = new Compartment()
const readOnlySlot = new Compartment()
const hostSlot = new Compartment()
const vimSlot = new Compartment()
const labelSlot = new Compartment()
const historySlot = new Compartment()

/**
 * An editable surface that scrolls itself (`maxHeight` set) needs a focusable
 * scroll region, or axe's `scrollable-region-focusable` fails. Any other
 * surface keeps CodeMirror's own `tabindex="-1"` on its scroller: a read-only
 * one already takes focus on its content (`codeReadOnlyExtension`), and an
 * editable one has its `contenteditable` content as its tab stop.
 */
function applyScrollerAttributes(): void {
  const scroller = view?.scrollDOM
  if (!scroller) return
  if (props.readOnly || !props.maxHeight) {
    // CodeMirror sets tabindex -1 itself, so Firefox does not make the scroller
    // keyboard-focusable; removing it would add a second tab stop there.
    scroller.setAttribute('tabindex', '-1')
    scroller.removeAttribute('role')
    scroller.removeAttribute('aria-label')
    return
  }
  scroller.setAttribute('tabindex', '0')
  scroller.setAttribute('role', 'region')
  scroller.setAttribute('aria-label', props.label)
}

/** Guards the async grammar load against a path that moved on. */
let token = 0

/**
 * Load the grammar for the current path, or the explicit language, and swap it
 * in. A grammar that fails to download leaves plain text and a console warning.
 */
async function applyLanguage(): Promise<void> {
  token += 1
  const mine = token
  const id = props.language ?? codeLanguageForPath(props.path)
  const extension = await loadCodeLanguage(id).catch((error: unknown): Extension => {
    // oxlint-disable-next-line no-console
    console.warn(`CodeSurface: the ${id} grammar did not load, so the text has no colours.`, error)
    return []
  })
  if (mine !== token || !view) return
  view.dispatch({ effects: languageSlot.reconfigure(extension) })
}

onMounted(() => {
  if (!host.value) return

  view = new EditorView({
    parent: host.value,
    state: EditorState.create({
      doc: props.content,
      extensions: [
        // First, so the host wins ties. Vim is `Prec.high`: it sees each key before any keymap.
        hostSlot.of(props.extensions),
        vimSlot.of(codeVimExtension(props.vim)),
        // Prec.high lets this key beat the keymaps below it and an unwrapped host one.
        Prec.high(
          codeSaveKeymap(
            (value) => emit('save', value),
            (target) => fileTextOf(target.state),
          ),
        ),
        fileTextField.init(() => openFileText(props.content)),
        languageSlot.of([]),
        readOnlySlot.of(codeReadOnlyExtension(props.readOnly)),
        labelSlot.of(codeLabelExtension(props.label)),
        props.gutter ? [lineNumbers(), highlightActiveLineGutter(), foldGutter()] : [],
        codeHiddenCharacters(),
        historySlot.of(history()),
        drawSelection(),
        rectangularSelection(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        bracketMatching(),
        indentOnInput(),
        EditorView.lineWrapping,
        keymap.of([
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
          ...foldKeymap,
          indentWithTab,
        ]),
        codeSurfaceTheme,
        EditorView.updateListener.of((update) => {
          if (!update.transactions.some(codeEmitsContentChange)) return
          emit('update:content', fileTextOf(update.view.state))
        }),
      ],
    }),
  })

  applyScrollerAttributes()
  void applyLanguage()
})

onBeforeUnmount(() => {
  view?.destroy()
  view = null
})

/**
 * Take the undo history out and put a new one in. An undo across two files
 * would bring the first one's text into the second.
 */
function resetHistory(): void {
  view?.dispatch({ effects: historySlot.reconfigure([]) })
  view?.dispatch({ effects: historySlot.reconfigure(history()) })
}

// A new path is a new file, even when both hold the same text: the surface shows
// `content` again and forgets the last file's edits. With a `v-model`,
// `update:content` echoes back through here, and replacing a document with
// itself would reset the selection on every keystroke.
watch([() => props.content, () => props.path], ([next, path], [, lastPath]) => {
  if (!view) return
  const changed = next !== fileTextOf(view.state)
  if (!changed && path === lastPath) return
  view.dispatch({
    changes: changed ? { from: 0, to: view.state.doc.length, insert: next } : [],
    // Sent for the same text too, so that the last file's kind of line break goes.
    annotations: codeContentSyncAnnotation.of(next),
    // A host's transaction filter is for edits, and must not change the file it opens.
    filter: false,
  })
  resetHistory()
})

watch([() => props.path, () => props.language], () => void applyLanguage())

watch(
  () => props.readOnly,
  (next) => {
    view?.dispatch({ effects: readOnlySlot.reconfigure(codeReadOnlyExtension(next)) })
    applyScrollerAttributes()
  },
)

watch(
  () => props.label,
  (next) => {
    view?.dispatch({ effects: labelSlot.reconfigure(codeLabelExtension(next)) })
    applyScrollerAttributes()
  },
)

watch(() => props.maxHeight, applyScrollerAttributes)

watch(
  () => props.extensions,
  (next) => view?.dispatch({ effects: hostSlot.reconfigure(next) }),
)

watch(
  () => props.vim,
  (next) => view?.dispatch({ effects: vimSlot.reconfigure(codeVimExtension(next)) }),
)
</script>

<template>
  <div ref="host" class="code-surface" :style="maxHeight ? { maxHeight } : undefined" />
</template>

<style>
/* The frame around the editor. The CodeMirror theme leaves its own background
   transparent, so the surface it sits on is this element's. `:where` gives its
   look no specificity, so any class a host passes restyles it. */
:where(.code-surface) {
  min-height: 0;
  border: 1px solid var(--ds-border, color-mix(in srgb, currentColor 20%, transparent));
  border-radius: var(--ds-radius-surface, 6px);
  background: var(--ds-bg-surface, transparent);
  font-size: 12px;
}

/* What makes `maxHeight` scroll inside the frame. */
.code-surface {
  display: flex;
  overflow: hidden;
}

.code-surface > .cm-editor {
  width: 100%;
  max-height: 100%;
}

.code-surface > .cm-editor > .cm-scroller {
  overflow: auto;
}
</style>
