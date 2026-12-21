/**
 * Editor-wide state plumbing: the mode facet (behind a compartment so
 * {@link setMode} can reconfigure without rebuilding the editor), the
 * line-separator compartment and its {@link lineSeparatorFor} detector, the
 * options facet every extension reads its injected callbacks from, the
 * large-file guard ({@link docBytesField}/{@link modeForced}), and the
 * redraw ({@link requestRedraw}) and scroll ({@link scrollLineToTop}) helpers.
 */

import {
  Compartment,
  EditorState,
  Facet,
  StateEffect,
  StateField,
  type Text,
} from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { DEFAULT_SOURCE_MODE_THRESHOLD, utf8ByteLength } from './limits.ts'
import type { EditorMode, LineSeparator, MarkdownEditorOptions } from './types.ts'

/** Current editor mode. Read via {@link getMode}; written via {@link setMode}. */
export const modeFacet = Facet.define<EditorMode, EditorMode>({
  combine: (values) => values[0] ?? 'live',
})

/**
 * The compartment the mode facet lives in. Module-level on purpose:
 * compartments are resolved per-state, so one instance serves any number of
 * editors and lets {@link setMode} be a free function.
 */
export const modeCompartment = new Compartment()

/**
 * The compartment `EditorState.lineSeparator` lives in. Module-level for the
 * same reason as {@link modeCompartment}. Internal: public callers go through
 * {@link setLineSeparator}.
 */
export const lineSeparatorCompartment = new Compartment()

/**
 * CRLF when the first line break in `doc` is `\r\n`; LF otherwise (also for a single-line doc).
 *
 * @experimental
 */
export function lineSeparatorFor(doc: string): LineSeparator {
  const i = doc.indexOf('\n')
  return i > 0 && doc[i - 1] === '\r' ? '\r\n' : '\n'
}

/** The injected {@link MarkdownEditorOptions}; `null` when none installed. */
export const optionsFacet = Facet.define<MarkdownEditorOptions, MarkdownEditorOptions | null>({
  combine: (values) => values[0] ?? null,
})

/**
 * The editor's effective mode: `'source'` whenever the large-file guard is
 * active ({@link modeForced}), the mode facet's value otherwise.
 *
 * The force is derived at read time, never stored: a doc that grows past the
 * threshold flips to source on the very transaction that crossed it, and
 * shrinking back below restores the configured facet mode.
 *
 * @experimental
 */
export function getMode(state: EditorState): EditorMode {
  return modeForced(state) !== null ? 'source' : state.facet(modeFacet)
}

/**
 * Switch between `'live'` and `'source'` via compartment reconfiguration.
 * Document, selection, scroll position, and undo history are all preserved.
 *
 * The stored mode is what changes, even while {@link modeForced} pins the
 * editor to source: the effective mode stays source until the doc shrinks
 * back under the threshold, then follows the last mode asked for. No-op (no
 * dispatch) when the stored mode already matches.
 *
 * @experimental
 */
export function setMode(view: EditorView, mode: EditorMode): void {
  if (view.state.facet(modeFacet) === mode) return
  view.dispatch({ effects: modeCompartment.reconfigure(modeFacet.of(mode)) })
}

/**
 * Reconfigure the document line separator. No-op when unchanged.
 *
 * Changes only join behavior (`state.lineBreak`, `sliceDoc` output); existing
 * lines are not re-split.
 *
 * @experimental
 */
export function setLineSeparator(view: EditorView, sep: LineSeparator): void {
  if (view.state.lineBreak === sep) return
  view.dispatch({
    effects: lineSeparatorCompartment.reconfigure(EditorState.lineSeparator.of(sep)),
  })
}

/**
 * UTF-8 byte size of `text` as `sliceDoc` would emit it: each line join
 * counted at `breakBytes` (1 for LF, 2 for CRLF).
 */
function textUtf8Bytes(text: Text, breakBytes: number): number {
  let bytes = 0
  const iter = text.iter()
  while (!iter.next().done) {
    bytes += iter.lineBreak ? breakBytes : utf8ByteLength(iter.value)
  }
  return bytes
}

/** Full recompute of {@link docBytesField}'s value for `state`. */
function docByteSize(state: EditorState): number {
  return textUtf8Bytes(state.doc, utf8ByteLength(state.lineBreak))
}

/**
 * UTF-8 byte size of the document as it would be emitted (`sliceDoc`
 * semantics: line breaks count at the configured `state.lineBreak` length, so
 * a CRLF doc counts 2 bytes per break). Drives the large-file guard via
 * {@link modeForced}.
 *
 * `create` encodes the whole doc once; `update` is O(changed regions) —
 * subtract each removed slice, add each inserted `Text` — except on a
 * reconfigure, which recomputes from scratch (a `setLineSeparator`
 * reconfigure changes byte size without a doc change).
 */
export const docBytesField = StateField.define<number>({
  create: (state) => docByteSize(state),
  update(value, tr) {
    if (tr.reconfigured) return docByteSize(tr.state)
    if (!tr.docChanged) return value
    const newBreak = utf8ByteLength(tr.state.lineBreak)
    let bytes = value
    tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      if (fromA < toA) {
        // sliceDoc joins with the start state's lineBreak, so the removed
        // string already carries the right bytes per break.
        bytes -= utf8ByteLength(tr.startState.sliceDoc(fromA, toA))
      }
      bytes += textUtf8Bytes(inserted, newBreak)
    })
    return bytes
  },
})

/** True when the doc's byte size exceeds (strictly) the source-mode threshold. */
function overThreshold(state: EditorState): boolean {
  // `false`: a state without the field is never forced.
  const bytes = state.field(docBytesField, false)
  if (bytes === undefined) return false
  const threshold = state.facet(optionsFacet)?.sourceModeThreshold ?? DEFAULT_SOURCE_MODE_THRESHOLD
  return bytes > threshold
}

/**
 * The mode a fresh editor starts in: the configured mode, defaulting to
 * `'live'`. The large-file force is not applied here — it is derived at
 * read time by {@link modeForced}/{@link getMode}, so an over-threshold doc
 * starts in effective source mode with the facet still carrying the
 * configured value.
 */
export function initialMode(opts: MarkdownEditorOptions): EditorMode {
  return opts.mode ?? 'live'
}

/**
 * Why the editor is pinned to source mode, `null` when it is not:
 * `'large-file'` while the doc's UTF-8 byte size exceeds
 * `sourceModeThreshold` (default `DEFAULT_SOURCE_MODE_THRESHOLD`). Derived,
 * never stored — see {@link getMode}. The Vue subpath exposes it as
 * `modeForced`.
 *
 * @experimental
 */
export function modeForced(state: EditorState): 'large-file' | null {
  return overThreshold(state) ? 'large-file' : null
}

/** Asks every decoration layer to recompute. Dispatched by {@link requestRedraw}. */
export const redrawEffect = StateEffect.define<null>()

/**
 * Recompute every decoration layer without touching doc or selection.
 *
 * @experimental
 */
export function requestRedraw(view: EditorView): void {
  view.dispatch({ effects: redrawEffect.of(null) })
}

/**
 * Scroll a document line to the top of the viewport, correctly even when the
 * line has never been measured.
 *
 * Not `view.lineBlockAt(pos).top`: for a line outside the viewport that reads
 * CodeMirror's height map, an estimate that can be off by whole screens on
 * unevenly wrapping documents — and a wrong scroll target keeps the line
 * unmeasured, so the estimate never corrects. `EditorView.scrollIntoView`
 * runs inside the measure cycle and places `pos` right on the first try.
 */
export function scrollLineToTop(view: EditorView, line: number): void {
  const clamped = Math.min(Math.max(line, 1), view.state.doc.lines)
  const pos = view.state.doc.line(clamped).from
  view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start' }) })
}
