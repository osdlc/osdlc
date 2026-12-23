/**
 * The engine-handoff guard of `useMarkdownFind`, under jsdom.
 *
 * The composable drives two engines — the reading DOM walk in `mdFindText`
 * and the editor search in `@osdlc/markdown-editor` — and the hard part is
 * the handoff when the mode switches mid-search: the surface being switched
 * TO does not exist yet, so the composable must publish no count from the
 * outgoing surface (`pending`) and re-search only when the arriving surface
 * reports in (`invalidate` for reading, the editor-view watcher for the edit
 * modes). Those paths are what this file pins.
 *
 * The editor engine arrives through the `editorFind` adapter option (here a
 * recording fake): the guard is about WHEN the engine is called and with
 * what, not about CodeMirror's matching, which `@osdlc/markdown-editor` tests.
 * The reading engine is real: a jsdom body searched by the real DOM walk.
 * jsdom has no CSS Custom Highlight API and no layout, so a minimal
 * `StaticRange` stand-in is installed when missing, and painting is tested
 * only as "does not throw without support" — itself a real browser case the
 * composable must serve.
 */

import { beforeEach, describe, expect, test, vi } from 'vitest'

// jsdom does no layout: a live Range has no getBoundingClientRect. A zero rect is enough;
// `revealReading` only reads it to decide whether to scroll.
if (typeof Range.prototype.getBoundingClientRect !== 'function') {
  Range.prototype.getBoundingClientRect = () => new DOMRect()
}

// Install a StaticRange stand-in when the DOM has none; `mdFindRange` needs the constructor only as a
// four-field record, which is exactly what the real one is.
if (typeof globalThis.StaticRange === 'undefined') {
  class StaticRangeStandIn {
    startContainer: Node
    startOffset: number
    endContainer: Node
    endOffset: number
    constructor(init: {
      startContainer: Node
      startOffset: number
      endContainer: Node
      endOffset: number
    }) {
      this.startContainer = init.startContainer
      this.startOffset = init.startOffset
      this.endContainer = init.endContainer
      this.endOffset = init.endOffset
    }
  }
  ;(globalThis as Record<string, unknown>).StaticRange = StaticRangeStandIn
}

const { effectScope, nextTick, ref, shallowRef } = await import('vue')
const { MD_FIND_DEBOUNCE_MS, useMarkdownFind } = await import('../app/composables/useMarkdownFind')

type MdMode = import('../app/utils/mdTypes').MdMode
type EditorView = import('@codemirror/view').EditorView
type NoteSearchStatus = import('@osdlc/markdown-editor').NoteSearchStatus
type MarkdownFind = ReturnType<typeof useMarkdownFind>
type MarkdownFindEngine = NonNullable<
  import('../app/composables/useMarkdownFind').EditorFindAdapter
>

/** A recording editor engine. `totals` maps each query to the total `set` reports. */
function fakeEngine(totals: Record<string, number> = {}): {
  engine: MarkdownFindEngine
  calls: string[]
  status: NoteSearchStatus
} {
  const state = {
    engine: undefined as unknown as MarkdownFindEngine,
    calls: [] as string[],
    status: { total: 0, index: -1, capped: false } as NoteSearchStatus,
  }
  state.engine = {
    set(_view, query, _limit) {
      state.calls.push(`set:${query}`)
      const total = totals[query] ?? 0
      state.status = { total, index: total === 0 ? -1 : 0, capped: false }
      return state.status
    },
    step(_view, direction) {
      state.calls.push(`step:${direction}`)
      const { total, index } = state.status
      state.status = { ...state.status, index: (index + direction + total) % total }
      return state.status
    },
    status(_view) {
      state.calls.push('status')
      return state.status
    },
    clear(_view) {
      state.calls.push('clear')
      state.status = { total: 0, index: -1, capped: false }
    },
  }
  return state
}

/** A rendered "document": two paragraphs with three `alpha`s between them. */
function renderedBody(): { container: HTMLElement; root: HTMLElement } {
  const container = document.createElement('article')
  const root = document.createElement('div')
  root.className = 'markdown-render'
  root.innerHTML = '<p>alpha bravo al<strong>ph</strong>a</p><p>charlie alpha</p>'
  container.appendChild(root)
  document.body.appendChild(container)
  return { container, root }
}

// The editor half never touches the view when the engine is injected, so an
// opaque token is enough: the composable null-checks it, and on close calls
// `focus()` on it when the element focused at open is gone.
const VIEW = { focus() {} } as unknown as EditorView

interface Harness {
  find: MarkdownFind
  mode: import('vue').Ref<MdMode>
  view: import('vue').ShallowRef<EditorView | null>
  container: HTMLElement
  root: HTMLElement
  fake: ReturnType<typeof fakeEngine>
  stop: () => void
}

function mount(options?: {
  mode?: MdMode
  view?: EditorView | null
  totals?: Record<string, number>
  foldedCount?: number
}): Harness {
  const { container, root } = renderedBody()
  const mode = ref<MdMode>(options?.mode ?? 'read')
  const view = shallowRef<EditorView | null>(options?.view ?? null)
  const fake = fakeEngine(options?.totals)
  const scope = effectScope()
  const find = scope.run(() =>
    useMarkdownFind({
      mode,
      container: () => container,
      readingRoot: () => root,
      editorView: view,
      editorFind: fake.engine,
      foldedCount: options?.foldedCount,
    }),
  )!
  return {
    find,
    mode,
    view,
    container,
    root,
    fake,
    stop: () => {
      scope.stop()
      container.remove()
    },
  }
}

/** Type into the box and let the debounce fire. */
async function type(find: MarkdownFind, text: string): Promise<void> {
  find.query.value = text
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, MD_FIND_DEBOUNCE_MS + 30))
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('reading engine', () => {
  test('searches the rendered body, inline elements included', async () => {
    const h = mount()
    h.find.openFind()
    await type(h.find, 'alpha')

    // Three `alpha`s: one plain, one split by <strong>, one in paragraph two.
    expect(h.find.total.value).toBe(3)
    expect(h.find.index.value).toBe(0)
    expect(h.find.applied.value).toBe('alpha')
    expect(h.find.pending.value).toBe(false)
    h.stop()
  })

  test('a block boundary breaks a match; the query stays a keystroke behind until the debounce', async () => {
    const h = mount()
    h.find.openFind()
    // The two paragraphs are adjacent text — "…alpha" + "charlie…" — but a
    // match must not straddle them.
    h.find.query.value = 'alphacharlie'
    await nextTick()
    expect(h.find.applied.value).toBe('')
    await new Promise((resolve) => setTimeout(resolve, MD_FIND_DEBOUNCE_MS + 30))
    expect(h.find.applied.value).toBe('alphacharlie')
    expect(h.find.total.value).toBe(0)
    h.stop()
  })

  test('next/previous cycle and wrap without leaving reading mode', async () => {
    const h = mount()
    h.find.openFind()
    await type(h.find, 'alpha')

    h.find.next()
    expect(h.find.index.value).toBe(1)
    h.find.next()
    expect(h.find.index.value).toBe(2)
    h.find.next()
    expect(h.find.index.value).toBe(0)
    h.find.previous()
    expect(h.find.index.value).toBe(2)
    // The editor engine was never involved.
    expect(h.fake.calls).toEqual([])
    h.stop()
  })

  test('stepping flushes a query still inside the debounce window', async () => {
    const h = mount()
    h.find.openFind()
    h.find.query.value = 'alpha'
    await nextTick()
    // Enter before the timer: the keystroke must not vanish.
    h.find.next()
    expect(h.find.applied.value).toBe('alpha')
    expect(h.find.total.value).toBe(3)
    h.stop()
  })

  test('clearing the box answers immediately, no debounce', async () => {
    const h = mount()
    h.find.openFind()
    await type(h.find, 'alpha')
    h.find.query.value = ''
    await nextTick()
    expect(h.find.applied.value).toBe('')
    expect(h.find.total.value).toBe(0)
    expect(h.find.index.value).toBe(-1)
    h.stop()
  })

  test('invalidate rebuilds against a changed body without moving the index below its clamp', async () => {
    const h = mount()
    h.find.openFind()
    await type(h.find, 'alpha')
    h.find.next()
    h.find.next()
    expect(h.find.index.value).toBe(2)

    // Two of the three matches vanish under a re-render.
    h.root.innerHTML = '<p>alpha only</p>'
    h.find.invalidate()
    expect(h.find.total.value).toBe(1)
    // Clamped to the last remaining match, not reset — the reader asked for
    // no new search.
    expect(h.find.index.value).toBe(0)
    h.stop()
  })

  test('foldedCount reports only while open and in read mode', async () => {
    const h = mount({ foldedCount: 3 })
    expect(h.find.foldedCount.value).toBe(0)
    h.find.openFind()
    await nextTick()
    expect(h.find.foldedCount.value).toBe(3)
    h.mode.value = 'live'
    await nextTick()
    expect(h.find.foldedCount.value).toBe(0)
    h.stop()
  })
})

describe('editor engine', () => {
  test('runs the query through the injected engine and mirrors its status', async () => {
    const h = mount({ mode: 'live', view: VIEW, totals: { alpha: 5 } })
    h.find.openFind()
    await type(h.find, 'alpha')

    expect(h.fake.calls).toEqual(['set:alpha'])
    expect(h.find.total.value).toBe(5)
    expect(h.find.index.value).toBe(0)
    h.stop()
  })

  test('stepping delegates to the engine', async () => {
    const h = mount({ mode: 'live', view: VIEW, totals: { alpha: 3 } })
    h.find.openFind()
    await type(h.find, 'alpha')
    h.find.next()
    h.find.next()
    h.find.previous()
    expect(h.fake.calls).toEqual(['set:alpha', 'step:1', 'step:1', 'step:-1'])
    expect(h.find.index.value).toBe(1)
    h.stop()
  })

  test('an empty query clears the engine instead of searching it', async () => {
    const h = mount({ mode: 'live', view: VIEW, totals: { alpha: 3 } })
    h.find.openFind()
    await type(h.find, 'alpha')
    h.find.query.value = ''
    await nextTick()
    expect(h.fake.calls).toEqual(['set:alpha', 'clear'])
    expect(h.find.total.value).toBe(0)
    h.stop()
  })

  test('invalidate re-reads the engine status after a document edit', async () => {
    const h = mount({ mode: 'live', view: VIEW, totals: { alpha: 4 } })
    h.find.openFind()
    await type(h.find, 'alpha')
    // The edit removed two matches; the engine's field recounted already.
    h.fake.status = { total: 2, index: 1, capped: false }
    h.find.invalidate()
    expect(h.fake.calls).toEqual(['set:alpha', 'status'])
    expect(h.find.total.value).toBe(2)
    expect(h.find.index.value).toBe(1)
    h.stop()
  })
})

describe('mode-switch handoff mid-search', () => {
  test('read → live with no editor yet: counts drop, pending raised, nothing searched', async () => {
    const h = mount({ totals: { alpha: 5 } })
    h.find.openFind()
    await type(h.find, 'alpha')
    expect(h.find.total.value).toBe(3)

    h.mode.value = 'live'
    await nextTick()
    expect(h.find.total.value).toBe(0)
    expect(h.find.index.value).toBe(-1)
    expect(h.find.pending.value).toBe(true)
    expect(h.find.applied.value).toBe('alpha')
    // The outgoing DOM was not walked and the absent editor was not searched.
    expect(h.fake.calls).toEqual([])
    h.stop()
  })

  test('…then the editor mounts: the applied query re-runs and pending clears', async () => {
    const h = mount({ totals: { alpha: 5 } })
    h.find.openFind()
    await type(h.find, 'alpha')
    h.mode.value = 'live'
    await nextTick()

    h.view.value = VIEW
    await nextTick()
    expect(h.fake.calls).toEqual(['set:alpha'])
    expect(h.find.total.value).toBe(5)
    expect(h.find.index.value).toBe(0)
    expect(h.find.pending.value).toBe(false)
    h.stop()
  })

  test('live → read: pending until the rendered body reports via invalidate, then first match', async () => {
    const h = mount({ mode: 'live', view: VIEW, totals: { alpha: 5 } })
    h.find.openFind()
    await type(h.find, 'alpha')
    expect(h.find.total.value).toBe(5)

    h.mode.value = 'read'
    await nextTick()
    // Mid-handover: the editor's counts describe a surface no longer shown.
    expect(h.find.pending.value).toBe(true)
    expect(h.find.total.value).toBe(0)

    // The rendered body arrives.
    h.find.invalidate()
    expect(h.find.pending.value).toBe(false)
    expect(h.find.total.value).toBe(3)
    // A finished handover lands on the FIRST match, not a carried index.
    expect(h.find.index.value).toBe(0)
    h.stop()
  })

  test('live ↔ source reuses the mounted view: re-searched immediately, never pending', async () => {
    const h = mount({ mode: 'live', view: VIEW, totals: { alpha: 5 } })
    h.find.openFind()
    await type(h.find, 'alpha')

    h.mode.value = 'source'
    await nextTick()
    expect(h.find.pending.value).toBe(false)
    expect(h.fake.calls).toEqual(['set:alpha', 'set:alpha'])
    expect(h.find.total.value).toBe(5)
    h.stop()
  })

  test('a switch with nothing applied resets quietly — no pending, no search', async () => {
    const h = mount()
    h.find.openFind()
    await nextTick()
    h.mode.value = 'live'
    await nextTick()
    expect(h.find.pending.value).toBe(false)
    expect(h.find.total.value).toBe(0)
    expect(h.fake.calls).toEqual([])
    h.stop()
  })

  test('while the bar is closed a mode switch does nothing at all', async () => {
    const h = mount({ view: VIEW, totals: { alpha: 5 } })
    h.mode.value = 'live'
    await nextTick()
    h.mode.value = 'read'
    await nextTick()
    expect(h.fake.calls).toEqual([])
    expect(h.find.pending.value).toBe(false)
    h.stop()
  })

  test('a query typed while pending settles the handover itself', async () => {
    const h = mount({ totals: { alpha: 5, bravo: 2 } })
    h.find.openFind()
    await type(h.find, 'alpha')
    h.mode.value = 'live'
    await nextTick()
    h.view.value = VIEW
    await nextTick()
    h.fake.calls.length = 0

    // Switch again into read over a body that never re-renders (no
    // invalidate): the next keystroke must still answer.
    h.mode.value = 'read'
    await nextTick()
    expect(h.find.pending.value).toBe(true)
    await type(h.find, 'bravo')
    expect(h.find.pending.value).toBe(false)
    expect(h.find.total.value).toBe(1)
    h.stop()
  })
})

describe('lifecycle', () => {
  test('close tears down: engine cleared, query and counts dropped', async () => {
    const h = mount({ mode: 'live', view: VIEW, totals: { alpha: 5 } })
    h.find.openFind()
    await type(h.find, 'alpha')

    h.find.close()
    await nextTick()
    expect(h.fake.calls).toEqual(['set:alpha', 'clear'])
    expect(h.find.query.value).toBe('')
    expect(h.find.applied.value).toBe('')
    expect(h.find.total.value).toBe(0)
    expect(h.find.index.value).toBe(-1)
    h.stop()
  })

  test('Escape on the container closes the bar; the listener detaches with it', async () => {
    const h = mount()
    h.find.openFind()
    await nextTick()

    h.container.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(h.find.open.value).toBe(false)
    await nextTick()

    // Closed: another Escape reopens nothing and throws nothing.
    h.container.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(h.find.open.value).toBe(false)
    h.stop()
  })

  test('an already-handled Escape is yielded to whoever acted first', async () => {
    const h = mount()
    h.find.openFind()
    await nextTick()

    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    event.preventDefault()
    h.container.dispatchEvent(event)
    expect(h.find.open.value).toBe(true)
    h.stop()
  })

  test('openFind while already open bumps focusTick without resetting the search', async () => {
    const h = mount()
    h.find.openFind()
    await type(h.find, 'alpha')
    const tick = h.find.focusTick.value

    h.find.openFind()
    await nextTick()
    expect(h.find.focusTick.value).toBe(tick + 1)
    expect(h.find.applied.value).toBe('alpha')
    expect(h.find.total.value).toBe(3)
    h.stop()
  })

  test('resetForDocument drops counts but keeps the query for the next document', async () => {
    const h = mount()
    h.find.openFind()
    await type(h.find, 'alpha')

    h.find.resetForDocument()
    expect(h.find.total.value).toBe(0)
    expect(h.find.index.value).toBe(-1)
    expect(h.find.query.value).toBe('alpha')
    h.stop()
  })

  test('resetForDocument in an edit mode re-reads the engine, which keeps its query', async () => {
    // A host that keeps one CodeMirror view across the switch leaves the query
    // in its engine, which paints the matches. Zeroed counts would say
    // `No results` over them, with the step buttons disabled.
    const h = mount({ mode: 'live', view: VIEW, totals: { alpha: 3 } })
    h.find.openFind()
    await type(h.find, 'alpha')
    h.fake.status = { total: 2, index: 0, capped: false }
    h.find.resetForDocument()
    expect(h.find.total.value).toBe(2)
    expect(h.find.index.value).toBe(0)
    expect(h.find.query.value).toBe('alpha')
    h.stop()
  })

  test('scope disposal closes the bar', async () => {
    const h = mount()
    h.find.openFind()
    await nextTick()
    h.stop()
    expect(h.find.open.value).toBe(false)
  })
})

describe('shared highlight registry', () => {
  test("a surface that never searched does not delete another surface's entries", async () => {
    const registry = new Map<string, unknown>()
    class HighlightStandIn {
      priority = 0
      constructor(..._ranges: unknown[]) {}
    }
    vi.stubGlobal('Highlight', HighlightStandIn)
    vi.stubGlobal('CSS', { highlights: registry })
    try {
      const a = mount()
      a.find.openFind()
      await type(a.find, 'alpha')
      const painted = registry.get('md-find-match')
      expect(painted).toBeDefined()

      const b = mount()
      b.stop()
      expect(registry.get('md-find-match')).toBe(painted)

      a.stop()
      expect(registry.has('md-find-match')).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
