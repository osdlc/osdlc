/**
 * Vue 3 wrapper: `useMarkdownEditor` mounts a CodeMirror editor into a host
 * element ref, keeps a doc ref and the editor state in two-way sync, and
 * follows a mode ref through `setMode`.
 *
 * Sync discipline: user edits write the doc ref (with a same-value guard so
 * the write-back never re-dispatches); external doc writes replace the
 * document only when the text actually differs, so there is no update loop.
 * Save debouncing is the app store's concern, not this wrapper's.
 */

import { EditorState, Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { vim } from '@replit/codemirror-vim'
import {
  getCurrentScope,
  onScopeDispose,
  type Ref,
  ref,
  shallowRef,
  type ShallowRef,
  watch,
  type WatchStopHandle,
} from 'vue'
import { anchorsListener, type EditorAnchors, readAnchors } from '../anchors.ts'
import {
  allCommands,
  type CommandState,
  commandStates as commandStatesOf,
  type EditorCommand,
  runCommand as runViewCommand,
} from '../commands/catalogue.ts'
import { markdownEditorExtensions, vimCompartment } from '../extensions.ts'
import { type MutableOptions, setOptions as setViewOptions } from '../options.ts'
import { insertAttachments as insertViewAttachments } from '../plugins/attachments.ts'
import {
  lineSeparatorCompartment,
  lineSeparatorFor,
  modeForced as modeForcedOf,
  setMode,
} from '../state.ts'
import type { EditorMode, MarkdownEditorOptions, OutlineEntry } from '../types.ts'
import { vimModeListener, type VimMode } from '../vim.ts'
import { OutlineTracker } from './outline-tracker.ts'

/**
 * What {@link useMarkdownEditor} takes: the refs it keeps in sync and the editor options.
 *
 * @experimental
 */
export interface UseMarkdownEditorOptions {
  /** Two-way synced document text. */
  doc: Ref<string>
  /** Followed via {@link setMode}; the wrapper never writes it back. */
  mode: Ref<EditorMode>
  options: MarkdownEditorOptions
}

/**
 * What {@link useMarkdownEditor} gives back: the view, commands and reactive editor state.
 *
 * @experimental
 */
export interface UseMarkdownEditorReturn {
  view: ShallowRef<EditorView | null>
  focus(): void
  /**
   * The current outline, as `outline`. In a host's own update listener, which
   * runs before the wrapper's, a long note's is only as far as it is parsed.
   */
  getOutline(): OutlineEntry[]
  /** 1-based line of the main selection head. */
  cursorLine: Ref<number>
  /** The compiled command catalogue; empty while unmounted. */
  commands: ShallowRef<readonly EditorCommand[]>
  /** Active/enabled per command id, refreshed on doc and selection changes. */
  commandStates: ShallowRef<Record<string, CommandState>>
  /** Overlay anchor context + rects, live via `anchorsListener`; null while unmounted. */
  anchors: ShallowRef<EditorAnchors | null>
  /** Run a catalogue command against the live view; false when unmounted. */
  runCommand(id: string, payload?: unknown): boolean
  /**
   * Document outline, refreshed on doc changes; empty while unmounted. A long
   * note's later headings follow a moment after the first ones.
   */
  outline: ShallowRef<OutlineEntry[]>
  /** Why the editor is pinned to source mode; null when it is not. */
  modeForced: Ref<'large-file' | null>
  /**
   * The active vim mode, when `options.vim` is on; null while unmounted or
   * when vim is off. Defaults to `'normal'` on mount or on a runtime
   * toggle-on (vim's own start state) rather than waiting for the first
   * `vim-mode-change` signal — see `vimModeListener`.
   */
  vimMode: ShallowRef<VimMode | null>
  /** Upload `files` and insert embeds at the cursor; no-op when unmounted. */
  insertAttachments(files: readonly File[]): void
  /** Patch runtime-mutable options; no-op when unmounted. */
  setOptions(patch: Partial<MutableOptions>): void
}

/**
 * Split on any separator (CodeMirror's DefaultSplit). Change specs and
 * `EditorState.create` resolve string input against the START state's
 * `lineSeparator` facet, so a pre-built `Text` is the only way to keep a
 * same-dispatch separator swap from mis-splitting the insert.
 */
function splitLines(text: string): Text {
  return Text.of(text.split(/\r\n?|\n/))
}

/**
 * Mount a CodeMirror editor into the element `host` points at, and keep it in
 * sync with `opts.doc` and `opts.mode`. Returns the view, the command catalogue
 * and its state, the outline, anchors and the other reactive editor state. The
 * editor is destroyed with the calling scope.
 */
export function useMarkdownEditor(
  host: Ref<HTMLElement | null>,
  opts: UseMarkdownEditorOptions,
): UseMarkdownEditorReturn {
  const view: ShallowRef<EditorView | null> = shallowRef(null)
  const cursorLine = ref(1)
  const commands: ShallowRef<readonly EditorCommand[]> = shallowRef([])
  // A fresh object per refresh keeps this shallow-ref-reactive without a deep
  // reactive proxy over every command state.
  const commandStates: ShallowRef<Record<string, CommandState>> = shallowRef({})
  const anchors: ShallowRef<EditorAnchors | null> = shallowRef(null)
  const outline: ShallowRef<OutlineEntry[]> = shallowRef([])
  const modeForced: Ref<'large-file' | null> = ref(null)
  const vimMode: ShallowRef<VimMode | null> = shallowRef(null)
  /** Torn down and reattached per `create()`/`destroy()`, unlike a CM extension. */
  let stopVimMode: (() => void) | null = null
  const outlineTracker = new OutlineTracker((entries) => {
    outline.value = entries
  })
  const stops: WatchStopHandle[] = []

  /**
   * Hand `set` the live state, if the editor is still there. A sync watcher on
   * one of the refs may change or close the view between two of these.
   */
  function withState(set: (state: EditorState) => void): void {
    if (view.value) set(view.value.state)
  }

  const updateListener = EditorView.updateListener.of((update) => {
    // Read before `doc` is written, since a sync watcher on that may call
    // `getOutline`, and stored after, so one on `outline` sees the new `doc`.
    const outlined = view.value !== null && outlineTracker.update(update)
    if (update.docChanged) {
      // The view's own state: a host listener that ran earlier may have
      // dispatched, and this update is then older than the text on screen.
      const text = update.view.state.sliceDoc()
      if (text !== opts.doc.value) opts.doc.value = text
    }
    if (outlined) {
      withState((state) => {
        outline.value = outlineTracker.outlineOf(state)
      })
    }
    if (update.selectionSet || update.docChanged) {
      withState((state) => {
        cursorLine.value = state.doc.lineAt(state.selection.main.head).number
      })
      withState((state) => {
        commandStates.value = commandStatesOf(state)
      })
    }
    // Cheap derived read; also catches reconfigures (e.g. a separator swap).
    withState((state) => {
      modeForced.value = modeForcedOf(state)
    })
  })

  /**
   * Attach vim-mode tracking to `current`: seed `vimMode` at vim's own start
   * state (see the field's doc on `UseMarkdownEditorReturn`) and subscribe
   * via `vimModeListener`.
   */
  function attachVim(current: EditorView): void {
    vimMode.value = 'normal'
    stopVimMode = vimModeListener(current, (mode) => {
      vimMode.value = mode
    })
  }

  function detachVim(): void {
    stopVimMode?.()
    stopVimMode = null
    vimMode.value = null
  }

  function create(el: HTMLElement): void {
    const state = EditorState.create({
      // Pre-split (see splitLines) so a mixed-separator body can never embed
      // a stray `\r`/`\n` inside a line.
      doc: splitLines(opts.doc.value),
      extensions: [
        markdownEditorExtensions({
          ...opts.options,
          mode: opts.mode.value,
          lineSeparator: lineSeparatorFor(opts.doc.value),
        }),
        updateListener,
        anchorsListener((next) => {
          // Runs after `updateListener`, whose watchers may have closed the view.
          if (view.value) anchors.value = next
        }),
      ],
    })
    const created = new EditorView({ state, parent: el })
    outlineTracker.start(state)
    view.value = created
    // The listener only fires on updates; seed the refs directly.
    withState((live) => {
      cursorLine.value = live.doc.lineAt(live.selection.main.head).number
    })
    withState((live) => {
      commands.value = allCommands(live)
    })
    withState((live) => {
      commandStates.value = commandStatesOf(live)
    })
    withState((live) => {
      outline.value = outlineTracker.outlineOf(live)
    })
    withState((live) => {
      modeForced.value = modeForcedOf(live)
    })
    if (view.value === created) anchors.value = readAnchors(created)
    if (opts.options.vim && view.value === created) attachVim(created)
  }

  function destroy(): void {
    outlineTracker.stop()
    view.value?.destroy()
    view.value = null
    commands.value = []
    commandStates.value = {}
    anchors.value = null
    outline.value = []
    modeForced.value = null
    detachVim()
  }

  stops.push(
    watch(
      host,
      (el) => {
        destroy()
        if (el) create(el)
      },
      { immediate: true },
    ),
  )

  stops.push(
    watch(opts.doc, (text) => {
      const current = view.value
      if (!current) return
      if (text === current.state.sliceDoc()) return
      const separator = lineSeparatorFor(text)
      current.dispatch({
        // `to` is `doc.length`, not the string's length: CodeMirror counts
        // every line break as length 1, so a CRLF doc's text is longer.
        // The insert is pre-split because a string would be split by the OLD
        // state's separator, corrupting a separator-swapping write.
        changes: { from: 0, to: current.state.doc.length, insert: splitLines(text) },
        ...(separator !== current.state.lineBreak
          ? {
              effects: lineSeparatorCompartment.reconfigure(
                EditorState.lineSeparator.of(separator),
              ),
            }
          : {}),
      })
    }),
  )

  stops.push(
    watch(opts.mode, (mode) => {
      const current = view.value
      // No effective-mode pre-check: while the large-file guard holds, a
      // switch to source is already effective but still has to be stored.
      if (!current) return
      setMode(current, mode)
    }),
  )

  // `vim` is not part of `MutableOptions`: it swaps a whole extension in and
  // out (plus the mode-tracking listener), unlike a plain facet value.
  stops.push(
    watch(
      () => opts.options.vim,
      (next) => {
        const current = view.value
        if (!current) return
        current.dispatch({ effects: vimCompartment.reconfigure(next ? [vim()] : []) })
        if (next) attachVim(current)
        else detachVim()
      },
    ),
  )

  if (getCurrentScope()) {
    onScopeDispose(() => {
      for (const stop of stops) stop()
      destroy()
    })
  }

  return {
    view,
    focus: () => view.value?.focus(),
    getOutline: () => (view.value ? outlineTracker.outlineOf(view.value.state) : []),
    cursorLine,
    commands,
    commandStates,
    anchors,
    runCommand: (id, payload) => (view.value ? runViewCommand(view.value, id, payload) : false),
    outline,
    modeForced,
    vimMode,
    insertAttachments: (files) => {
      if (view.value) insertViewAttachments(view.value, files)
    },
    setOptions: (patch) => {
      if (view.value) setViewOptions(view.value, patch)
    },
  }
}

export type { EditorMode, LineSeparator, MarkdownEditorOptions, OutlineEntry } from '../types.ts'
export type { VimMode } from '../vim.ts'
// The app layer types against this entry alone — no @codemirror/* dependency.
export type { Extension } from '@codemirror/state'
export type { EditorView } from '@codemirror/view'
export type { AnchorContext, EditorAnchors, AnchorRect } from '../anchors.ts'
export type { CommandGroup, CommandState, EditorCommand } from '../commands/catalogue.ts'
export type { MutableOptions } from '../options.ts'
