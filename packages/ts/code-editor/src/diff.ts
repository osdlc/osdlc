/**
 * `codeDiffLines`: a CodeMirror extension that draws a unified text diff.
 *
 * The host puts the diff's text in the document, one row per line, and hands
 * the extension each row's kind and line numbers. `codeDiffDocument` and
 * `codeDiffPlainDocument` build both from git-style hunks. The extension adds:
 *
 * - a wash on added and removed lines (`--ds-diff-add-bg`, `--ds-diff-del-bg`);
 * - a gutter with the old and new line numbers and a `+` / `−` sign;
 * - a quiet look for the hunk header and note rows;
 * - a hidden "Added:" / "Removed:" label, so a screen reader hears the kind.
 *
 * Decorations are built for the visible ranges only, and the gutter draws
 * only visible lines, so a 20,000-line diff costs what is on screen.
 */
import type { Extension, Text } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  GutterMarker,
  ViewPlugin,
  WidgetType,
  gutter,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'

/**
 * What one line of a diff document is. `hunk` is a `@@` header, and `note` a
 * line about the diff: "No newline at end of file" or "9 unchanged lines".
 *
 * @experimental
 */
export type CodeDiffLineKind = 'context' | 'add' | 'del' | 'hunk' | 'note'

/**
 * One document line. `oldNo` is null on an added line, `newNo` on a removed one, and both on a
 * `hunk` or `note` line.
 *
 * @experimental
 */
export interface CodeDiffRow {
  kind: CodeDiffLineKind
  oldNo: number | null
  newNo: number | null
}

/**
 * One `@@ -a,b +c,d @@ header` hunk, as git prints it.
 *
 * @experimental
 */
export interface CodeDiffHunk {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  /** The text after the second `@@`, often a heading. Empty when none. */
  header: string
  lines: readonly {
    kind: 'context' | 'add' | 'del'
    oldNo: number | null
    newNo: number | null
    /** The line without its sign and its line break. */
    text: string
  }[]
}

/**
 * A diff as a document: its text, a row per line, and the widest line number's digits.
 *
 * @experimental
 */
export interface CodeDiffDocument {
  text: string
  rows: CodeDiffRow[]
  digits: number
}

const NO_NEWLINE_TEXT = 'No newline at end of file'

/**
 * A diff line as one document line. CodeMirror breaks lines at `\r` too, so a
 * CRLF file's trailing `\r` is dropped and any other `\r` shows as `␍`.
 */
const oneLine = (text: string) => text.replace(/\r$/, '').replace(/\r/g, '\u240d')

const range = (start: number, count: number) => (count === 1 ? `${start}` : `${start},${count}`)

/**
 * The hunk header line, as git writes it.
 *
 * @experimental
 */
export function codeDiffHunkHeader(hunk: CodeDiffHunk): string {
  const head = `@@ -${range(hunk.oldStart, hunk.oldLines)} +${range(hunk.newStart, hunk.newLines)} @@`
  return hunk.header ? `${head} ${oneLine(hunk.header)}` : head
}

/**
 * Lay hunks out as a document. A side that ends without a newline gets a note
 * row after its last line; one note when both sides end on the same line.
 *
 * @experimental
 */
export function codeDiffDocument(
  hunks: readonly CodeDiffHunk[],
  noNewlineAtEnd: { old: boolean; new: boolean } = { old: false, new: false },
): CodeDiffDocument {
  const texts: string[] = []
  const rows: CodeDiffRow[] = []
  let max = 1
  let lastOld = -1
  let lastNew = -1
  for (const hunk of hunks) {
    texts.push(codeDiffHunkHeader(hunk))
    rows.push({ kind: 'hunk', oldNo: null, newNo: null })
    for (const line of hunk.lines) {
      if (line.oldNo !== null) {
        lastOld = rows.length
        if (line.oldNo > max) max = line.oldNo
      }
      if (line.newNo !== null) {
        lastNew = rows.length
        if (line.newNo > max) max = line.newNo
      }
      texts.push(oneLine(line.text))
      rows.push({ kind: line.kind, oldNo: line.oldNo, newNo: line.newNo })
    }
  }
  const notes = new Set<number>()
  if (noNewlineAtEnd.old && lastOld >= 0) notes.add(lastOld)
  if (noNewlineAtEnd.new && lastNew >= 0) notes.add(lastNew)
  // Insert from the bottom so earlier indexes stay put.
  for (const at of [...notes].sort((a, b) => b - a)) {
    texts.splice(at + 1, 0, NO_NEWLINE_TEXT)
    rows.splice(at + 1, 0, { kind: 'note', oldNo: null, newNo: null })
  }
  return { text: texts.join('\n'), rows, digits: String(max).length }
}

/**
 * Lay hunks out for a person who does not read git: no hunk headers and no end-of-file notes. Each
 * stretch that is left out, before the first hunk and between hunks, is a `note` row that says how
 * many lines did not change. Lines left out after the last hunk have no row, since hunks do not say
 * where the file ends. The counts come from each hunk's `newStart` and `newLines`, so give them as
 * git does.
 *
 * @experimental
 */
export function codeDiffPlainDocument(hunks: readonly CodeDiffHunk[]): CodeDiffDocument {
  const texts: string[] = []
  const rows: CodeDiffRow[] = []
  let max = 1
  let skippedFrom = 1
  for (const hunk of hunks) {
    // A hunk that only deletes has no new lines; git numbers it from the line before.
    const first = hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart
    const skipped = first - skippedFrom
    if (skipped > 0) {
      const lines = skipped === 1 ? 'line' : 'lines'
      texts.push(`${skipped.toLocaleString('en-US')} unchanged ${lines}`)
      rows.push({ kind: 'note', oldNo: null, newNo: null })
    }
    skippedFrom = first + hunk.newLines
    for (const line of hunk.lines) {
      max = Math.max(max, line.oldNo ?? 0, line.newNo ?? 0)
      texts.push(oneLine(line.text))
      rows.push({ kind: line.kind, oldNo: line.oldNo, newNo: line.newNo })
    }
  }
  return { text: texts.join('\n'), rows, digits: String(max).length }
}

class DiffLabel extends WidgetType {
  constructor(readonly text: string) {
    super()
  }
  override eq(other: DiffLabel): boolean {
    return other.text === this.text
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-diff-sr'
    span.textContent = this.text
    return span
  }
  override ignoreEvent(): boolean {
    return true
  }
}

const LINE: Record<Exclude<CodeDiffLineKind, 'context'>, Decoration> = {
  add: Decoration.line({ class: 'cm-diff-add' }),
  del: Decoration.line({ class: 'cm-diff-del' }),
  hunk: Decoration.line({ class: 'cm-diff-hunk' }),
  note: Decoration.line({ class: 'cm-diff-note' }),
}

const LABEL = {
  add: Decoration.widget({ widget: new DiffLabel('Added: '), side: -1 }),
  del: Decoration.widget({ widget: new DiffLabel('Removed: '), side: -1 }),
}

/** The line decorations for the lines in `ranges`, and nothing outside them. Exported for tests. */
export function codeDiffDecorations(
  doc: Text,
  rows: readonly CodeDiffRow[],
  ranges: readonly { from: number; to: number }[],
): DecorationSet {
  const out = []
  // Two ranges can fall on one long line, which takes its decorations once.
  let done = 0
  for (const { from, to } of ranges) {
    let line = doc.lineAt(from)
    for (;;) {
      const kind = rows[line.number - 1]?.kind ?? 'context'
      if (kind !== 'context' && line.number > done) {
        out.push(LINE[kind].range(line.from))
        if (kind === 'add' || kind === 'del') out.push(LABEL[kind].range(line.from))
      }
      done = Math.max(done, line.number)
      if (line.to >= to || line.number >= doc.lines) break
      line = doc.line(line.number + 1)
    }
  }
  return Decoration.set(out, true)
}

/** The gutter's three cells for a row: old number, new number, sign. Exported for tests. */
export function codeDiffGutterText(row: CodeDiffRow): [string, string, string] {
  const sign = row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ''
  return [
    row.oldNo === null ? '' : String(row.oldNo),
    row.newNo === null ? '' : String(row.newNo),
    sign,
  ]
}

class DiffMarker extends GutterMarker {
  constructor(
    readonly row: CodeDiffRow,
    readonly digits: number,
  ) {
    super()
  }
  override eq(other: DiffMarker): boolean {
    return (
      other.row.kind === this.row.kind &&
      other.row.oldNo === this.row.oldNo &&
      other.row.newNo === this.row.newNo &&
      other.digits === this.digits
    )
  }
  override toDOM(): Node {
    const el = document.createElement('div')
    el.className = `cm-diff-marker cm-diff-marker-${this.row.kind}`
    const [oldNo, newNo, sign] = codeDiffGutterText(this.row)
    for (const [text, cls] of [
      [oldNo, 'cm-diff-no'],
      [newNo, 'cm-diff-no'],
      [sign, 'cm-diff-sign'],
    ] as const) {
      const span = document.createElement('span')
      span.className = cls
      if (cls === 'cm-diff-no') span.style.width = `${this.digits}ch`
      span.textContent = text
      el.appendChild(span)
    }
    return el
  }
}

const ADD_BG =
  'var(--ds-diff-add-bg, color-mix(in srgb, var(--ds-status-success, currentColor) 12%, transparent))'
const DEL_BG =
  'var(--ds-diff-del-bg, color-mix(in srgb, var(--ds-status-error, currentColor) 11%, transparent))'
// Translucent, like the two above: the selection is drawn in a layer behind
// the lines, and an opaque header wash (`--ds-bg-hover` is one) would hide it.
const HUNK_BG = 'color-mix(in srgb, var(--ds-text-primary, currentColor) 6%, transparent)'

const diffTheme = EditorView.baseTheme({
  // The `&.cm-focused` twins outrank the theme's `&.cm-focused .cm-activeLine` wash, which ties
  // with the plain rules and mounts later: the line under the cursor keeps its tint.
  '.cm-line.cm-diff-add, &.cm-focused .cm-line.cm-diff-add': { backgroundColor: ADD_BG },
  '.cm-line.cm-diff-del, &.cm-focused .cm-line.cm-diff-del': { backgroundColor: DEL_BG },
  '.cm-line.cm-diff-hunk, &.cm-focused .cm-line.cm-diff-hunk': {
    backgroundColor: HUNK_BG,
  },
  '.cm-line.cm-diff-hunk': {
    color: 'var(--ds-text-muted, currentColor)',
  },
  '.cm-line.cm-diff-note': {
    color: 'var(--ds-text-dim, currentColor)',
    fontStyle: 'italic',
  },
  '.cm-diff-sr': {
    position: 'absolute',
    width: '1px',
    height: '1px',
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    whiteSpace: 'nowrap',
  },
  '.cm-diff-gutter .cm-gutterElement': { padding: '0' },
  '.cm-diff-marker': {
    display: 'flex',
    height: '100%',
    color: 'var(--ds-text-dim, currentColor)',
    fontVariantNumeric: 'tabular-nums',
    userSelect: 'none',
  },
  '.cm-diff-marker-add': { backgroundColor: ADD_BG },
  '.cm-diff-marker-del': { backgroundColor: DEL_BG },
  '.cm-diff-marker-hunk': { backgroundColor: HUNK_BG },
  '.cm-diff-no': {
    boxSizing: 'content-box',
    paddingLeft: '8px',
    textAlign: 'right',
  },
  '.cm-diff-sign': {
    width: '1ch',
    padding: '0 6px 0 8px',
    color: 'var(--ds-text-muted, currentColor)',
  },
})

/**
 * The diff's washes, gutter and labels, for a document laid out as `rows`: one row for each line
 * of the document. `digits` is the width of the line numbers. Take both from `codeDiffDocument` or
 * `codeDiffPlainDocument`.
 *
 * @experimental
 */
export function codeDiffLines(rows: readonly CodeDiffRow[], digits = 1): Extension {
  const decorations = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = codeDiffDecorations(view.state.doc, rows, view.visibleRanges)
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = codeDiffDecorations(update.state.doc, rows, update.view.visibleRanges)
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  )
  const widest = 10 ** digits - 1
  const numbers = gutter({
    class: 'cm-diff-gutter',
    lineMarker: (view, line) => {
      const row = rows[view.state.doc.lineAt(line.from).number - 1]
      return row ? new DiffMarker(row, digits) : null
    },
    initialSpacer: () => new DiffMarker({ kind: 'context', oldNo: widest, newNo: widest }, digits),
    lineMarkerChange: (update) => update.docChanged,
  })
  return [decorations, numbers, diffTheme]
}
