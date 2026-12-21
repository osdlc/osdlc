/**
 * KaTeX math widgets over the `mathSyntax` Lezer nodes.
 *
 * `InlineMath` renders through the inline pass; `BlockMath` renders through
 * the shared {@link blockReplace} seam when it fills its line(s), and through
 * the inline pass (display mode) when it sits mid-line on one line. A
 * `BlockMath` that crosses lines with prose before or after it stays as
 * marked source: a block replace would hide that prose, and the inline pass
 * cannot replace line breaks. Rendering is async via `renderMath`, coalesced
 * through a module-level {@link AsyncHtmlCache}.
 *
 * The host must import `katex/dist/katex.min.css` itself — this plugin never
 * bundles or injects the KaTeX stylesheet.
 */

import type { EditorState } from '@codemirror/state'
import { type EditorView, WidgetType } from '@codemirror/view'
import type { SyntaxNodeRef } from '@lezer/common'
import { renderMath } from '@osdlc/markdown-render'
import { mathSyntax } from '../markdown-extension.ts'
import { defineEditorPlugin } from '../plugin.ts'
import { onlyContainerMarks, sliceWithoutContainers } from '../tree.ts'
import { type AsyncHtml, AsyncHtmlCache, blockReplace } from './widget-support.ts'

/**
 * Rendered KaTeX per `${displayMode}:${latex}`, shared by every widget and by
 * {@link hydrateMath}. Failures are cached as `error` entries too.
 */
const mathCache = new AsyncHtmlCache(256)

/** The math cache's entry for an expression, for tests. */
export function mathCacheEntry(latex: string, displayMode: boolean): AsyncHtml | undefined {
  return mathCache.peek(`${displayMode}:${latex}`)
}

/** Show a settled render in `span`: KaTeX markup, or the source on failure. */
function fillMath(span: HTMLElement, entry: AsyncHtml, latex: string): void {
  span.classList.remove('cm-math-pending')
  if (entry.status === 'ready') {
    // KaTeX output escapes its own source; safe for innerHTML.
    span.innerHTML = entry.html
  } else {
    // KaTeX is not installed, or the render failed: keep the source, as the math widget does.
    span.classList.add('cm-math-error')
    span.textContent = latex
  }
}

/**
 * Render the math placeholders in a rendered fragment: the
 * `code.math-inline` / `code.math-display` elements `markdown-render` emits when
 * parsing with `math: true`. Each becomes a `.cm-math-inline` /
 * `.cm-math-block` span. A settled expression (rendered or failed) fills in
 * synchronously; the first sight of one shows its latex and fills the span in
 * when KaTeX settles (the span may not be attached yet, so there is no
 * check). Used by table cells, whose HTML comes from the synchronous renderer
 * and cannot await KaTeX.
 */
export function hydrateMath(root: HTMLElement): void {
  for (const code of root.querySelectorAll('code.math-inline, code.math-display')) {
    // GFM cell splitting: `\|` in a cell is a literal pipe, not KaTeX's `\|` (‖).
    const latex = (code.textContent ?? '').replace(/\\\|/g, '|').trim()
    const displayMode = code.classList.contains('math-display')
    const span = document.createElement('span')
    span.className = displayMode ? 'cm-math-block' : 'cm-math-inline'
    const entry = mathCache.settled(`${displayMode}:${latex}`, () => renderMath(latex, displayMode))
    if (entry instanceof Promise) {
      span.classList.add('cm-math-pending')
      span.textContent = latex
      void entry.then((settled) => fillMath(span, settled, latex))
    } else {
      fillMath(span, entry, latex)
    }
    code.replaceWith(span)
  }
}

/**
 * The latex between the `$`/`$$` marks; delimiters are fixed-width. A block
 * inside a blockquote or list item drops its later lines' container prefixes.
 */
function latexOf(state: EditorState, ref: SyntaxNodeRef): string {
  const markWidth = ref.name === 'BlockMath' ? 2 : 1
  const column = ref.from - state.doc.lineAt(ref.from).from
  return sliceWithoutContainers(state, ref.from + markWidth, ref.to - markWidth, column).trim()
}

/**
 * True when the node fills its line(s): nothing but whitespace around it on a
 * single line, or, for a span crossing lines, nothing before it on its first
 * line but container marks (a quote's `>`) and nothing after it on its last.
 * A block replace covers whole lines, so any other text there would vanish.
 */
function isBlockLayout(state: EditorState, from: number, to: number): boolean {
  const first = state.doc.lineAt(from)
  const last = state.doc.lineAt(to)
  if (last.number !== first.number) {
    return onlyContainerMarks(state, first.from, from) && state.sliceDoc(to, last.to).trim() === ''
  }
  return (
    state.sliceDoc(first.from, from).trim() === '' && state.sliceDoc(to, first.to).trim() === ''
  )
}

/** A rendered math expression; pending renders show the raw latex source. */
export class MathWidget extends WidgetType {
  readonly #key: string
  /**
   * The cache entry as it stood when this widget was built.
   *
   * Rendering is async, so the first build of an expression always draws the
   * pending source. The render then resolves and asks for a redraw — but the
   * rebuilt widget is `eq` to the mounted one on latex and display mode alone,
   * so CodeMirror keeps the pending DOM and the expression stays unrendered
   * until some unrelated edit happens to rebuild it. Comparing the entry
   * IDENTITY fixes that: the cache replaces the object on resolution, so the
   * widget compares unequal exactly when its render has landed.
   * `TransclusionBodyWidget` carries the same pair for the same reason.
   */
  readonly #entry: AsyncHtml | undefined

  constructor(
    readonly latex: string,
    readonly displayMode: boolean,
  ) {
    super()
    this.#key = `${displayMode}:${latex}`
    this.#entry = mathCache.peek(this.#key)
  }

  override eq(other: MathWidget): boolean {
    // A stale entry compares unequal too, so the rebuild re-calls `toDOM` —
    // the sight that makes the cache kick its refresh render.
    return (
      other.latex === this.latex &&
      other.displayMode === this.displayMode &&
      other.#entry === this.#entry &&
      !(this.#entry && this.#entry.status !== 'pending' && this.#entry.stale)
    )
  }

  override toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.displayMode ? 'div' : 'span')
    el.className = this.displayMode ? 'cm-math-block' : 'cm-math-inline'
    const entry = mathCache.get(this.#key, view, () => renderMath(this.latex, this.displayMode))
    if (entry.status === 'ready') {
      // KaTeX output escapes its own source; safe for innerHTML.
      el.innerHTML = entry.html
    } else if (entry.status === 'error') {
      // `renderMath` rejects when the KaTeX import fails; bad latex resolves
      // to a `.katex-error` span instead. Show the source.
      el.classList.add('cm-math-error')
      el.textContent = this.latex
    } else {
      el.classList.add('cm-math-pending')
      el.textContent = this.latex
    }
    return el
  }
}

export const mathPlugin = defineEditorPlugin({
  id: 'core.math',
  syntax: mathSyntax,
  inline: {
    InlineMath: (ref, cx) => {
      if (cx.mode === 'live' && !cx.active) {
        cx.widget(ref.from, ref.to, new MathWidget(latexOf(cx.state, ref), false))
      } else {
        cx.mark(ref.from, ref.to, 'cm-math')
      }
      return false
    },
    BlockMath: (ref, cx) => {
      if (cx.mode === 'live' && !cx.active) {
        // Block-layout nodes are replaced by the shared blockReplaceField;
        // only a mid-line display span renders from the inline pass. A span
        // that crosses lines amid paragraph text can't be replaced by either
        // (no inline widget may cover a line break), so its source is marked.
        if (isBlockLayout(cx.state, ref.from, ref.to)) return false
        if (cx.state.doc.lineAt(ref.from).number === cx.state.doc.lineAt(ref.to).number) {
          cx.widget(ref.from, ref.to, new MathWidget(latexOf(cx.state, ref), true))
        } else {
          cx.mark(ref.from, ref.to, 'cm-math')
        }
      } else {
        cx.mark(ref.from, ref.to, 'cm-math')
      }
      return false
    },
  },
  extensions: blockReplace({
    name: 'BlockMath',
    build: (ref, state) =>
      isBlockLayout(state, ref.from, ref.to) ? new MathWidget(latexOf(state, ref), true) : null,
  }),
})
