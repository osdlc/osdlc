/**
 * Callouts: `> [!type]` blockquotes get accent line chrome, hidden quote
 * markers, and a title widget replacing the `[!type]` token. Owns the
 * block.quote and block.callout toggle commands.
 */

import { syntaxTree } from '@codemirror/language'
import type { ChangeSpec, EditorState, StateCommand } from '@codemirror/state'
import { WidgetType } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { changeByRangeCommand, quoteMarkAt, selectionEnd, toggleBlockquote } from '../commands.ts'
import type { EditorCommand } from '../commands/catalogue.ts'
import { defineEditorPlugin } from '../plugin.ts'
import { enclosing } from '../tree.ts'

/**
 * Matches the `[!type]` opener on a callout's first line. Exception to the tree-only rule:
 * this inspects the first-line text of a Blockquote node the tree already
 * found, which is content classification, not structural parsing.
 */
const CALLOUT_HEAD = /^\[!([A-Za-z][\w-]*)\]([-+])?(\s+\S.*)?\s*$/

/**
 * Obsidian type aliases folded onto the six accent groups that
 * `@osdlc/markdown-render/theme.css` defines.
 */
const CALLOUT_ACCENTS = new Map(
  Object.entries({
    note: 'note',
    info: 'info',
    todo: 'info',
    tip: 'tip',
    hint: 'tip',
    important: 'tip',
    success: 'tip',
    check: 'tip',
    done: 'tip',
    warning: 'warning',
    caution: 'warning',
    attention: 'warning',
    danger: 'danger',
    error: 'danger',
    bug: 'danger',
    failure: 'danger',
    missing: 'danger',
    quote: 'quote',
    cite: 'quote',
    abstract: 'quote',
    summary: 'quote',
    example: 'quote',
  }),
)

/**
 * The glyph an unrecognized accent falls back to. Named rather than reached
 * for through `CALLOUT_ICONS.note`, which the table's index signature makes
 * no more certain than any other key.
 */
const CALLOUT_ICON_FALLBACK = '✎'

const CALLOUT_ICONS: Record<string, string> = {
  note: CALLOUT_ICON_FALLBACK,
  info: 'i',
  tip: '✓',
  warning: '!',
  danger: '✕',
  quote: '❝',
}

/**
 * Replaces the `[!type]` token on a callout's first line: a small icon badge,
 * plus the capitalized type name when the callout has no custom title (a
 * custom title stays in the document text and is styled by a mark).
 */
export class CalloutTitleWidget extends WidgetType {
  constructor(
    /** Canonical accent group: note|info|tip|warning|danger|quote. */
    readonly accent: string,
    /** The raw type as written, e.g. `caution`. */
    readonly type: string,
    readonly hasCustomTitle: boolean,
  ) {
    super()
  }

  override eq(other: CalloutTitleWidget): boolean {
    return (
      other.accent === this.accent &&
      other.type === this.type &&
      other.hasCustomTitle === this.hasCustomTitle
    )
  }

  override toDOM(): HTMLElement {
    const wrap = document.createElement('span')
    wrap.className = `cm-callout-title-widget cm-callout-${this.accent}`
    const icon = document.createElement('span')
    icon.className = 'cm-callout-icon'
    icon.textContent = CALLOUT_ICONS[this.accent] ?? CALLOUT_ICON_FALLBACK
    wrap.appendChild(icon)
    if (!this.hasCustomTitle) {
      const label = document.createElement('span')
      label.className = 'cm-callout-type'
      label.textContent = this.type.charAt(0).toUpperCase() + this.type.slice(1)
      wrap.appendChild(label)
    }
    return wrap
  }
}

/** The callout Blockquote enclosing `[from, to]`, or null for a plain quote. */
function calloutAt(state: EditorState, from: number, to: number): SyntaxNode | null {
  const quote = enclosing(state, from, to, 'Blockquote')
  const mark = quote?.getChild('QuoteMark')
  if (!quote || !mark) return null
  const line = state.doc.lineAt(quote.from)
  const headFrom = state.sliceDoc(mark.to, mark.to + 1) === ' ' ? mark.to + 1 : mark.to
  return CALLOUT_HEAD.test(state.sliceDoc(headFrom, line.to)) ? quote : null
}

/**
 * Toggle a `> [!note]` callout. Wrapping inserts a header line above the
 * selection and quotes its lines; unwrapping strips the enclosing callout's
 * quote marks and drops the header line (a custom title survives as text;
 * a list marker sharing the header line survives too).
 */
export const toggleCallout: StateCommand = changeByRangeCommand((state, range, lines) => {
  const callout = calloutAt(state, range.from, selectionEnd(state, range))
  if (!callout) {
    // `state.lineBreak`, not '\n': an inserted string is split on the
    // `lineSeparator` facet, so a literal '\n' lands as a raw character inside
    // a line of a CRLF document instead of breaking it.
    const specs: ChangeSpec[] = [{ from: lines[0]!.from, insert: `> [!note]${state.lineBreak}` }]
    for (const line of lines) specs.push({ from: line.from, insert: '> ' })
    return specs
  }
  const firstLine = state.doc.lineAt(callout.from)
  const lastLine = state.doc.lineAt(callout.to)
  const mark = callout.getChild('QuoteMark')
  if (!mark) return []
  const headFrom = state.sliceDoc(mark.to, mark.to + 1) === ' ' ? mark.to + 1 : mark.to
  const head = CALLOUT_HEAD.exec(state.sliceDoc(headFrom, firstLine.to))
  const rawType = head?.[1]
  if (!head || !rawType) return []
  const specs: ChangeSpec[] = []
  const tokenEnd = headFrom + `[!${rawType}]`.length + (head[2] ? 1 : 0)
  let restFrom = firstLine.number + 1
  if (head[3]) {
    // Custom title: keep it as plain text, drop marker + token + the space between.
    const spaceAfter = state.sliceDoc(tokenEnd, tokenEnd + 1) === ' ' ? 1 : 0
    specs.push({ from: mark.from, to: tokenEnd + spaceAfter })
  } else if (!/\S/.test(state.sliceDoc(firstLine.from, mark.from))) {
    specs.push({ from: firstLine.from, to: Math.min(firstLine.to + 1, state.doc.length) })
  } else {
    // The header line also carries a container's marker (`- > [!note]`):
    // keep that prefix and join the second line's content onto it, through
    // the callout's own quote mark (found at the header mark's column).
    const column = mark.from - firstLine.from
    const second = firstLine.number < lastLine.number ? state.doc.line(firstLine.number + 1) : null
    const secondMark =
      second && second.from + column < second.to
        ? syntaxTree(state).resolveInner(second.from + column, 1)
        : null
    if (second && secondMark?.name === 'QuoteMark' && secondMark.from === second.from + column) {
      const to =
        state.sliceDoc(secondMark.to, secondMark.to + 1) === ' ' ? secondMark.to + 1 : secondMark.to
      specs.push({ from: mark.from, to })
      restFrom = second.number + 1
    } else {
      specs.push({ from: mark.from, to: firstLine.to })
    }
  }
  for (let n = restFrom; n <= lastLine.number; n++) {
    const quoteMark = quoteMarkAt(state, state.doc.line(n))
    if (quoteMark) specs.push(quoteMark)
  }
  return specs
})

const blockQuote: EditorCommand = {
  id: 'block.quote',
  label: 'Quote',
  icon: 'i-lucide-quote',
  group: 'block',
  scope: 'block',
  run: toggleBlockquote,
  isActive: (state) => {
    const { main } = state.selection
    return enclosing(state, main.from, selectionEnd(state, main), 'Blockquote') !== null
  },
  slash: { keywords: ['blockquote', 'cite'], detail: '> quote' },
}

const blockCallout: EditorCommand = {
  id: 'block.callout',
  label: 'Callout',
  icon: 'i-lucide-megaphone',
  group: 'block',
  scope: 'block',
  run: toggleCallout,
  isActive: (state) => {
    const { main } = state.selection
    return calloutAt(state, main.from, selectionEnd(state, main)) !== null
  },
  slash: { keywords: ['note', 'admonition', 'aside'], detail: '> [!note] callout' },
}

export const calloutsPlugin = defineEditorPlugin({
  id: 'core.callouts',
  commands: [blockQuote, blockCallout],
  inline: {
    Blockquote: (ref, cx) => {
      const { state } = cx
      // Continuation `>` marks nest inside the Paragraph node, so collect
      // every QuoteMark in the subtree, not just direct children.
      const quoteMarks: { from: number; to: number }[] = []
      ref.node.cursor().iterate((n) => {
        if (n.name === 'QuoteMark') quoteMarks.push({ from: n.from, to: n.to })
      })
      const firstMark = quoteMarks[0]
      if (!firstMark) return
      const firstLine = state.doc.lineAt(ref.from)
      const headFrom =
        state.sliceDoc(firstMark.to, firstMark.to + 1) === ' ' ? firstMark.to + 1 : firstMark.to
      const head = CALLOUT_HEAD.exec(state.sliceDoc(headFrom, firstLine.to))
      // Group 1 is required by the pattern, so it is there whenever the
      // match is; folding it into the miss check costs no extra branch.
      const rawType = head?.[1]
      if (!head || !rawType) return

      const type = rawType.toLowerCase()
      const accent = CALLOUT_ACCENTS.get(type) ?? 'note'
      const customTitle = head[3]?.trim()
      const tokenEnd = headFrom + `[!${rawType}]`.length + (head[2] ? 1 : 0)
      // The `[!type]` token also parses as a shortcut-reference Link; the
      // claim makes the generic Link handler skip it.
      cx.claim(headFrom, tokenEnd)

      if (cx.mode === 'live') {
        const lastLine = state.doc.lineAt(ref.to)
        for (let n = firstLine.number; n <= lastLine.number; n++) {
          const l = state.doc.line(n)
          cx.line(
            l.from,
            `cm-callout-line cm-callout-${accent}${n === firstLine.number ? ' cm-callout-title-line' : ''}`,
          )
        }
        for (const qm of quoteMarks) {
          const spaceAfter = state.sliceDoc(qm.to, qm.to + 1) === ' ' ? 1 : 0
          cx.hide(qm.from, qm.to + spaceAfter)
        }
        const spaceAfterToken =
          state.sliceDoc(tokenEnd, tokenEnd + 1) === ' ' && customTitle ? 1 : 0
        cx.widget(
          headFrom,
          tokenEnd + spaceAfterToken,
          new CalloutTitleWidget(accent, type, Boolean(customTitle)),
        )
        if (customTitle) cx.mark(tokenEnd, firstLine.to, 'cm-callout-title')
      }
    },
  },
})
