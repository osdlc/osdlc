/**
 * A file's text beside CodeMirror's document, which does not keep line breaks: it splits lines on
 * every kind of break and joins them with `\n`.
 *
 * A file with one kind of break (all CRLF, all LF) is joined back with it, so a CRLF file stays
 * CRLF. A file that mixes them, such as a CRLF CSV whose quoted field holds a bare LF, is kept as a
 * string instead: each edit is applied to it by offset, so every break the edit did not touch stays
 * byte for byte. A break that an edit inserts, an undo included, is the opened file's first kind.
 *
 * One edit changes the others: an empty line left between a `\r` and a `\n` cannot be written,
 * since the two would read as one break. The whole file then takes its first kind.
 *
 * It is a `StateField`, not an update listener: a listener that dispatches makes the listeners
 * after it see the later update first, and a field sees every transaction in order.
 */
import { StateField, type EditorState, type Text, type Transaction } from '@codemirror/state'

import { codeContentSyncAnnotation } from './editing.ts'

/** The text of a file that mixes breaks, with how many of its first `k` breaks are CRLF. */
interface MixedText {
  source: string
  crlf: readonly number[]
}

interface FileText {
  /** The first break of the file as it was opened: `\n` when it had none. */
  first: string
  /** Set for a file that was opened with more than one kind of break. */
  mixed: MixedText | null
}

/** Every break of `text`, in order. */
const breaksOf = (text: string): string[] => text.match(/\r\n|\r|\n/g) ?? []

function mixedText(source: string): MixedText {
  const crlf = [0]
  for (const found of breaksOf(source)) crlf.push(crlf.at(-1)! + (found === '\r\n' ? 1 : 0))
  return { source, crlf }
}

/** A file's text, as it is opened. */
export function openFileText(text: string): FileText {
  const breaks = breaksOf(text)
  const first = breaks[0] ?? '\n'
  return { first, mixed: breaks.some((found) => found !== first) ? mixedText(text) : null }
}

const joined = (doc: Text, lineBreak: string): string => doc.sliceString(0, doc.length, lineBreak)

/** `source` after the edit in `tr`. */
function edited({ source, crlf }: MixedText, first: string, tr: Transaction): MixedText {
  const before = tr.startState.doc
  // CodeMirror counts a CRLF as one character.
  const offset = (pos: number): number => pos + crlf[before.lineAt(pos).number - 1]!
  const edits: { from: number; to: number; insert: string }[] = []
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    edits.push({ from: offset(fromA), to: offset(toA), insert: joined(inserted, first) })
  })
  // From the last change back, so the offsets before it still hold.
  const next = mixedText(
    edits.reduceRight((text, e) => text.slice(0, e.from) + e.insert + text.slice(e.to), source),
  )
  // A `\r` and a `\n` that met and became one break leave `source` a line short.
  return next.crlf.length === tr.newDoc.lines ? next : mixedText(joined(tr.newDoc, first))
}

/** Holds the file's text. Start it with `fileTextField.init(() => openFileText(text))`. */
export const fileTextField = StateField.define<FileText>({
  create: (state) => openFileText(state.doc.toString()),
  update(value, tr) {
    const opened = tr.annotation(codeContentSyncAnnotation)
    if (opened !== undefined) return openFileText(opened)
    if (!tr.docChanged || !value.mixed) return value
    return { ...value, mixed: edited(value.mixed, value.first, tr) }
  },
})

/** The document as the file writes it. */
export function fileTextOf(state: EditorState): string {
  const { first, mixed } = state.field(fileTextField)
  return mixed ? mixed.source : joined(state.doc, first)
}
