/**
 * The live-preview decoration engine.
 *
 * One pure builder ({@link buildInlineDecorations}) walks the Lezer syntax
 * tree over a set of ranges and dispatches each node to the inline handlers
 * the compiled plugin set registered for its name, collecting in one pass:
 *
 * - mark decorations (styling: bold, italic, headings, wikilinks, tags, ...)
 * - line decorations (heading sizes, callout chrome, code-fence background)
 * - replace decorations ("hides": hidden markup, widget substitutions)
 *
 * Hides and widgets only apply in `'live'` mode and are suppressed on any
 * line intersecting a selection range, so markup reappears for editing.
 * Marks and line decorations apply in both modes, unless the plugin adds them
 * in `'live'` only, as callouts and code fences do.
 *
 * A second builder ({@link buildBlockDecorations}) dispatches to the block
 * handlers to compute widgets that render BELOW their line, shipped from a
 * StateField. The inline builder is wired into a ViewPlugin over
 * `view.visibleRanges`.
 *
 * Every decision here reads `syntaxTree(state)` — the document is
 * never regex-parsed for structure.
 */

import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Range, RangeSet, StateField } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view'
import type { SyntaxNodeRef } from '@lezer/common'
import { type BlockContext, type InlineContext, pluginsFacet } from './plugin.ts'
import { getMode, modeFacet, modeForced, optionsFacet, redrawEffect } from './state.ts'
import { treeAdvanced } from './tree.ts'

/** The set of 1-based line numbers intersecting any selection range. */
export function activeLines(state: EditorState): Set<number> {
  const lines = new Set<number>()
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number
    const last = state.doc.lineAt(range.to).number
    for (let n = first; n <= last; n++) lines.add(n)
  }
  return lines
}

interface BuildRange {
  from: number
  to: number
}

/**
 * Build every mark, line, and replace decoration for the given ranges, which
 * must be sorted and disjoint, as `view.visibleRanges` is.
 * Reads mode, options, and the plugin set from the state's facets. Pure: no
 * view required, which is what makes the whole live-preview behavior
 * testable headless.
 */
export function buildInlineDecorations(
  state: EditorState,
  ranges: readonly BuildRange[],
): DecorationSet {
  // Large-file guard: decorate nothing at all, before any tree walk.
  if (modeForced(state) !== null) return Decoration.none
  const mode = getMode(state)
  const options = state.facet(optionsFacet)
  const compiled = state.facet(pluginsFacet)
  const live = mode === 'live'
  const active = activeLines(state)

  const marks: Range<Decoration>[] = []
  const lines: Range<Decoration>[] = []
  const hides: Range<Decoration>[] = []
  const claims: BuildRange[] = []

  const suppressed = (from: number, to: number): boolean => {
    const first = state.doc.lineAt(from).number
    const last = state.doc.lineAt(to).number
    for (let n = first; n <= last; n++) if (active.has(n)) return true
    return false
  }

  const cx: InlineContext = {
    state,
    mode,
    options,
    active: false,
    mark(from, to, className) {
      if (from < to)
        marks.push(Decoration.mark({ class: className, obsKind: 'mark' }).range(from, to))
    },
    line(pos, className) {
      lines.push(
        Decoration.line({ class: className, obsKind: 'line' }).range(state.doc.lineAt(pos).from),
      )
    },
    hide(from, to) {
      if (!live || from >= to || suppressed(from, to)) return
      // CodeMirror rejects a plugin replace decoration that covers a line
      // break, and a link's destination may start on the next line: hide
      // each line's share of the range and leave the breaks.
      for (let pos = from; pos < to;) {
        const lineTo = Math.min(state.doc.lineAt(pos).to, to)
        if (pos < lineTo) hides.push(Decoration.replace({ obsKind: 'hide' }).range(pos, lineTo))
        pos = lineTo + 1
      }
    },
    widget(from, to, widget) {
      if (!live || suppressed(from, to)) return
      // One widget can't be split per line; one that would replace a line
      // break (which CodeMirror rejects from a plugin) is dropped.
      if (state.doc.lineAt(from).number !== state.doc.lineAt(to).number) return
      if (from === to) {
        hides.push(Decoration.widget({ widget, side: 1, obsKind: 'widget' }).range(from))
      } else {
        hides.push(Decoration.replace({ widget, obsKind: 'widget' }).range(from, to))
      }
    },
    claim(from, to) {
      claims.push({ from, to })
    },
    claimed(from, to) {
      return claims.some((claim) => from >= claim.from && to <= claim.to)
    },
  }

  // CodeMirror splits the viewport where a long replacement hides text (a
  // link's URL, say), so one node can lie in two ranges. Its handlers run in
  // the first; `skipped` keeps their "no children" answer for the next.
  let doneTo = -1
  let rangeTo = -1
  const skipped = new Set<string>()
  const keyOf = (ref: SyntaxNodeRef): string => `${ref.name} ${ref.from} ${ref.to}`

  const enter = (ref: SyntaxNodeRef): boolean | void => {
    const handlers = compiled.inline.get(ref.name)
    if (!handlers) return
    if (ref.from <= doneTo) return skipped.has(keyOf(ref)) ? false : undefined
    cx.active = suppressed(ref.from, ref.to)
    let skipChildren = false
    for (const handler of handlers) {
      if (handler(ref, cx) === false) skipChildren = true
    }
    if (skipChildren) {
      if (ref.to >= rangeTo) skipped.add(keyOf(ref))
      return false
    }
  }

  const tree = syntaxTree(state)
  for (const range of ranges) {
    rangeTo = range.to
    tree.iterate({ from: range.from, to: range.to, enter })
    doneTo = range.to
  }

  // Replace decorations must never partially overlap. The single tree pass
  // already keeps them disjoint (full-node replacements skip their children),
  // but guard defensively: sort, then drop any range starting inside an
  // earlier one.
  hides.sort((a, b) => a.from - b.from || a.to - b.to)
  const cleaned: Range<Decoration>[] = []
  let lastTo = -1
  for (const h of hides) {
    if (h.from < lastTo) continue
    cleaned.push(h)
    lastTo = Math.max(lastTo, h.to)
  }

  return Decoration.set([...marks, ...lines, ...cleaned], true)
}

/**
 * Compute the block widgets the plugins' block handlers place below their
 * line (image embeds, markdown images, transclusions). Whole-document: block
 * widgets must come from a StateField, which has no viewport.
 */
export function buildBlockDecorations(state: EditorState): DecorationSet {
  // Large-file guard: decorate nothing at all, before any tree walk.
  if (modeForced(state) !== null) return Decoration.none
  const mode = getMode(state)
  const options = state.facet(optionsFacet)
  const compiled = state.facet(pluginsFacet)
  if (mode !== 'live') return Decoration.none
  const active = activeLines(state)
  const widgets: Range<Decoration>[] = []

  const cx: BlockContext = {
    state,
    mode,
    options,
    place(pos, decoration) {
      if (active.has(state.doc.lineAt(pos).number)) return
      widgets.push(decoration.range(pos))
    },
  }

  syntaxTree(state).iterate({
    enter(ref) {
      const handlers = compiled.block.get(ref.name)
      if (!handlers) return
      let skipChildren = false
      for (const handler of handlers) {
        if (handler(ref, cx) === false) skipChildren = true
      }
      if (skipChildren) return false
    },
  })

  return RangeSet.of(widgets, true)
}

/**
 * The ViewPlugin computing inline decorations over the visible ranges.
 * Recomputes on document, selection, viewport, mode, parse progress,
 * reconfigure, or an explicit {@link redrawEffect}.
 */
export const livePreviewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet

    constructor(view: EditorView) {
      this.decorations = buildInlineDecorations(view.state, view.visibleRanges)
    }

    update(update: ViewUpdate): void {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        treeAdvanced(update) ||
        // Raw facet on purpose: a large-file force flip rides either a doc
        // change or a reconfigure (separator swap), both checked here.
        update.state.facet(modeFacet) !== update.startState.facet(modeFacet) ||
        update.transactions.some(
          (tr) => tr.reconfigured || tr.effects.some((e) => e.is(redrawEffect)),
        )
      ) {
        this.decorations = buildInlineDecorations(update.view.state, update.view.visibleRanges)
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

/**
 * Block widgets live in a StateField because they change the vertical
 * layout, which CodeMirror requires to be known before the viewport is
 * computed.
 */
export const blockWidgetField = StateField.define<DecorationSet>({
  create: (state) => buildBlockDecorations(state),
  update(deco, tr) {
    if (
      tr.docChanged ||
      tr.selection ||
      tr.reconfigured ||
      treeAdvanced(tr) ||
      tr.effects.some((e) => e.is(redrawEffect))
    ) {
      return buildBlockDecorations(tr.state)
    }
    return deco
  },
  provide: (field) => EditorView.decorations.from(field),
})
