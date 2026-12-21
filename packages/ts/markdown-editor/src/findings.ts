/**
 * Host-pushed line markers: a save-time validator's findings drawn on the
 * lines they name, the way a lint gutter would, without a gutter.
 *
 * The host owns the findings. It pushes the whole set with
 * {@link setNoteFindings} whenever it has a new one and clears with
 * {@link clearNoteFindings}; nothing here re-validates. Between pushes each
 * marker follows its line through edits — an insert above moves it down, a
 * delete above moves it up, deleting the line removes it — and otherwise
 * stays put, so a mark can outlive the problem it flagged until the next
 * push replaces it.
 *
 * Cost: one `StateField` and no view plugin. Its update touches the document
 * only when it holds findings AND the document changed, and then does one
 * position map per finding. The marker itself is a class on the line element
 * (styled by the host), so an editor whose host never pushes anything pays a
 * few comparisons per transaction and no DOM. A widget that replaces lines
 * hides their markers, so it draws them itself from {@link findingMarks}; a
 * rendered table puts them on its rows.
 */

import {
  type ChangeSet,
  type EditorState,
  type Extension,
  StateEffect,
  StateField,
  type Text,
  type Transaction,
} from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view'

/**
 * One finding, on a 1-based document line.
 *
 * @experimental
 */
export interface NoteFinding {
  line: number
  level: 'error' | 'warning' | 'info'
  message: string
  /** Drawn dimmer: the host says this was already there before the edit. */
  muted?: boolean
}

interface Pinned {
  /** Start of the line at pin time, mapped forward on every edit. */
  pos: number
  level: NoteFinding['level']
  message: string
  muted: boolean
}

interface NoteFindingsState {
  pinned: readonly Pinned[]
  lines: DecorationSet
}

const EMPTY: NoteFindingsState = { pinned: [], lines: Decoration.none }

const setFindingsState = StateEffect.define<readonly NoteFinding[]>()

const RANK: Record<NoteFinding['level'], number> = { info: 0, warning: 1, error: 2 }

/** Anchor each finding to its line start; a line the document lacks is dropped. */
function pin(doc: Text, findings: readonly NoteFinding[]): Pinned[] {
  const pinned: Pinned[] = []
  for (const f of findings) {
    if (!Number.isInteger(f.line) || f.line < 1 || f.line > doc.lines) continue
    pinned.push({
      pos: doc.line(f.line).from,
      level: f.level,
      message: f.message,
      muted: f.muted === true,
    })
  }
  return pinned
}

/**
 * Which of `pinned` lost their line: a deletion swallowed the line's text and
 * at least one newline beside it. A line start sits on the edge of such a
 * deletion, so plain position mapping would hand the marker to the line that
 * closes the gap instead. Replacing a line's text without its newlines keeps
 * the marker: the line is still there, retyped.
 *
 * An empty line has no text, so a deletion ending at its start covers it too.
 * When that deletion starts at a line start, it removed whole lines above
 * (`b\n` in `a\nb\n\nd`) and the empty line survives, as a non-empty line
 * would; otherwise it joined the empty line onto the one above.
 */
function lostLines(changes: ChangeSet, old: Text, pinned: readonly Pinned[]): Set<Pinned> {
  const lost = new Set<Pinned>()
  changes.iterChangedRanges((fromA, toA) => {
    if (fromA === toA) return
    for (const p of pinned) {
      const line = old.lineAt(p.pos)
      if (!(fromA <= line.from && toA >= line.to && (fromA < line.from || toA > line.to))) continue
      const linesAbove = toA === line.from && old.lineAt(fromA).from === fromA
      if (!linesAbove) lost.add(p)
    }
  })
  return lost
}

/** The marker one element carries for the findings grouped onto it. */
export interface FindingMark {
  /** Space-separated `cm-note-finding*` classes. */
  cls: string
  /** The findings' messages, one per line. */
  title: string
}

/**
 * Group `pinned` by `keyOf(line start)` into one mark each: the highest level
 * names the class, the messages stack in the `title`, and the mark is muted
 * only when every finding in it is.
 */
function groupMarks<K>(
  doc: Text,
  pinned: readonly Pinned[],
  keyOf: (lineFrom: number) => K,
): Map<K, FindingMark> {
  const groups = new Map<K, Pinned[]>()
  for (const p of pinned) {
    const key = keyOf(doc.lineAt(p.pos).from)
    const group = groups.get(key)
    if (group) group.push(p)
    else groups.set(key, [p])
  }
  const marks = new Map<K, FindingMark>()
  for (const [key, group] of groups) {
    let level: NoteFinding['level'] = 'info'
    let muted = true
    for (const p of group) {
      if (RANK[p.level] > RANK[level]) level = p.level
      if (!p.muted) muted = false
    }
    marks.set(key, {
      cls: `cm-note-finding cm-note-finding-${level}${muted ? ' cm-note-finding-muted' : ''}`,
      title: group.map((p) => p.message).join('\n'),
    })
  }
  return marks
}

/** One line decoration per flagged line; see {@link groupMarks}. */
function build(doc: Text, pinned: readonly Pinned[]): NoteFindingsState {
  if (pinned.length === 0) return EMPTY
  const ranges = [...groupMarks(doc, pinned, (from) => from)]
    .sort((a, b) => a[0] - b[0])
    .map(([from, { cls, title }]) =>
      Decoration.line({ class: cls, attributes: { title } }).range(from),
    )
  return { pinned, lines: Decoration.set(ranges) }
}

/**
 * The findings on lines starting in `from`–`to`, grouped by `keyOf(line
 * start)`. A widget replacing those lines hides their line markers, so it
 * draws these instead.
 */
export function findingMarks<K>(
  state: EditorState,
  from: number,
  to: number,
  keyOf: (lineFrom: number) => K,
): Map<K, FindingMark> {
  const current = state.field(noteFindingsField, false)
  if (!current || current.pinned.length === 0) return new Map()
  const inside = current.pinned.filter((p) => {
    const lineFrom = state.doc.lineAt(p.pos).from
    return lineFrom >= from && lineFrom <= to
  })
  return inside.length === 0 ? new Map() : groupMarks(state.doc, inside, keyOf)
}

/** True when `tr` changed the findings: a push, or an edit that moved them. */
export function findingsChanged(tr: Transaction): boolean {
  return tr.startState.field(noteFindingsField, false) !== tr.state.field(noteFindingsField, false)
}

/** Exported for the package's own tests; not part of the public entry. */
export const noteFindingsField = StateField.define<NoteFindingsState>({
  create: () => EMPTY,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setFindingsState)) return build(tr.state.doc, pin(tr.state.doc, effect.value))
    }
    if (!tr.docChanged || value.pinned.length === 0) return value
    // Positions map, the decoration set does not: a line decoration must sit
    // at a line start, and re-deriving from the mapped positions keeps it so.
    // Mapped forward, so text inserted at the line start (a line break above
    // it, or typing) lands before the marker, then snapped back to the start
    // of whichever line the marker now sits on.
    const lost = lostLines(tr.changes, tr.startState.doc, value.pinned)
    const pinned: Pinned[] = []
    for (const p of value.pinned) {
      if (lost.has(p)) continue
      pinned.push({ ...p, pos: tr.state.doc.lineAt(tr.changes.mapPos(p.pos, 1)).from })
    }
    return build(tr.state.doc, pinned)
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.lines),
})

/** Installed unconditionally; holds {@link EMPTY} until the host pushes. */
export const noteFindings: Extension = [noteFindingsField]

/**
 * Replace every marker with `findings`. An empty list clears.
 *
 * @experimental
 */
export function setNoteFindings(view: EditorView, findings: readonly NoteFinding[]): void {
  if (findings.length === 0) {
    clearNoteFindings(view)
    return
  }
  view.dispatch({ effects: setFindingsState.of(findings) })
}

/**
 * Drop every marker. Dispatches nothing when there are none.
 *
 * @experimental
 */
export function clearNoteFindings(view: EditorView): void {
  const current = view.state.field(noteFindingsField, false)
  if (!current || current.pinned.length === 0) return
  view.dispatch({ effects: setFindingsState.of([]) })
}

/** The lines currently marked, 1-based, for tests and hosts that want to list them. */
export function noteFindingLines(view: EditorView): number[] {
  const current = view.state.field(noteFindingsField, false)
  if (!current) return []
  const lines = new Set<number>()
  for (const p of current.pinned) lines.add(view.state.doc.lineAt(p.pos).number)
  return [...lines].sort((a, b) => a - b)
}
