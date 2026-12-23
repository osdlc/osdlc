/**
 * HTML blocks: `<details>` pairs render a {@link DetailsToggleWidget}
 * with the body folded through CodeMirror's fold state; every other HTMLBlock
 * renders an {@link HtmlBlockWidget} whose DOM is `renderToHtmlSync` output —
 * the markdown-render sanitize allowlist is the injection guarantee.
 *
 * Pair detection reads only HTMLBlock nodes from the syntax tree;
 * the regexes below classify tag text WITHIN a node's slice, never the
 * document. Markdown splits a details block at blank lines, so an opener and
 * its closer usually live in separate HTMLBlock nodes; nesting is resolved by
 * depth-counting details tags across the nodes in document order. A closer
 * followed by the next opener with no blank line between shares one node;
 * that node closes one pair and opens the next. An
 * UNCLOSED opener — and a stray closer block, whose sanitized render is
 * empty — is left as plain text (no widget), so the broken markup
 * stays visible and editable. Inline `HTMLTag` nodes are likewise left
 * plain: rendering a lone open tag would replace real text with an empty
 * element.
 *
 * The decorations ship from {@link htmlBlockField}, not the inline handler pass.
 *
 * Fold state is ephemeral view state. The `open` attribute is read once to
 * pick the INITIAL state and is never written back to the document.
 */

import {
  codeFolding,
  foldedRanges,
  foldEffect,
  syntaxTree,
  unfoldEffect,
} from '@codemirror/language'
import {
  EditorSelection,
  type EditorState,
  type Range,
  type StateCommand,
  StateField,
} from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view'
import type { Tree } from '@lezer/common'
import { renderToHtmlSync } from '@osdlc/markdown-render'
import type { EditorCommand } from '../commands/catalogue.ts'
import { lineTaker } from '../commands.ts'
import { activeLines } from '../decorations.ts'
import { defineEditorPlugin } from '../plugin.ts'
import { getMode, redrawEffect } from '../state.ts'
import { sliceWithoutContainers, treeAdvanced } from '../tree.ts'
import { BoundedCache } from './widget-support.ts'

/** Sanitized HTML per source text. */
const renderCache = new BoundedCache<string>(100)

function renderSanitized(source: string): string {
  const hit = renderCache.get(source)
  if (hit !== undefined) return hit
  const html = renderToHtmlSync(source)
  renderCache.set(source, html)
  return html
}

/** A matched `<details>`…`</details>` pair, in document positions. */
export interface DetailsPair {
  /**
   * Start of the opener: its HTMLBlock's start, or, for an opener that
   * follows a closer in the same block, the start of the opener's line (the
   * tag itself when it shares the closer's line). The `byOpener` key.
   */
  openerFrom: number
  /** End of the opener's HTMLBlock; a split pair's body starts here. */
  openerTo: number
  /** Start of the closer's HTMLBlock (`openerFrom` when self-contained). The `byCloser` key. */
  closerFrom: number
  /**
   * End of the closer's HTMLBlock, or of its `</details>` tag when that block
   * goes on to open the next pair.
   */
  closerTo: number
  /**
   * End of the closing `</details>` tag; `closerTo` when only whitespace
   * follows it in the closer block. Text after it is not part of the pair.
   */
  closerTagTo: number
  /** Opener and closer share one HTMLBlock (no blank line inside). */
  selfContained: boolean
  /** `<details open>`: chooses the initial fold state only; never written back. */
  initiallyOpen: boolean
  /** Inner source of the opener's `<summary>…</summary>`, `null` when absent. */
  summary: string | null
}

interface DetailsAnalysis {
  pairs: readonly DetailsPair[]
  byOpener: ReadonlyMap<number, DetailsPair>
  byCloser: ReadonlyMap<number, DetailsPair>
  /**
   * `from` of HTMLBlocks left as plain text: openers with no matching closer,
   * and blocks that begin with a stray `</details>` closer (their sanitized
   * render is empty, so a widget would make the text vanish).
   */
  plain: ReadonlySet<number>
  /**
   * Closer blocks that go on to open another details (`</details>` then
   * `<details>`, no blank line between): block `from` → the start of the
   * line that opener sits on. Only the part before it is the closer.
   */
  trailingFrom: ReadonlyMap<number, number>
}

/** Every details open/close tag, matched within one HTMLBlock's slice. */
const DETAILS_TAG = /<details(?:\s[^>]*)?\/?>|<\/details\s*>/gi
/** Does this HTMLBlock's slice begin as a details opener? */
const OPENS_AS_DETAILS = /^\s*<details(?:[\s/>]|$)/i
/** Text made only of details closers: what may precede a trailing opener. */
const LEADING_CLOSERS = /^(?:\s*<\/details\s*>)+\s*$/i
/** Does this HTMLBlock's slice begin as a details closer? */
const CLOSES_AS_DETAILS = /^\s*<\/details/i
/** Attribute text of the first `<details …>` tag in a slice. */
const OPENER_ATTRS = /<details((?:\s[^>]*)?)\/?>/i
const OPEN_ATTR = /(^|\s)open(\s|=|\/|$)/i
const SUMMARY = /<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>/i

const analysisCache = new WeakMap<Tree, DetailsAnalysis>()

/**
 * Doc position of `end`, an offset into a block's slice just past a closing
 * tag; the block's end when only whitespace follows.
 */
function tagEndIn(block: { from: number; to: number; slice: string }, end: number): number {
  return block.slice.slice(end).trim() === '' ? block.to : block.from + end
}

/**
 * Match details openers to closers by depth over the HTMLBlock nodes, in
 * document order. Cached per syntax tree, so the decoration field, the widget
 * toggle, and the initial-fold plugin all share one computation.
 */
export function detailsAnalysis(state: EditorState): DetailsAnalysis {
  const tree = syntaxTree(state)
  const cached = analysisCache.get(tree)
  if (cached) return cached

  interface Block {
    from: number
    to: number
    slice: string
  }
  const blocks: Block[] = []
  tree.iterate({
    enter(ref) {
      if (ref.name !== 'HTMLBlock') return
      blocks.push({ from: ref.from, to: ref.to, slice: state.sliceDoc(ref.from, ref.to) })
      return false
    },
  })

  /**
   * An opener on the stack. `from` is the block start, or for an opener that
   * follows a closer inside the same block (`</details>` then `<details>`
   * with no blank line between), the start of that opener's line (the tag
   * itself when it shares the closer's line).
   */
  interface Opener {
    block: Block
    from: number
    trailing: boolean
  }
  const pairs: DetailsPair[] = []
  const stack: Opener[] = []
  const paired = new Set<number>()
  const plain = new Set<number>()
  /** Per block, the end of its last paired closer tag. */
  const closedIn = new Map<number, number>()
  const trailingFrom = new Map<number, number>()
  for (const block of blocks) {
    DETAILS_TAG.lastIndex = 0
    for (let m = DETAILS_TAG.exec(block.slice); m; m = DETAILS_TAG.exec(block.slice)) {
      if (!m[0].startsWith('</')) {
        const before = block.slice.slice(0, m.index)
        const trailing =
          closedIn.has(block.from) && !plain.has(block.from) && LEADING_CLOSERS.test(before)
        const lineStart = before.lastIndexOf('\n') + 1
        const from = !trailing ? block.from : block.from + (lineStart > 0 ? lineStart : m.index)
        if (trailing && !trailingFrom.has(block.from)) trailingFrom.set(block.from, from)
        stack.push({ block, from, trailing })
        continue
      }
      const opener = stack.pop()
      // A stray closer, an opener already paired (two openers in one node),
      // or a details buried inside a non-details block (e.g. a <div> that
      // contains a balanced pair) all fail to pair. A failed closer whose own
      // block BEGINS as a closer stays plain text; a closer buried in other
      // markup falls through to the generic render, which keeps that markup
      // visible.
      if (
        !opener ||
        paired.has(opener.from) ||
        (!opener.trailing && !OPENS_AS_DETAILS.test(opener.block.slice))
      ) {
        // A block that already closed a pair is not a stray closer block,
        // even when a stray `</details>` follows inside it.
        if (CLOSES_AS_DETAILS.test(block.slice) && !closedIn.has(block.from)) {
          plain.add(block.from)
        }
        continue
      }
      paired.add(opener.from)
      if (!trailingFrom.has(block.from))
        closedIn.set(block.from, block.from + m.index + m[0].length)
      const openerSlice = opener.block.slice.slice(opener.from - opener.block.from)
      const attrs = OPENER_ATTRS.exec(openerSlice)?.[1] ?? ''
      const rawSummary = SUMMARY.exec(openerSlice)?.[1]?.trim()
      pairs.push({
        openerFrom: opener.from,
        openerTo: opener.block.to,
        closerFrom: opener.block === block ? opener.from : block.from,
        closerTo: block.to,
        closerTagTo: tagEndIn(block, m.index + m[0].length),
        selfContained: opener.block === block,
        initiallyOpen: OPEN_ATTR.test(attrs),
        summary: rawSummary ? rawSummary : null,
      })
    }
  }

  const byOpener = new Map<number, DetailsPair>()
  const byCloser = new Map<number, DetailsPair>()
  for (const pair of pairs) {
    // A closer block that goes on to open the next pair ends, for this pair,
    // at its closer tag: the fold and hide must leave that opener alone.
    const closeEnd = trailingFrom.has(pair.closerFrom) ? closedIn.get(pair.closerFrom) : undefined
    if (!pair.selfContained && closeEnd !== undefined) {
      pair.closerTo = closeEnd
    }
    byOpener.set(pair.openerFrom, pair)
    if (!pair.selfContained && !byCloser.has(pair.closerFrom)) byCloser.set(pair.closerFrom, pair)
  }
  for (const opener of stack) {
    if (!opener.trailing && !paired.has(opener.from) && OPENS_AS_DETAILS.test(opener.block.slice))
      plain.add(opener.from)
  }

  const analysis: DetailsAnalysis = { pairs, byOpener, byCloser, plain, trailingFrom }
  analysisCache.set(tree, analysis)
  return analysis
}

/**
 * The foldable body range of a split pair, ending at its closing tag;
 * `null` for a self-contained one.
 */
export function detailsFoldRange(pair: DetailsPair): { from: number; to: number } | null {
  return pair.selfContained ? null : { from: pair.openerTo, to: pair.closerTagTo }
}

/**
 * The folds anchored at the body's start (`openerTo`). Matched on `from`
 * only: an edit near the closer can drift a recorded fold's end away from
 * the recomputed `closerTagTo`, and an exact-match lookup would then report
 * "open" over a still-folded body. A nested pair's fold never matches — its
 * body starts at ITS opener's end, a different position.
 */
function bodyFolds(
  state: EditorState,
  range: { from: number; to: number },
): { from: number; to: number }[] {
  const spans: { from: number; to: number }[] = []
  foldedRanges(state).between(range.from, range.to, (from, to) => {
    if (from === range.from) spans.push({ from, to })
  })
  return spans
}

/** Is the pair's body currently folded? Always `false` when self-contained. */
export function detailsFolded(state: EditorState, pair: DetailsPair): boolean {
  const range = detailsFoldRange(pair)
  return range !== null && bodyFolds(state, range).length > 0
}

/**
 * Toggle the body fold of the pair whose opener starts at `openerFrom`
 * ({@link DetailsPair.openerFrom}). Fold state only — the document never changes. `false` for an
 * unknown opener or a self-contained pair (its widget toggles natively).
 * Unfolding removes the spans actually recorded, which may have drifted from
 * the recomputed body range (see {@link bodyFolds}).
 */
export function toggleDetailsFold(view: EditorView, openerFrom: number): boolean {
  const pair = detailsAnalysis(view.state).byOpener.get(openerFrom)
  if (!pair) return false
  const range = detailsFoldRange(pair)
  if (!range) return false
  const folds = bodyFolds(view.state, range)
  const effects = folds.length ? folds.map((span) => unfoldEffect.of(span)) : [foldEffect.of(range)]
  view.dispatch({ effects: [...effects, redrawEffect.of(null)] })
  return true
}

/**
 * Applies the default fold to each pair exactly once: no `open` attribute →
 * start folded. Dispatching inside an update is illegal, so folds are
 * scheduled with `queueMicrotask`, guarded against a destroyed view.
 * Initialized openers are tracked by position (mapped through changes) so a
 * user's unfold is not re-folded, also when an edit replaces the opener tag.
 */
const initialFolds = ViewPlugin.fromClass(
  class {
    private seen = new Set<number>()
    private queued = false
    private destroyed = false

    constructor(private readonly view: EditorView) {
      this.schedule()
    }

    update(update: ViewUpdate): void {
      if (update.docChanged) {
        // assoc 1: text inserted at an opener's start pushes the opener
        // along, and its remembered position has to travel with it.
        this.seen = new Set(Array.from(this.seen, (pos) => update.changes.mapPos(pos, 1)))
      }
      this.schedule()
    }

    destroy(): void {
      this.destroyed = true
    }

    private schedule(): void {
      if (this.queued) return
      this.queued = true
      queueMicrotask(() => {
        this.queued = false
        if (!this.destroyed) this.apply()
      })
    }

    private apply(): void {
      // Some hosts (happy-dom among them) drain microtasks while an update is
      // still in progress, where dispatching throws; retry on a macrotask.
      const updateState = (this.view as unknown as { updateState?: number }).updateState
      if (updateState !== undefined && updateState !== 0) {
        setTimeout(() => {
          if (!this.destroyed) this.apply()
        }, 0)
        return
      }
      const state = this.view.state
      // Folding markdown source would hide it; init only while previewing.
      // Effective mode, so the large-file force also blocks it. Pairs stay
      // untracked outside live mode so a later live switch inits them.
      if (getMode(state) !== 'live') return
      const effects = []
      for (const pair of detailsAnalysis(state).pairs) {
        if (pair.selfContained || this.seen.has(pair.openerFrom)) continue
        this.seen.add(pair.openerFrom)
        const range = detailsFoldRange(pair)
        if (range && !pair.initiallyOpen && !detailsFolded(state, pair)) {
          effects.push(foldEffect.of(range))
        }
      }
      if (effects.length) this.view.dispatch({ effects: [...effects, redrawEffect.of(null)] })
    }
  },
)

/**
 * Replaces a details opener block: chevron + summary for a split pair (the
 * chevron click toggles the body fold), or the whole sanitized `<details>`
 * element for a self-contained pair (native disclosure, nothing to fold).
 * Other text in a split opener's block is body: it renders below
 * the header while the pair is open. Summary and body render through the
 * sanitized pipeline, never as raw document text.
 */
export class DetailsToggleWidget extends WidgetType {
  constructor(
    /** The opener HTMLBlock's slice; covers `summary` for `eq`. */
    readonly source: string,
    readonly summary: string | null,
    /** Rendered state: unfolded (split) or the `open` attribute (self-contained). */
    readonly open: boolean,
    readonly openerFrom: number,
    readonly selfContained: boolean,
  ) {
    super()
  }

  override eq(other: DetailsToggleWidget): boolean {
    return (
      other.source === this.source &&
      other.open === this.open &&
      other.openerFrom === this.openerFrom &&
      other.selfContained === this.selfContained
    )
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('span')
    // `markdown-render` as well as the widget class: the renderer's styles are
    // scoped to that root — see the note in `tables.ts`.
    wrap.className = 'cm-details-widget markdown-render'
    if (this.selfContained) {
      // The sanitized render of the whole node is already a native
      // `<details>`; its own marker is the affordance.
      wrap.classList.add('cm-details-self')
      wrap.innerHTML = renderSanitized(this.source).trim()
      return wrap
    }
    const header = document.createElement('span')
    header.className = 'cm-details-header'
    const chevron = document.createElement('span')
    chevron.className = `cm-details-chevron${this.open ? ' cm-details-open' : ''}`
    chevron.textContent = '▸'
    header.appendChild(chevron)
    const summary = document.createElement('span')
    summary.className = 'cm-details-summary'
    if (this.summary === null) summary.textContent = 'Details'
    else summary.innerHTML = renderSanitized(this.summary).trim()
    header.appendChild(summary)
    header.addEventListener('mousedown', (event) => event.preventDefault())
    header.addEventListener('click', (event) => {
      event.preventDefault()
      toggleDetailsFold(view, this.openerFrom)
    })
    wrap.appendChild(header)
    const rest = this.open ? openerBodyText(this.source) : ''
    if (rest.trim() !== '') {
      const body = document.createElement('div')
      body.className = 'cm-details-body'
      body.innerHTML = renderSanitized(rest).trim()
      wrap.appendChild(body)
    }
    return wrap
  }
}

/** The opener slice without its `<details>` tag and its `<summary>` element. */
function openerBodyText(source: string): string {
  const tag = OPENER_ATTRS.exec(source)
  if (!tag) return ''
  const start = tag.index + tag[0].length
  const summary = SUMMARY.exec(source)
  if (!summary || summary.index < start) return source.slice(start)
  return source.slice(start, summary.index) + source.slice(summary.index + summary[0].length)
}

/**
 * End of the hidden span of a paired closer block: its last `</details>` tag
 * (several when nested pairs close together). Text after the tag stays
 * visible.
 */
function closerHideTo(state: EditorState, from: number, to: number): number {
  const block = { from, to, slice: state.sliceDoc(from, to) }
  let end = block.slice.length
  DETAILS_TAG.lastIndex = 0
  for (let m = DETAILS_TAG.exec(block.slice); m; m = DETAILS_TAG.exec(block.slice)) {
    if (m[0].startsWith('</')) end = m.index + m[0].length
  }
  return tagEndIn(block, end)
}

/** A generic HTML block, replaced by its sanitized render. */
export class HtmlBlockWidget extends WidgetType {
  constructor(readonly source: string) {
    super()
  }

  override eq(other: HtmlBlockWidget): boolean {
    return other.source === this.source
  }

  override toDOM(): HTMLElement {
    const wrap = document.createElement('span')
    wrap.className = 'cm-html-block-widget markdown-render'
    // Sanitized by renderToHtmlSync's allowlist; never raw document text.
    // Trimmed at the injection site — see the note in `tables.ts`.
    wrap.innerHTML = renderSanitized(this.source).trim()
    return wrap
  }
}

const DETAILS_OPEN_TEXT = '<details>'
const SUMMARY_OPEN_TEXT = '<summary>'
const SUMMARY_PLACEHOLDER = 'Details'

/**
 * Wrap each selection's lines in a details block, as pure insertions before
 * the first selected line and after the last (swap-writer rule: the selected
 * bytes themselves are never rewritten). Blank lines frame the body so it
 * parses as markdown, and one follows the closer when a text line would. The
 * placeholder summary text ends up selected. An empty selection wraps the
 * current line.
 */
export const wrapInDetails: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false
  const br = state.lineBreak
  const openText = `${DETAILS_OPEN_TEXT}${br}${SUMMARY_OPEN_TEXT}${SUMMARY_PLACEHOLDER}</summary>${br}${br}`
  const closeText = `${br}${br}</details>`
  // Doc positions count every line break as length 1, whatever `br` is.
  const summaryStart = DETAILS_OPEN_TEXT.length + 1 + SUMMARY_OPEN_TEXT.length
  const takeLines = lineTaker(state)
  const spec = state.changeByRange((range) => {
    const lines = takeLines(range)
    const firstLine = lines[0]
    const lastLine = lines.at(-1)
    // Several cursors on one line wrap it once.
    if (!firstLine || !lastLine) return { range }
    // A text line right after `</details>` would continue the closer's HTML
    // block (it runs to a blank line), hiding that line and leaving it
    // unparsed; a blank line after the closer keeps it markdown.
    const textFollows =
      lastLine.number < state.doc.lines && state.doc.line(lastLine.number + 1).text.trim() !== ''
    return {
      changes: [
        { from: firstLine.from, insert: openText },
        { from: lastLine.to, insert: textFollows ? `${closeText}${br}` : closeText },
      ],
      range: EditorSelection.range(
        firstLine.from + summaryStart,
        firstLine.from + summaryStart + SUMMARY_PLACEHOLDER.length,
      ),
    }
  })
  dispatch(state.update(spec, { userEvent: 'input', scrollIntoView: true }))
  return true
}

const detailsBlock: EditorCommand = {
  id: 'block.details',
  label: 'Details block',
  icon: 'i-lucide-list-collapse',
  group: 'block',
  scope: 'block',
  isActive: (state) => {
    const { head } = state.selection.main
    return detailsAnalysis(state).pairs.some(
      (pair) => head >= pair.openerFrom && head <= pair.closerTo,
    )
  },
  run: wrapInDetails,
  slash: {
    keywords: ['details', 'collapse', 'collapsible', 'toggle', 'disclosure'],
    detail: 'Wrap the selection in a collapsible details block',
  },
}

/**
 * Every HTML-block decoration for `state`: opener widgets, closer hides, and
 * generic sanitized widgets. Live mode only; a block whose lines intersect a
 * selection range stays raw for editing, same as the engine's own
 * suppression. Pure, for headless tests; {@link htmlBlockField} is the wired
 * form.
 */
export function buildHtmlBlockDecorations(state: EditorState): DecorationSet {
  // Effective mode: the large-file force blanks this layer too.
  if (getMode(state) !== 'live') return Decoration.none
  const active = activeLines(state)
  const suppressed = (from: number, to: number): boolean => {
    const first = state.doc.lineAt(from).number
    const last = state.doc.lineAt(to).number
    for (let n = first; n <= last; n++) if (active.has(n)) return true
    return false
  }
  const analysis = detailsAnalysis(state)
  const decos: Range<Decoration>[] = []
  // Inside a blockquote or list item, every line after the first still
  // carries its container prefix; the renderer would show it as text.
  const source = (from: number, to: number): string =>
    sliceWithoutContainers(state, from, to, from - state.doc.lineAt(from).from)
  syntaxTree(state).iterate({
    enter(ref) {
      if (ref.name !== 'HTMLBlock') return
      if (!suppressed(ref.from, ref.to)) {
        const pair = analysis.byOpener.get(ref.from)
        if (pair) {
          const widget = new DetailsToggleWidget(
            source(ref.from, ref.to),
            pair.summary,
            pair.selfContained ? pair.initiallyOpen : !detailsFolded(state, pair),
            pair.openerFrom,
            pair.selfContained,
          )
          decos.push(Decoration.replace({ widget, obsKind: 'widget' }).range(ref.from, ref.to))
        } else if (analysis.byCloser.has(ref.from)) {
          // A closer block that opens the next pair hides only its paired
          // closer line(s), not a stray closer after them; the opener gets its
          // own widget (or stays text). Otherwise the hide ends at the block's
          // last closing tag, so text after it stays visible.
          const rest = analysis.trailingFrom.get(ref.from) ?? ref.to
          const closerTo = analysis.byCloser.get(ref.from)!.closerTo
          const hideTo =
            rest < ref.to
              ? Math.min(rest, state.doc.lineAt(closerTo).to + 1)
              : closerHideTo(state, ref.from, ref.to)
          decos.push(Decoration.replace({ obsKind: 'hide' }).range(ref.from, hideTo))
          const next = rest < ref.to ? analysis.byOpener.get(rest) : undefined
          if (next) {
            const widget = new DetailsToggleWidget(
              source(rest, ref.to),
              next.summary,
              next.selfContained ? next.initiallyOpen : !detailsFolded(state, next),
              next.openerFrom,
              next.selfContained,
            )
            decos.push(Decoration.replace({ widget, obsKind: 'widget' }).range(rest, ref.to))
          }
        } else if (!analysis.plain.has(ref.from)) {
          // Unclosed openers and stray closers stay plain text (header comment).
          const widget = new HtmlBlockWidget(source(ref.from, ref.to))
          decos.push(Decoration.replace({ widget, obsKind: 'widget' }).range(ref.from, ref.to))
        }
      }
      return false
    },
  })
  return Decoration.set(decos, true)
}

/**
 * A StateField, not part of the inline-handler pass: HTMLBlock replacements
 * cross line breaks, which only field-provided decorations may do.
 *
 * Fold effects are a rebuild trigger in their own right: the opener widget's
 * chevron reads the fold state, and CodeMirror's own affordances — the fold
 * placeholder, `foldAll`/`unfoldAll`, the fold gutter — dispatch a fold or
 * unfold with no redraw effect and no doc or selection change.
 */
export const htmlBlockField = StateField.define<DecorationSet>({
  create: (state) => buildHtmlBlockDecorations(state),
  update(deco, tr) {
    if (
      tr.docChanged ||
      tr.selection ||
      tr.reconfigured ||
      treeAdvanced(tr) ||
      tr.effects.some((e) => e.is(redrawEffect) || e.is(foldEffect) || e.is(unfoldEffect))
    ) {
      return buildHtmlBlockDecorations(tr.state)
    }
    return deco
  },
  provide: (field) => EditorView.decorations.from(field),
})

export const htmlBlocksPlugin = defineEditorPlugin({
  id: 'core.html-blocks',
  commands: [detailsBlock],
  theme: EditorView.theme({
    '.cm-details-widget': { display: 'inline-block', width: '100%' },
    '.cm-details-header': {
      display: 'inline-flex',
      alignItems: 'baseline',
      gap: '0.35em',
      cursor: 'pointer',
      fontWeight: '600',
    },
    '.cm-details-chevron': {
      display: 'inline-block',
      color: 'var(--markdown-muted, #656d76)',
      transition: 'transform 80ms ease',
      userSelect: 'none',
    },
    '.cm-details-chevron.cm-details-open': { transform: 'rotate(90deg)' },
    '.cm-details-summary p': { display: 'inline', margin: '0' },
    '.cm-html-block-widget': { display: 'inline-block', width: '100%' },
  }),
  extensions: [codeFolding(), htmlBlockField, initialFolds],
})
