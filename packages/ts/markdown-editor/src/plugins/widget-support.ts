/**
 * Shared support for widget-rendering plugins: a block-replace seam and
 * render caches.
 *
 * CodeMirror only accepts replace decorations that cross line breaks from a
 * StateField — never from a ViewPlugin — so multi-line constructs cannot ride
 * the inline decoration pass. Plugins contribute a {@link BlockReplaceHandler}
 * via {@link blockReplace}; the single shared {@link blockReplaceField}
 * (duplicate instances dedupe in the extension tree) walks the tree once and
 * replaces each matched, inactive node with its widget.
 */

import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Extension, Facet, type Range, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, type WidgetType } from '@codemirror/view'
import type { SyntaxNodeRef } from '@lezer/common'
import { activeLines } from '../decorations.ts'
import { findingsChanged } from '../findings.ts'
import { getMode, redrawEffect, requestRedraw } from '../state.ts'
import { treeAdvanced } from '../tree.ts'

export interface BlockReplaceHandler {
  /** Lezer node name to replace. */
  name: string
  /** Widget replacing the node, or null to leave this node alone. */
  build(node: SyntaxNodeRef, state: EditorState): WidgetType | null
  /** True to keep the widget while the selection is on the node's lines. */
  keepWhenActive?(state: EditorState): boolean
}

/** The block-replace handlers the installed plugins contribute. */
export const blockReplaceHandlers = Facet.define<BlockReplaceHandler>()

function buildBlockReplacements(state: EditorState): DecorationSet {
  const handlers = state.facet(blockReplaceHandlers)
  // Effective mode, not the raw facet: the large-file guard forces
  // source mode, and widgets must blank out with it.
  if (getMode(state) !== 'live' || handlers.length === 0) return Decoration.none
  const byName = new Map<string, BlockReplaceHandler[]>()
  for (const handler of handlers) {
    const list = byName.get(handler.name)
    if (list) list.push(handler)
    else byName.set(handler.name, [handler])
  }
  const active = activeLines(state)
  const widgets: Range<Decoration>[] = []

  syntaxTree(state).iterate({
    enter(ref) {
      const list = byName.get(ref.name)
      if (!list) return
      const first = state.doc.lineAt(ref.from)
      const last = state.doc.lineAt(ref.to)
      // Any selected line reveals the source, unless the handler keeps its
      // widget; the inline pass styles revealed source.
      let isActive = false
      for (let n = first.number; n <= last.number && !isActive; n++) {
        isActive = active.has(n)
      }
      for (const handler of list) {
        if (isActive && !handler.keepWhenActive?.(state)) continue
        const widget = handler.build(ref, state)
        if (widget) {
          // Full-line expansion: block replaces must cover whole lines.
          widgets.push(
            Decoration.replace({ widget, block: true, obsKind: 'block-replace' }).range(
              first.from,
              last.to,
            ),
          )
          return false
        }
      }
    },
  })
  return Decoration.set(widgets, true)
}

/**
 * The one StateField serving every {@link BlockReplaceHandler}; the module
 * header says why it must be a StateField.
 */
export const blockReplaceField = StateField.define<DecorationSet>({
  create: (state) => buildBlockReplacements(state),
  update(deco, tr) {
    if (
      tr.docChanged ||
      tr.selection ||
      tr.reconfigured ||
      treeAdvanced(tr) ||
      findingsChanged(tr) ||
      tr.effects.some((e) => e.is(redrawEffect))
    ) {
      return buildBlockReplacements(tr.state)
    }
    return deco
  },
  provide: (field) => EditorView.decorations.from(field),
})

/**
 * True when a block-replace widget (a rendered table, say) covers
 * `[from, to]`. That widget draws its own content, so a block widget for
 * something inside it would draw it a second time (below a table, for an
 * image in its last row).
 */
export function blockReplacedAt(state: EditorState, from: number, to: number): boolean {
  const replaced = state.field(blockReplaceField, false)
  if (!replaced) return false
  let hit = false
  replaced.between(from, to, (start, end) => {
    if (start > from || end < to) return undefined
    hit = true
    return false
  })
  return hit
}

/** A plugin's `extensions` entry contributing one block-replace handler. */
export function blockReplace(handler: BlockReplaceHandler): Extension {
  return [blockReplaceField, blockReplaceHandlers.of(handler)]
}

/**
 * A size-capped LRU map; inserting past `max` entries, or past `maxWeight`
 * by `weigh`, evicts the least recent. The newest entry always stays.
 */
export class BoundedCache<V> {
  readonly #map = new Map<string, V>()
  #weight = 0

  constructor(
    readonly max: number,
    readonly maxWeight = Infinity,
    readonly weigh: (key: string, value: V) => number = () => 0,
  ) {}

  get(key: string): V | undefined {
    const value = this.#map.get(key)
    if (value !== undefined) {
      this.#map.delete(key)
      this.#map.set(key, value)
    }
    return value
  }

  set(key: string, value: V): void {
    this.#remove(key)
    this.#map.set(key, value)
    this.#weight += this.weigh(key, value)
    while (this.#map.size > 1 && (this.#map.size > this.max || this.#weight > this.maxWeight)) {
      this.#remove(this.#map.keys().next().value as string)
    }
  }

  #remove(key: string): void {
    const value = this.#map.get(key)
    if (value === undefined) return
    this.#weight -= this.weigh(key, value)
    this.#map.delete(key)
  }

  clear(): void {
    this.#map.clear()
    this.#weight = 0
  }

  keys(): IterableIterator<string> {
    return this.#map.keys()
  }

  get size(): number {
    return this.#map.size
  }

  /** Total `weigh` of the entries held. */
  get weight(): number {
    return this.#weight
  }
}

export type AsyncHtml =
  | { status: 'pending' }
  | { status: 'ready'; html: string; stale?: boolean }
  | { status: 'error'; message: string; stale?: boolean }

/**
 * Async render results for widgets, coalesced through `requestRedraw`: a
 * miss kicks the render and reports `pending`; settling stores the result
 * and redraws, so the next decoration pass shows it. `markStale` re-renders
 * every settled entry on next sight but keeps serving the old value, and
 * only redraws when the result actually changed — which is what keeps a
 * redraw-triggered refresh from looping forever.
 */
export class AsyncHtmlCache {
  readonly #cache: BoundedCache<AsyncHtml>
  /** The settling render per pending key. */
  readonly #inflight = new Map<string, Promise<AsyncHtml>>()
  /** Views to redraw when a pending key settles. */
  readonly #waiting = new Map<string, Set<EditorView>>()

  constructor(max: number) {
    this.#cache = new BoundedCache<AsyncHtml>(max)
  }

  /** Current entry for `key`, starting (or refreshing) the render as needed. */
  get(key: string, view: EditorView, render: () => Promise<string>): AsyncHtml {
    const entry = this.#cache.get(key) ?? this.#start(key, render)
    if (entry.status === 'pending') {
      const views = this.#waiting.get(key) ?? new Set()
      views.add(view)
      this.#waiting.set(key, views)
      return entry
    }
    if (entry.stale) {
      entry.stale = false
      render().then(
        (html) => {
          if (entry.status === 'ready' && entry.html === html) return
          this.#cache.set(key, { status: 'ready', html })
          redraw(view)
        },
        (error: unknown) => {
          const message = messageOf(error)
          if (entry.status === 'error' && entry.message === message) return
          this.#cache.set(key, { status: 'error', message })
          redraw(view)
        },
      )
    }
    return entry
  }

  /**
   * The settled entry for `key`, or a promise of it, starting the render on a
   * miss. For callers with no view to redraw; failures settle as `error`
   * entries and stay cached, like successes.
   */
  settled(key: string, render: () => Promise<string>): AsyncHtml | Promise<AsyncHtml> {
    const entry = this.#cache.get(key)
    if (entry && entry.status !== 'pending') return entry
    const inflight = this.#inflight.get(key)
    if (inflight) return inflight
    this.#start(key, render)
    return this.#inflight.get(key)!
  }

  #start(key: string, render: () => Promise<string>): AsyncHtml {
    const pending: AsyncHtml = { status: 'pending' }
    this.#cache.set(key, pending)
    const settle = (entry: AsyncHtml): AsyncHtml => {
      this.#inflight.delete(key)
      this.#cache.set(key, entry)
      const views = this.#waiting.get(key)
      this.#waiting.delete(key)
      for (const view of views ?? []) redraw(view)
      return entry
    }
    this.#inflight.set(
      key,
      render().then(
        (html) => settle({ status: 'ready', html }),
        (error: unknown) => settle({ status: 'error', message: messageOf(error) }),
      ),
    )
    return pending
  }

  /** Peek without starting a render; for tests and eq() checks. */
  peek(key: string): AsyncHtml | undefined {
    return this.#cache.get(key)
  }

  /** Mark every settled entry for re-render on next sight. */
  markStale(): void {
    // Copied: the loop deletes from the cache.
    // oxlint-disable-next-line unicorn/no-useless-spread
    for (const key of [...this.#cache.keys()]) {
      const entry = this.#cache.get(key)
      if (entry && entry.status !== 'pending') entry.stale = true
    }
  }

  clear(): void {
    this.#cache.clear()
    this.#inflight.clear()
    this.#waiting.clear()
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Redraw unless the view is already torn down (settled promises outlive views). */
function redraw(view: EditorView): void {
  if (view.dom.isConnected) requestRedraw(view)
}
