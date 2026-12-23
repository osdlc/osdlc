/**
 * Editing commands and the standalone editor keymap. Toggle commands find
 * existing formatting through the syntax tree (never by scanning text), so
 * `toggleBold` inside `**bold**` unwraps the exact node the parser saw.
 * Block commands edit only the marker prefixes of the selected lines — the
 * editor is a swap writer, and untouched bytes stay byte-identical.
 */

import { deleteMarkupBackward, insertNewlineContinueMarkup } from '@codemirror/lang-markdown'
import { indentLess, indentMore } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import {
  type ChangeSpec,
  EditorSelection,
  type EditorState,
  type Line,
  type SelectionRange,
  type StateCommand,
} from '@codemirror/state'
import type { EditorView, KeyBinding } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { optionsFacet } from './state.ts'
import { enclosing, isUnresolvedReference } from './tree.ts'

/**
 * The end of `node`'s opening mark and the start of its closing one. Read
 * from the tree's mark children, since a mark can be longer than the toggle's
 * delimiter: a code span opens with any run of backticks (`` ``a`b`` ``).
 */
function markBounds(node: SyntaxNode, len: number): { openTo: number; closeFrom: number } {
  const first = node.firstChild
  const last = node.lastChild
  const isMark = (child: SyntaxNode | null): child is SyntaxNode =>
    child !== null && child.name.endsWith('Mark')
  return {
    openTo: isMark(first) && first.from === node.from ? first.to : node.from + len,
    closeFrom: isMark(last) && last !== first && last.to === node.to ? last.from : node.to - len,
  }
}

/**
 * Toggle an inline wrapper: unwrap when the selection sits inside a `name`
 * node (per the tree), otherwise wrap the selection in `delim` pairs.
 */
function toggleInlineWrap(name: string, delim: string): StateCommand {
  return ({ state, dispatch }) => {
    if (state.readOnly) return false
    const len = delim.length
    const spec = state.changeByRange((range) => {
      const node = enclosing(state, range.from, range.to, name)
      if (node) {
        const { openTo, closeFrom } = markBounds(node, len)
        const shift = (pos: number): number => {
          let shifted = pos
          if (pos > node.from) shifted -= Math.min(openTo - node.from, pos - node.from)
          if (pos > closeFrom) shifted -= Math.min(node.to - closeFrom, pos - closeFrom)
          return shifted
        }
        return {
          changes: [
            { from: node.from, to: openTo },
            { from: closeFrom, to: node.to },
          ],
          range: EditorSelection.range(shift(range.anchor), shift(range.head)),
        }
      }
      return {
        changes: [
          { from: range.from, insert: delim },
          { from: range.to, insert: delim },
        ],
        range: EditorSelection.range(range.anchor + len, range.head + len),
      }
    })
    dispatch(state.update(spec, { userEvent: 'input', scrollIntoView: true }))
    return true
  }
}

/**
 * Toggle `**bold**` around the selection.
 *
 * @experimental
 */
export const toggleBold: StateCommand = toggleInlineWrap('StrongEmphasis', '**')

/**
 * Toggle `*italic*` around the selection.
 *
 * @experimental
 */
export const toggleItalic: StateCommand = toggleInlineWrap('Emphasis', '*')

/**
 * Toggle `~~strikethrough~~` around the selection.
 *
 * @experimental
 */
export const toggleStrikethrough: StateCommand = toggleInlineWrap('Strikethrough', '~~')

/**
 * Toggle `==highlight==` around the selection.
 *
 * @experimental
 */
export const toggleHighlight: StateCommand = toggleInlineWrap('Highlight', '==')

/**
 * Toggle `` `inline code` `` around the selection.
 *
 * @experimental
 */
export const toggleInlineCode: StateCommand = toggleInlineWrap('InlineCode', '`')

/**
 * A function giving the lines each range covers, less those it already gave:
 * called for every selection range in turn, it gives each line once.
 */
export function lineTaker(state: EditorState): (range: SelectionRange) => Line[] {
  let lastLine = 0
  return (range) => {
    const lines = selectedLines(state, range).filter((line) => line.number > lastLine)
    lastLine = lines.at(-1)?.number ?? lastLine
    return lines
  }
}

/**
 * Run `build` per selection range as one transaction, mapping each range
 * through its own changes. The shared skeleton of every block command; used
 * directly by plugins whose edits aren't strictly per-line (callouts, fences).
 * `build` gets the lines the range touches, less those an earlier range
 * touched, and does not run when none is left: two cursors on one line toggle
 * it once.
 */
export function changeByRangeCommand(
  build: (state: EditorState, range: SelectionRange, lines: Line[]) => ChangeSpec[],
): StateCommand {
  return ({ state, dispatch }) => {
    if (state.readOnly) return false
    let changed = false
    const takeLines = lineTaker(state)
    const spec = state.changeByRange((range) => {
      const lines = takeLines(range)
      const changes = state.changes(lines.length > 0 ? build(state, range, lines) : [])
      if (!changes.empty) changed = true
      return {
        changes,
        range: EditorSelection.range(
          changes.mapPos(range.anchor, 1),
          changes.mapPos(range.head, 1),
        ),
      }
    })
    if (!changed) return false
    dispatch(state.update(spec, { userEvent: 'input', scrollIntoView: true }))
    return true
  }
}

/**
 * Doc-position length of `text` once inserted: `Text` counts each line break
 * as one position, whatever the separator's own length.
 */
export function insertedLength(state: EditorState, text: string): number {
  return state.toText(text).length
}

/**
 * The end of what a range covers. A non-empty range ending exactly at a line
 * start (triple-click, `selectLine`, Shift+Down) covers none of that line, so
 * it ends at the line before, as in CodeMirror's own `selectedLineBlocks`.
 */
export function selectionEnd(state: EditorState, range: SelectionRange): number {
  return !range.empty && state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to
}

/** Every line a range covers; see {@link selectionEnd}. */
export function selectedLines(state: EditorState, range: SelectionRange): Line[] {
  const lines: Line[] = []
  const last = state.doc.lineAt(selectionEnd(state, range)).number
  for (let n = state.doc.lineAt(range.from).number; n <= last; n++) lines.push(state.doc.line(n))
  return lines
}

/** {@link changeByRangeCommand} specialized to the lines the range touches. */
function lineCommand(build: (state: EditorState, lines: Line[]) => ChangeSpec[]): StateCommand {
  return changeByRangeCommand((state, _range, lines) => build(state, lines))
}

/** First non-whitespace position of a line — where its block marker, if any, sits. */
function contentStart(line: Line): number {
  return line.from + line.text.length - line.text.trimStart().length
}

export interface HeadingInfo {
  level: number
  /**
   * The `#` run, per the tree's HeaderMark. A setext heading has none, so
   * all three sit at the start of its text.
   */
  markFrom: number
  markTo: number
  /** End of the marker and the whitespace after it: the prefix a clear removes. */
  prefixEnd: number
  /** ATX only: the closing `#` run, when there is one, with the whitespace before it. */
  closing?: { from: number; to: number }
  /**
   * Setext only: its `===`/`---` underline line plus the line break before
   * it. Any change to the heading removes it, since it stops being an
   * underline once the text line above is ATX or plain.
   */
  underline?: { from: number; to: number }
  /**
   * Setext only: each line break inside a heading whose text spans lines,
   * with the next line's indent and quote marks. ATX holds one line, so a
   * re-level joins these with a space (how a soft break renders).
   */
  softBreaks?: { from: number; to: number }[]
}

const HEADING_NODE = /^(ATX|Setext)Heading([1-6])$/

/**
 * The heading on the line at `lineFrom`, per the tree: an ATX heading starting
 * anywhere on the line, so one inside a blockquote or list item, or after an
 * indent, counts too; or a setext heading covering the line, its underline
 * line included, so both of its lines name the same heading.
 */
export function headingAt(state: EditorState, lineFrom: number): HeadingInfo | null {
  const line = state.doc.lineAt(lineFrom)
  const hits: SyntaxNode[] = []
  syntaxTree(state).iterate({
    from: line.from,
    to: line.to,
    enter: (ref) => {
      if (hits.length > 0) return false
      if (!HEADING_NODE.test(ref.name)) return undefined
      const setext = ref.name.startsWith('Setext')
      if (setext ? ref.from <= line.to && ref.to >= line.from : ref.from >= line.from) {
        hits.push(ref.node)
      }
      return false
    },
  })
  const node = hits[0]
  const match = node && HEADING_NODE.exec(node.name)
  if (!node || !match) return null
  const level = Number(match[2])
  const mark = node.getChild('HeaderMark')
  if (!mark) return null
  if (match[1] === 'Setext') {
    const underline = state.doc.lineAt(mark.from)
    if (underline.number === 1) return null
    const softBreaks: { from: number; to: number }[] = []
    for (let n = state.doc.lineAt(node.from).number; n < underline.number - 1; n++) {
      softBreaks.push({
        from: state.doc.line(n).to,
        to: afterQuoteMarks(state, state.doc.line(n + 1)),
      })
    }
    return {
      level,
      markFrom: node.from,
      markTo: node.from,
      prefixEnd: node.from,
      underline: { from: state.doc.line(underline.number - 1).to, to: underline.to },
      softBreaks,
    }
  }
  let prefixEnd = mark.to
  while (prefixEnd < line.to && markerSpace(state, prefixEnd)) prefixEnd++
  const info: HeadingInfo = { level, markFrom: mark.from, markTo: mark.to, prefixEnd }
  const closingMark = node.getChildren('HeaderMark')[1]
  if (closingMark) {
    let from = closingMark.from
    while (from > prefixEnd && markerSpace(state, from - 1)) from--
    info.closing = { from, to: closingMark.to }
  }
  return info
}

/**
 * Where a block marker for `line` goes: its content start, past any
 * blockquote or list marks the line opens with and the whitespace after
 * them. The indent of a list item's continuation line (`  Sub`) is skipped
 * too, so the marker lands inside the item.
 */
function blockInsertPos(state: EditorState, line: Line): number {
  let pos = line.from
  syntaxTree(state).iterate({
    from: line.from,
    to: line.to,
    enter: (node) => {
      if ((node.name === 'QuoteMark' || node.name === 'ListMark') && node.from >= line.from) {
        pos = Math.max(pos, node.to)
      }
    },
  })
  while (pos < line.to && /[ \t]/.test(state.sliceDoc(pos, pos + 1))) pos++
  return pos
}

/** Remove a heading's marks, its closing `#` run and a setext heading's underline. */
function clearSpecs(heading: HeadingInfo): ChangeSpec[] {
  const specs: ChangeSpec[] = [{ from: heading.markFrom, to: heading.prefixEnd }]
  if (heading.closing) specs.push(heading.closing)
  if (heading.underline) specs.push(heading.underline)
  return specs
}

/** A selected line with its heading, null for a plain line. */
interface HeadingLine {
  line: Line
  heading: HeadingInfo | null
}

/**
 * Each selected line with its heading. A heading owning more than one
 * selected line (a setext heading and its underline) comes once, at its first
 * line; `seen` holds the ones already given.
 */
function selectedHeadings(state: EditorState, lines: Line[], seen: Set<number>): HeadingLine[] {
  const out: HeadingLine[] = []
  for (const line of lines) {
    const heading = headingAt(state, line.from)
    if (heading && seen.has(heading.markFrom)) continue
    if (heading) seen.add(heading.markFrom)
    out.push({ line, heading })
  }
  return out
}

/** {@link lineCommand} over the selected lines and their headings, each heading once. */
function headingCommand(
  build: (state: EditorState, selected: HeadingLine[]) => ChangeSpec[],
): StateCommand {
  return (target) => {
    const seen = new Set<number>()
    return lineCommand((state, lines) => build(state, selectedHeadings(state, lines, seen)))(target)
  }
}

/**
 * Set the selected lines to heading `level`. A line already at that level
 * toggles back to plain text; other heading levels are re-marked in place,
 * a setext heading becoming ATX on one line.
 */
export function setHeading(level: number): StateCommand {
  return headingCommand((state, selected) => {
    const specs: ChangeSpec[] = []
    for (const { line, heading } of selected) {
      if (heading && heading.level === level) {
        specs.push(...clearSpecs(heading))
      } else if (heading?.underline) {
        specs.push({ from: heading.markFrom, insert: `${'#'.repeat(level)} ` }, heading.underline)
        for (const soft of heading.softBreaks ?? []) specs.push({ ...soft, insert: ' ' })
      } else if (heading) {
        specs.push({ from: heading.markFrom, to: heading.markTo, insert: '#'.repeat(level) })
      } else {
        specs.push({ from: blockInsertPos(state, line), insert: `${'#'.repeat(level)} ` })
      }
    }
    return specs
  })
}

/** Strip the heading marks (and a setext underline) from every selected heading line. */
export const clearHeading: StateCommand = headingCommand((_state, selected) =>
  selected.flatMap(({ heading }) => (heading ? clearSpecs(heading) : [])),
)

interface ListLineInfo {
  kind: 'bullet' | 'ordered' | 'task'
  markFrom: number
  /** End of the marker (task marker included) plus its following space. */
  prefixEnd: number
}

/** True for the ' ' or tab that may follow a block marker. */
function markerSpace(state: EditorState, pos: number): boolean {
  return /[ \t]/.test(state.sliceDoc(pos, pos + 1))
}

/**
 * Where `line`'s text starts inside its leading quote marks. `inside` is past
 * the last mark and one space after it, or the line start when there is no
 * mark; `text` is past all whitespace too.
 */
function quotePrefix(state: EditorState, line: Line): { inside: number; text: number } {
  const tree = syntaxTree(state)
  let inside = line.from
  let text = contentStart(line)
  for (;;) {
    const node = tree.resolveInner(text, 1)
    if (node.name !== 'QuoteMark' || node.from !== text) return { inside, text }
    text = node.to
    inside = text < line.to && markerSpace(state, text) ? text + 1 : text
    while (text < line.to && markerSpace(state, text)) text++
  }
}

/** First position on `line` past whitespace and any leading quote marks. */
function afterQuoteMarks(state: EditorState, line: Line): number {
  return quotePrefix(state, line).text
}

/**
 * The list marker on this line, per the tree; null on non-list (or continuation) lines.
 * The search starts past any leading quote marks unless `pos`/`side` say
 * otherwise; callers holding a position inside the item may pass it.
 */
function listLineAt(
  state: EditorState,
  line: Line,
  pos: number = afterQuoteMarks(state, line),
  side: -1 | 1 = 1,
): ListLineInfo | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side)
  for (; node; node = node.parent) {
    if (node.name !== 'ListItem') continue
    const mark = node.getChild('ListMark')
    if (!mark || mark.from < line.from || mark.to > line.to) return null
    const taskMark = node.getChild('Task')?.getChild('TaskMarker') ?? null
    const end = taskMark && taskMark.to <= line.to ? taskMark.to : mark.to
    const prefixEnd = markerSpace(state, end) ? end + 1 : end
    const kind = taskMark ? 'task' : node.parent?.name === 'OrderedList' ? 'ordered' : 'bullet'
    return { kind, markFrom: mark.from, prefixEnd }
  }
  return null
}

/**
 * Lines a list toggle leaves alone, given at least one other line to act on:
 * blank lines and unmarked continuation lines inside a list item. Marking
 * them would add empty items or split an item in two.
 */
function listNeutral(state: EditorState, line: Line, info: ListLineInfo | null): boolean {
  if (info) return false
  // Past any quote marks, so a list inside a blockquote reads the same.
  const pos = afterQuoteMarks(state, line)
  if (state.sliceDoc(pos, line.to).trim() === '') return true
  return enclosing(state, pos, pos, 'ListItem') !== null
}

/**
 * A uniform marker toggle: when every selected line already carries `kind`'s
 * marker the markers come off; otherwise every line gets one (replacing any
 * other list marker in place, and inside a line's quote marks). Blank and
 * continuation lines are skipped either way, unless they are all the
 * selection holds.
 */
function toggleListKind(kind: ListLineInfo['kind'], marker: (n: number) => string): StateCommand {
  return lineCommand((state, lines) => {
    const infos = lines.map((line) => listLineAt(state, line))
    const neutral = lines.map((line, i) => listNeutral(state, line, infos[i] ?? null))
    const skip = neutral.some((n) => !n) ? neutral : neutral.map(() => false)
    const acted = infos.filter((_, i) => !skip[i])
    const uniform = acted.length > 0 && acted.every((info) => info?.kind === kind)
    const specs: ChangeSpec[] = []
    let n = 0
    lines.forEach((line, i) => {
      const info = infos[i]
      if (skip[i]) return
      if (uniform && info) {
        specs.push({ from: info.markFrom, to: info.prefixEnd })
      } else if (info) {
        specs.push({ from: info.markFrom, to: info.prefixEnd, insert: marker(++n) })
      } else {
        specs.push({ from: quotePrefix(state, line).inside, insert: marker(++n) })
      }
    })
    return specs
  })
}

/** Toggle `- ` bullets on the selected lines. */
export const toggleBulletList: StateCommand = toggleListKind('bullet', () => '- ')

/** Toggle `1. `-style ordered markers, numbering the selected lines 1..n. */
export const toggleOrderedList: StateCommand = toggleListKind('ordered', (n) => `${n}. `)

/** Toggle `- [ ] ` task markers; a task line toggles back to plain text. */
export const toggleTaskList: StateCommand = toggleListKind('task', () => '- [ ] ')

/** The quote mark opening this line (plus its following space), or null. */
export function quoteMarkAt(state: EditorState, line: Line): { from: number; to: number } | null {
  const start = contentStart(line)
  const node = syntaxTree(state).resolveInner(start, 1)
  if (node.name !== 'QuoteMark') return null
  return { from: node.from, to: markerSpace(state, node.to) ? node.to + 1 : node.to }
}

/**
 * Toggle `> ` quoting: off when every selected line opens with a quote mark
 * (one level is removed), on otherwise. Blank lines and lazy continuation
 * lines (inside a Blockquote per the tree, with no `>`) don't count toward
 * that decision, unless they are all the selection holds.
 */
export const toggleBlockquote: StateCommand = lineCommand((state, lines) => {
  const marks = lines.map((line) => quoteMarkAt(state, line))
  const neutral = lines.map((line, i) => {
    if (marks[i]) return false
    const pos = contentStart(line)
    return line.text.trim() === '' || enclosing(state, pos, pos, 'Blockquote') !== null
  })
  const counted = marks.filter((_, i) => !neutral[i])
  const uniform = counted.length > 0 && counted.every((mark) => mark !== null)
  return uniform
    ? marks.flatMap((mark) => (mark ? [{ from: mark.from, to: mark.to }] : []))
    : lines.map((line) => ({ from: line.from, insert: '> ' }))
})

/**
 * Wrap the selection as `[selection]()` with the cursor between the parens;
 * with an empty selection, insert `[]()` with the cursor inside the brackets.
 *
 * @experimental
 */
export const insertLink: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false
  const spec = state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to)
    const cursor = text ? range.from + insertedLength(state, text) + 3 : range.from + 1
    return {
      changes: { from: range.from, to: range.to, insert: `[${text}]()` },
      range: EditorSelection.cursor(cursor),
    }
  })
  dispatch(state.update(spec, { userEvent: 'input', scrollIntoView: true }))
  return true
}

/**
 * The innermost Link or Wikilink node enclosing `[from, to]`, per the tree,
 * skipping a reference span with no definition (literal text, not a link).
 */
export function enclosingLink(state: EditorState, from: number, to: number): SyntaxNode | null {
  for (let node = enclosing(state, from, to, LINK_NODES); node;) {
    if (node.name !== 'Link' || !isUnresolvedReference(state, node)) return node
    let up = node.parent
    while (up && !LINK_NODES.has(up.name)) up = up.parent
    node = up
  }
  return null
}

/**
 * The markdown Link enclosing `[from, to]`, per the tree, skipping a
 * reference span with no definition (literal text, not a link).
 */
export function enclosingMarkdownLink(
  state: EditorState,
  from: number,
  to: number,
): SyntaxNode | null {
  const link = enclosing(state, from, to, 'Link')
  return link && !isUnresolvedReference(state, link) ? link : null
}

const LINK_NODES = new Set(['Link', 'Wikilink'])

/** True when `text`'s parens nest and close, as a bare destination needs. */
function parensBalanced(text: string): boolean {
  let depth = 0
  for (const ch of text) {
    if (ch === '(') depth++
    else if (ch === ')' && --depth < 0) return false
  }
  return depth === 0
}

/**
 * A markdown link destination as written. A backslash before ASCII
 * punctuation (or at the end, where it would escape the closing `>` or `)`)
 * is doubled, so a reader that drops backslash escapes gets `target` back.
 * Whitespace needs the `<...>` form. Otherwise the destination stays bare,
 * since Lezer reads no `<` or `>` inside `<...>`, even escaped: unbalanced
 * parens and a leading `<` are backslash-escaped instead. A target holding
 * both whitespace and `<`/`>` has no form Lezer reads; it is written with
 * the CommonMark escapes.
 */
function writeDestination(target: string): string {
  const escaped = target.replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\')
  if (/\s/.test(target)) return `<${escaped.replace(/[<>]/g, '\\$&')}>`
  const bare = parensBalanced(target) ? escaped : escaped.replace(/[()]/g, '\\$&')
  return bare.startsWith('<') ? `\\${bare}` : bare
}

/**
 * Replace `[from, to)` with a link. The alias falls back to the range's
 * existing text, then to the target; a wikilink whose alias equals its target
 * is written without the pipe. A markdown link's `title` is link-title markup
 * as written (`"t"`, `'t'` or `(t)`), placed after the destination verbatim;
 * wikilinks have no title and ignore it. No-op in a read-only editor.
 */
export function setLinkAt(
  view: EditorView,
  range: { from: number; to: number },
  spec: { kind: 'wikilink' | 'markdown'; target: string; alias?: string; title?: string },
): void {
  if (view.state.readOnly) return
  const alias = spec.alias ?? (view.state.sliceDoc(range.from, range.to) || spec.target)
  const insert =
    spec.kind === 'wikilink'
      ? alias === spec.target
        ? `[[${spec.target}]]`
        : `[[${spec.target}|${alias}]]`
      : `[${alias}](${writeDestination(spec.target)}${spec.title ? ` ${spec.title}` : ''})`
  // A built Transaction, not a spec, as the catalogue runs dispatch: their
  // whole view surface is `{ state, dispatch }`, and the swap-writer matrix
  // (tests/swap-writer.test.ts) runs them on a bare pair whose `dispatch`
  // records what it is handed.
  view.dispatch(
    view.state.update({
      changes: { from: range.from, to: range.to, insert },
      selection: EditorSelection.cursor(range.from + insertedLength(view.state, insert)),
      userEvent: 'input',
      scrollIntoView: true,
    }),
  )
}

/**
 * Replace the Link/Wikilink node enclosing `[from, to)` with its display
 * text (a markdown link's label; a wikilink's alias, else its target).
 * No-op when no link encloses the range, and in a read-only editor.
 */
export function removeLinkAt(view: EditorView, range: { from: number; to: number }): void {
  const { state } = view
  if (state.readOnly) return
  const node = enclosingLink(state, range.from, range.to)
  if (!node) return
  let text: string
  if (node.name === 'Wikilink') {
    const part = node.getChild('WikilinkAlias') ?? node.getChild('WikilinkTarget')
    text = part ? state.sliceDoc(part.from, part.to) : ''
  } else {
    const [open, close] = node.getChildren('LinkMark')
    text = open && close ? state.sliceDoc(open.to, close.from) : state.sliceDoc(node.from, node.to)
  }
  view.dispatch(
    state.update({
      changes: { from: node.from, to: node.to, insert: text },
      selection: EditorSelection.cursor(node.from + insertedLength(state, text)),
      userEvent: 'input',
      scrollIntoView: true,
    }),
  )
}

/**
 * Invoke the injected `onSave` with the current document (in its configured line separator).
 *
 * @experimental
 */
export const saveDocument: StateCommand = ({ state }) => {
  const options = state.facet(optionsFacet)
  if (!options?.onSave) return false
  options.onSave(state.sliceDoc())
  return true
}

/**
 * Backspace on an empty list item (`- `, `1. `, `- [ ] ` with the cursor
 * right after it): drop the marker, so the line leaves the list. Leading
 * indentation and quote marks stay, so an empty nested item becomes a
 * continuation line of its parent. If any cursor is elsewhere, every cursor
 * falls through to `deleteMarkupBackward`, which on an empty item that
 * isn't its list's first swaps the marker for blank space instead, leaving
 * the cursor indented with no marker in sight.
 */
export const deleteListMarkupBackward: StateCommand = (target) => {
  const { state, dispatch } = target
  if (state.readOnly) return false
  const changes: ChangeSpec[] = []
  for (const range of state.selection.ranges) {
    const line = state.doc.lineAt(range.head)
    const info = range.empty ? listLineAt(state, line, range.head, -1) : null
    if (!info || range.head !== info.prefixEnd || info.prefixEnd !== line.to) {
      return deleteMarkupBackward(target)
    }
    changes.push({ from: info.markFrom, to: info.prefixEnd })
  }
  dispatch(state.update({ changes, scrollIntoView: true, userEvent: 'delete.backward' }))
  return true
}

/**
 * Markup-structure editing keys, tied to no command: markup-aware
 * Enter/Backspace (`@codemirror/lang-markdown`'s, with Backspace on an empty
 * list item handled by {@link deleteListMarkupBackward}) and list indentation.
 * `markdownEditorExtensions` installs these unconditionally.
 */
export const structuralKeymap: readonly KeyBinding[] = [
  { key: 'Enter', run: insertNewlineContinueMarkup },
  { key: 'Backspace', run: deleteListMarkupBackward },
  { key: 'Tab', run: indentMore, shift: indentLess },
]

/**
 * A standalone convenience for hosts assembling their own extension stacks:
 * the four command chords plus {@link structuralKeymap}. NOT installed by
 * `markdownEditorExtensions` — there the chords derive from each plugin's
 * command catalogue (`keys.ts`), so omitting a plugin removes its keys too.
 *
 * **Link insertion is `Mod-Shift-k`, not the `Mod-k` an editor would normally
 * take.** `mod+k` opens the command palette in the app this library was
 * written for and is a common shell chord elsewhere; binding it here would
 * shadow the host's chord.
 *
 * @experimental
 */
export const markdownKeymap: readonly KeyBinding[] = [
  { key: 'Mod-b', run: toggleBold },
  { key: 'Mod-i', run: toggleItalic },
  { key: 'Mod-Shift-k', run: insertLink },
  { key: 'Mod-s', run: saveDocument, preventDefault: true },
  ...structuralKeymap,
]
