/**
 * Mermaid diagram widgets over `mermaid` fenced code.
 *
 * The inline handler claims mermaid fences so later handlers skip them
 * (cross-plugin hygiene; `core.mermaid` dispatches before `core.code-fences`).
 * An inactive mermaid fence rides the shared block-replace seam: it is
 * replaced whole-lines by a {@link MermaidWidget}. An ACTIVE fence keeps its
 * source editable — block-replace skips active nodes on purpose, so typing
 * still works normally — and additionally gets a {@link MermaidPreviewWidget}
 * placed below it by {@link mermaidPreviewField}, a live diagram that updates
 * as the source changes. Both widgets resolve through the same bounded
 * {@link AsyncHtmlCache}, so an unedited fence's preview reuses whatever the
 * inactive rendering already produced.
 */

import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Range, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view'
import type { SyntaxNodeRef } from '@lezer/common'
import { type MermaidTheme, renderMermaid } from '@osdlc/markdown-render'
import { activeLines } from '../decorations.ts'
import { getOptions } from '../options.ts'
import { defineEditorPlugin } from '../plugin.ts'
import { getMode, redrawEffect } from '../state.ts'
import { sliceWithoutContainers, treeAdvanced } from '../tree.ts'
import { type AsyncHtml, AsyncHtmlCache, blockReplace } from './widget-support.ts'

/** The fence's info string (`CodeInfo` node, trimmed), or null when absent. Read from the tree only. */
function fenceInfo(ref: SyntaxNodeRef, state: EditorState): string | null {
  const info = ref.node.getChild('CodeInfo')
  return info ? state.sliceDoc(info.from, info.to).trim() : null
}

/**
 * The fence's body, empty string for an empty fence. Inside a list item or
 * blockquote the tree splits the body into one `CodeText` per line, so the
 * source runs from the first to the last, minus each line's container prefix.
 */
function fenceSource(ref: SyntaxNodeRef, state: EditorState): string {
  const texts = ref.node.getChildren('CodeText')
  const first = texts[0]
  const last = texts[texts.length - 1]
  if (!first || !last) return ''
  const column = first.from - state.doc.lineAt(first.from).from
  return sliceWithoutContainers(state, first.from, last.to, column)
}

/**
 * Rendered SVGs keyed by `${theme} ${source}`. Theme in the key IS the theme
 * invalidation: a theme change mints new keys and the old theme's entries age
 * out of the LRU. Shared by the inactive block-replace widget and the active
 * live preview, so clicking into an unedited fence shows its diagram
 * instantly. Exported for tests only.
 */
export const mermaidHtmlCache = new AsyncHtmlCache(32)

function sourcePre(source: string): HTMLPreElement {
  const pre = document.createElement('pre')
  pre.textContent = source
  return pre
}

/**
 * DOM for a cache entry's ready/error/pending states, shared by
 * {@link MermaidWidget} and {@link MermaidPreviewWidget}: a parse or render
 * failure (a rejected `renderMermaid`, which is what an invalid diagram
 * produces) shows the source plus the error text inline, never an unhandled
 * exception or a blank widget.
 */
function mermaidEntryDom(entry: AsyncHtml, source: string): HTMLElement {
  if (entry.status === 'ready') {
    const box = document.createElement('div')
    box.className = 'cm-mermaid'
    box.innerHTML = entry.html
    return box
  }
  if (entry.status === 'error') {
    const box = document.createElement('div')
    box.className = 'cm-mermaid'
    box.appendChild(sourcePre(source))
    const note = document.createElement('div')
    note.className = 'cm-mermaid-error'
    note.textContent = entry.message
    box.appendChild(note)
    return box
  }
  const pre = sourcePre(source)
  pre.classList.add('cm-mermaid-pending')
  return pre
}

/** A rendered mermaid diagram (or its pending/error fallback) replacing a fence. */
export class MermaidWidget extends WidgetType {
  /**
   * Render seam, module-wide: production leaves it as `renderMermaid`
   * (which needs a browser); tests inject a stub.
   */
  static render: (source: string, theme: MermaidTheme) => Promise<string> = renderMermaid

  readonly #key: string
  /**
   * The cache entry as it stood when this widget was built — the same pair
   * `MathWidget` and `TransclusionBodyWidget` carry, for the same reason. A
   * diagram's first render is always async, so the first build draws the
   * pending source; the render then resolves and asks for a redraw, and if the
   * rebuilt widget were `eq` to the mounted one on source and theme alone,
   * CodeMirror would keep the pending DOM and the diagram would stay unrendered
   * until an unrelated edit rebuilt it. The cache replaces the entry object on
   * resolution, so comparing its identity makes the widget unequal exactly when
   * its render has landed.
   */
  readonly #entry: AsyncHtml | undefined

  constructor(
    readonly source: string,
    readonly theme: MermaidTheme,
  ) {
    super()
    this.#key = `${theme} ${source}`
    this.#entry = mermaidHtmlCache.peek(this.#key)
  }

  override eq(other: MermaidWidget): boolean {
    // A stale entry compares unequal too, so the rebuild re-calls `toDOM` —
    // the sight that makes the cache kick its refresh render.
    return (
      other.source === this.source &&
      other.theme === this.theme &&
      other.#entry === this.#entry &&
      !(this.#entry && this.#entry.status !== 'pending' && this.#entry.stale)
    )
  }

  override toDOM(view: EditorView): HTMLElement {
    const entry = mermaidHtmlCache.get(this.#key, view, () =>
      MermaidWidget.render(this.source, this.theme),
    )
    return mermaidEntryDom(entry, this.source)
  }
}

/** Milliseconds of typing silence before an active fence's preview actually re-renders. */
const PREVIEW_DEBOUNCE_MS = 300

/**
 * Debounces the render {@link MermaidPreviewWidget} kicks for a brand-new
 * source: a key arriving within `debounceMs` of the last restarts the shared
 * timer, so `mermaid.render` — a lazy import plus a full re-layout, per
 * `MdMermaidBlock.ts`'s own comment — fires once typing pauses rather than
 * once per keystroke. When the timer fires, the last requested key renders,
 * and so does every other pending key whose preview is still in its view.
 * Keys typed over in the meantime have no preview left and are dropped. A
 * dropped key that is still on screen would never be asked for again: its
 * rebuilt widget is `eq` to the mounted one, so `toDOM` does not rerun.
 */
class MermaidPreviewScheduler {
  /** Test seam: tests shrink or zero it to shorten the debounce. */
  debounceMs = PREVIEW_DEBOUNCE_MS
  #timer: ReturnType<typeof setTimeout> | null = null
  #pending = new Map<string, { view: EditorView; render: () => Promise<string> }>()
  #lastKey: string | null = null

  /** Ask for `key` to render after the debounce settles. No-op if already scheduled. */
  request(key: string, view: EditorView, render: () => Promise<string>): void {
    if (this.#pending.has(key)) return
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#pending.set(key, { view, render })
    this.#lastKey = key
    this.#timer = setTimeout(() => this.#fire(), this.debounceMs)
  }

  #fire(): void {
    const pending = [...this.#pending]
    const last = this.#lastKey
    this.reset()
    for (const [key, { view, render }] of pending) {
      if (key === last || previewShown(view.state, key)) mermaidHtmlCache.get(key, view, render)
    }
  }

  /** Cancel the debounce and drop every pending key. */
  reset(): void {
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#timer = null
    this.#pending.clear()
    this.#lastKey = null
  }
}

/** True when `state`'s preview field holds a preview for `key`. */
function previewShown(state: EditorState, key: string): boolean {
  const previews = state.field(mermaidPreviewField, false)
  for (let cursor = previews?.iter(); cursor?.value; cursor.next()) {
    const widget: unknown = cursor.value.spec.widget
    if (widget instanceof MermaidPreviewWidget && widget.key === key) return true
  }
  return false
}

/** Exported for tests: tune `debounceMs` and call `reset()` in `afterEach`. */
export const mermaidPreviewScheduler = new MermaidPreviewScheduler()

/**
 * The live diagram shown below an ACTIVE mermaid fence, beside its still-
 * editable source. Reuses {@link mermaidHtmlCache}, so a fence entered
 * without editing shows its already-rendered diagram immediately; a source
 * with no cached entry yet schedules its render through
 * {@link mermaidPreviewScheduler} instead of kicking one straight from
 * `toDOM`, which is what debounces re-render on keystroke.
 */
export class MermaidPreviewWidget extends WidgetType {
  /** The cache key: theme and source. */
  readonly key: string
  readonly #entry: AsyncHtml | undefined

  constructor(
    readonly source: string,
    readonly theme: MermaidTheme,
  ) {
    super()
    this.key = `${theme} ${source}`
    this.#entry = mermaidHtmlCache.peek(this.key)
  }

  override eq(other: MermaidPreviewWidget): boolean {
    // Same shape as MermaidWidget.eq: a stale or newly-settled entry compares
    // unequal so the rebuild re-calls toDOM and picks it up.
    return (
      other.source === this.source &&
      other.theme === this.theme &&
      other.#entry === this.#entry &&
      !(this.#entry && this.#entry.status !== 'pending' && this.#entry.stale)
    )
  }

  override toDOM(view: EditorView): HTMLElement {
    let entry = this.#entry
    if (!entry) {
      // Never rendered under this exact key: schedule it, debounced, rather
      // than calling mermaidHtmlCache.get() here (which would kick it now,
      // on this very keystroke).
      mermaidPreviewScheduler.request(this.key, view, () =>
        MermaidWidget.render(this.source, this.theme),
      )
      entry = { status: 'pending' }
    }
    const box = document.createElement('div')
    box.className = 'cm-mermaid-preview'
    box.appendChild(mermaidEntryDom(entry, this.source))
    return box
  }
}

/** True when any of `ref`'s lines intersect `active`. */
function isActiveNode(
  ref: SyntaxNodeRef,
  state: EditorState,
  active: ReadonlySet<number>,
): boolean {
  const first = state.doc.lineAt(ref.from).number
  const last = state.doc.lineAt(ref.to).number
  for (let n = first; n <= last; n++) {
    if (active.has(n)) return true
  }
  return false
}

/**
 * The active-fence preview widgets, whole-document like every block field
 * (CodeMirror requires block-affecting decorations from a StateField, which
 * has no viewport).
 */
function buildMermaidPreviews(state: EditorState): DecorationSet {
  if (getMode(state) !== 'live') return Decoration.none
  const active = activeLines(state)
  if (active.size === 0) return Decoration.none
  const widgets: Range<Decoration>[] = []
  syntaxTree(state).iterate({
    enter(ref) {
      if (ref.name !== 'FencedCode') return
      if (fenceInfo(ref, state) !== 'mermaid') return
      if (!isActiveNode(ref, state, active)) return
      const source = fenceSource(ref, state)
      const theme = getOptions(state).mermaidTheme ?? 'default'
      const lineEnd = state.doc.lineAt(ref.to).to
      widgets.push(
        Decoration.widget({
          widget: new MermaidPreviewWidget(source, theme),
          side: 1,
          block: true,
          obsKind: 'block-widget',
        }).range(lineEnd),
      )
    },
  })
  return Decoration.set(widgets, true)
}

/** Live-preview widgets for every currently-active mermaid fence. */
export const mermaidPreviewField = StateField.define<DecorationSet>({
  create: buildMermaidPreviews,
  update(deco, tr) {
    if (
      tr.docChanged ||
      tr.selection ||
      tr.reconfigured ||
      treeAdvanced(tr) ||
      tr.effects.some((e) => e.is(redrawEffect))
    ) {
      return buildMermaidPreviews(tr.state)
    }
    return deco
  },
  provide: (field) => EditorView.decorations.from(field),
})

export const mermaidPlugin = defineEditorPlugin({
  id: 'core.mermaid',
  inline: {
    FencedCode: (ref, cx) => {
      // Non-mermaid fences are code-fences' business: no claim, no skip.
      if (fenceInfo(ref, cx.state) !== 'mermaid') return
      cx.claim(ref.from, ref.to)
      return false
    },
  },
  extensions: [
    blockReplace({
      name: 'FencedCode',
      // Cheap by design: rendering happens in the widget's toDOM, not here.
      build(ref, state) {
        if (fenceInfo(ref, state) !== 'mermaid') return null
        return new MermaidWidget(
          fenceSource(ref, state),
          getOptions(state).mermaidTheme ?? 'default',
        )
      },
    }),
    mermaidPreviewField,
  ],
  // Layout only; diagram/error colors belong to the host theme, except the
  // preview's own divider, which follows the renderer/editor
  // `--markdown-*` contract the same way theme.ts's chrome rules do.
  theme: EditorView.baseTheme({
    '.cm-mermaid': { textAlign: 'center', padding: '0.5em 0' },
    '.cm-mermaid-pending': { opacity: '0.6' },
    '.cm-mermaid-error': { fontSize: '85%' },
    '.cm-mermaid-preview': {
      borderTop: '1px dashed var(--markdown-chrome-border, #d0d7de)',
      marginTop: '0.5em',
    },
    '.cm-mermaid-preview .cm-mermaid': { padding: '0.5em 0 0' },
    '&dark .cm-mermaid-preview': { borderTopColor: 'var(--markdown-chrome-border, #3d444d)' },
  }),
})
