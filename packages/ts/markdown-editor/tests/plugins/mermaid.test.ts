/**
 * Mermaid plugin tests: tree-based fence detection, cross-plugin claims,
 * block-replace widgets, the async render states, the setOptions re-render
 * path, and the active-fence live preview (its widget states and its
 * debounced render scheduling). Real mermaid needs a browser, so every
 * render goes through the `MermaidWidget.render` test seam — no SVG output
 * is asserted.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { afterEach, describe, expect, test } = await import('vitest')
const { EditorView } = await import('@codemirror/view')
const { defineEditorPlugin } = await import('../../src/plugin.ts')
const { getOptions, setOptions } = await import('../../src/options.ts')
const { redrawEffect } = await import('../../src/state.ts')
const {
  MermaidPreviewWidget,
  MermaidWidget,
  mermaidHtmlCache,
  mermaidPreviewField,
  mermaidPreviewScheduler,
} = await import('../../src/plugins/mermaid.ts')
const { blockReplaceField } = await import('../../src/plugins/widget-support.ts')
const { collect, inlineDecorations, makeState, makeStateWithPlugins, widgetAt } =
  await import('../helpers.ts')

type EditorState = import('@codemirror/state').EditorState
type CollectedDecoration = import('../helpers.ts').CollectedDecoration

/** Benign default so no test path ever reaches the real (browser-only) renderer. */
const stubRender = async () => '<svg data-stub="1"></svg>'
MermaidWidget.render = stubRender

const views: InstanceType<typeof EditorView>[] = []

function mount(state: EditorState): InstanceType<typeof EditorView> {
  const view = new EditorView({ state, parent: document.body })
  views.push(view)
  return view
}

afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
  MermaidWidget.render = stubRender
  mermaidHtmlCache.clear()
  mermaidPreviewScheduler.reset()
  mermaidPreviewScheduler.debounceMs = 300
})

/** {@link mermaidPreviewField}'s decorations, after a redraw ensures the tree. */
function mermaidPreviews(state: EditorState): CollectedDecoration[] {
  const redrawn = state.update({ effects: redrawEffect.of(null) }).state
  return collect(redrawn.field(mermaidPreviewField))
}

/** Let the cache's settle handlers run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * Mermaid widgets in `blockReplaceField`, after a redraw: the field's create
 * ran before `makeState` ensured the syntax tree, so a redraw transaction
 * rebuilds it against the parsed tree.
 */
function mermaidReplacements(state: EditorState): CollectedDecoration[] {
  const redrawn = state.update({ effects: redrawEffect.of(null) }).state
  return collect(redrawn.field(blockReplaceField)).filter(
    (deco) => deco.widget instanceof MermaidWidget,
  )
}

const MERMAID_DOC = '```mermaid\ngraph TD;\n```\n\nx'

describe('mermaid block replace', () => {
  test('a mermaid fence becomes a full-line widget carrying source and theme', () => {
    const state = makeState(MERMAID_DOC, { selection: MERMAID_DOC.length })
    const decos = mermaidReplacements(state)
    expect(decos).toHaveLength(1)
    // Whole lines: first fence line start through closing fence end.
    expect(decos[0]).toMatchObject({ from: 0, to: 24, kind: 'block-replace' })
    const widget = widgetAt(decos, 0, MermaidWidget, 'mermaid fence')
    expect(widget.source.trim()).toBe('graph TD;')
    expect(widget.theme).toBe('default')
  })

  test('a fence inside a list item or blockquote keeps every source line', () => {
    const listed = 'para\n\n- item\n\n  ```mermaid\n  graph TD\n    A-->B\n  ```\n\nend'
    const quoted = '> ```mermaid\n> graph TD\n>   A-->B\n> ```\n\nend'
    for (const doc of [listed, quoted]) {
      const decos = mermaidReplacements(makeState(doc, { selection: doc.length }))
      expect(widgetAt(decos, 0, MermaidWidget, doc).source).toBe('graph TD\n  A-->B')
    }
  })

  test('a non-mermaid fence gets no widget and keeps code-fences chrome', () => {
    const state = makeState('```js\nconst a = 1\n```\n\nx', { selection: 23 })
    expect(mermaidReplacements(state)).toHaveLength(0)
    const lines = inlineDecorations(state).filter((deco) =>
      deco.class?.includes('cm-codeblock-line'),
    )
    expect(lines).toHaveLength(3)
  })

  test('a selection on a fence line suppresses the widget', () => {
    const state = makeState(MERMAID_DOC, { selection: 5 })
    expect(mermaidReplacements(state)).toHaveLength(0)
  })
})

describe('mermaid fence claims', () => {
  /** Probe plugin, registered after built-ins: records what a later handler sees. */
  function claimSeenBy(doc: string): boolean | null {
    let seen: boolean | null = null
    const probe = defineEditorPlugin({
      id: 'host.claim-probe',
      inline: {
        FencedCode: (ref, cx) => {
          seen = cx.claimed(ref.from, ref.to)
        },
      },
    })
    inlineDecorations(makeStateWithPlugins(doc, [probe], { selection: doc.length }))
    return seen
  }

  test('a mermaid fence is claimed for later handlers', () => {
    expect(claimSeenBy(MERMAID_DOC)).toBe(true)
  })

  test('a non-mermaid fence is not claimed', () => {
    expect(claimSeenBy('```js\nconst a = 1\n```\n\nx')).toBe(false)
  })
})

describe('MermaidWidget render states', () => {
  test('pending: the fenced source in a pre', () => {
    const view = mount(makeState('x'))
    MermaidWidget.render = () => new Promise(() => {}) // never settles
    const dom = new MermaidWidget('graph pending;', 'default').toDOM(view)
    expect(dom.tagName).toBe('PRE')
    expect(dom.classList.contains('cm-mermaid-pending')).toBe(true)
    expect(dom.textContent).toBe('graph pending;')
  })

  test('ready: the rendered svg in a cm-mermaid container', async () => {
    const view = mount(makeState('x'))
    const widget = new MermaidWidget('graph ready;', 'dark')
    expect(widget.toDOM(view).classList.contains('cm-mermaid-pending')).toBe(true)
    await settle()
    const dom = widget.toDOM(view)
    expect(dom.className).toBe('cm-mermaid')
    expect(dom.innerHTML).toContain('data-stub')
  })

  test('error: the source plus an error affordance, no throw', async () => {
    const view = mount(makeState('x'))
    MermaidWidget.render = async () => {
      throw new Error('parse failed at line 1')
    }
    const widget = new MermaidWidget('graph broken;', 'default')
    widget.toDOM(view) // kicks the render; rejection lands in the cache
    await settle()
    const dom = widget.toDOM(view)
    expect(dom.className).toBe('cm-mermaid')
    expect(dom.querySelector('pre')?.textContent).toBe('graph broken;')
    expect(dom.querySelector('.cm-mermaid-error')?.textContent).toBe('parse failed at line 1')
  })

  test('eq compares source and theme', () => {
    const widget = new MermaidWidget('graph a;', 'default')
    expect(widget.eq(new MermaidWidget('graph a;', 'default'))).toBe(true)
    expect(widget.eq(new MermaidWidget('graph b;', 'default'))).toBe(false)
    expect(widget.eq(new MermaidWidget('graph a;', 'dark'))).toBe(false)
  })

  test('the widget that drew the pending source is not eq to one built after the render lands', async () => {
    // Pins the repaint fix: see `#entry` on `MermaidWidget` in src/plugins/mermaid.ts.
    const view = mount(makeState('x'))
    const first = new MermaidWidget('graph repaint;', 'default')
    expect(first.toDOM(view).classList.contains('cm-mermaid-pending')).toBe(true)

    // Built while the render is still in flight: same pending entry.
    const whilePending = new MermaidWidget('graph repaint;', 'default')
    expect(whilePending.eq(new MermaidWidget('graph repaint;', 'default'))).toBe(true)

    await settle()
    const afterReady = new MermaidWidget('graph repaint;', 'default')
    expect(afterReady.toDOM(view).className).toBe('cm-mermaid')
    expect(whilePending.eq(afterReady)).toBe(false)
    // Two widgets built after it settles are equal again, so a redraw that
    // changes nothing does not churn the DOM.
    expect(afterReady.eq(new MermaidWidget('graph repaint;', 'default'))).toBe(true)
  })
})

describe('setOptions', () => {
  test('a mermaidTheme change reaches the rebuilt widget', () => {
    const view = mount(makeState(MERMAID_DOC, { selection: MERMAID_DOC.length }))

    // Baseline redraw: the field's create ran before the tree was ensured.
    view.dispatch({ effects: redrawEffect.of(null) })
    const before = collect(view.state.field(blockReplaceField)).filter(
      (deco) => deco.widget instanceof MermaidWidget,
    )
    expect(widgetAt(before, 0, MermaidWidget, 'baseline').theme).toBe('default')

    setOptions(view, { mermaidTheme: 'dark' })
    expect(getOptions(view.state).mermaidTheme).toBe('dark')
    const after = collect(view.state.field(blockReplaceField)).filter(
      (deco) => deco.widget instanceof MermaidWidget,
    )
    expect(widgetAt(after, 0, MermaidWidget, 'after setOptions').theme).toBe('dark')
  })
})

describe('mermaid live preview: which fences get one', () => {
  test('a cursor inside a mermaid fence places a preview widget below it', () => {
    const decos = mermaidPreviews(makeState(MERMAID_DOC, { selection: 5 }))
    expect(decos).toHaveLength(1)
    expect(decos[0]).toMatchObject({ kind: 'block-widget' })
    const widget = widgetAt(decos, 0, MermaidPreviewWidget, 'active mermaid preview')
    expect(widget.source.trim()).toBe('graph TD;')
    expect(widget.theme).toBe('default')
  })

  test('a cursor outside the fence places no preview widget', () => {
    expect(mermaidPreviews(makeState(MERMAID_DOC, { selection: MERMAID_DOC.length }))).toHaveLength(
      0,
    )
  })

  test('a cursor inside a non-mermaid fence places no preview widget', () => {
    const decos = mermaidPreviews(makeState('```js\nconst a = 1\n```\n\nx', { selection: 8 }))
    expect(decos).toHaveLength(0)
  })

  test('source mode places no preview widget even with the cursor inside the fence', () => {
    const state = makeState(MERMAID_DOC, { selection: 5, mode: 'source' })
    expect(collect(state.field(mermaidPreviewField))).toHaveLength(0)
  })
})

describe('MermaidPreviewWidget render states', () => {
  test('pending: a brand-new source schedules a debounced render rather than kicking one immediately', () => {
    const view = mount(makeState('x'))
    let renderCalls = 0
    MermaidWidget.render = async () => {
      renderCalls++
      return '<svg data-stub="1"></svg>'
    }
    const dom = new MermaidPreviewWidget('graph fresh;', 'default').toDOM(view)
    expect(dom.className).toBe('cm-mermaid-preview')
    expect(dom.querySelector('.cm-mermaid-pending')).not.toBeNull()
    expect(dom.querySelector('.cm-mermaid-pending')?.textContent).toBe('graph fresh;')
    expect(renderCalls).toBe(0)
  })

  test('an unedited fence with an already-rendered diagram shows it instantly, no scheduling', async () => {
    const view = mount(makeState('x'))
    // The inactive block-replace widget renders this source first, as it would
    // on the way into becoming the active fence.
    new MermaidWidget('graph cached;', 'default').toDOM(view)
    await settle()

    const dom = new MermaidPreviewWidget('graph cached;', 'default').toDOM(view)
    expect(dom.querySelector('.cm-mermaid')).not.toBeNull()
    expect(dom.querySelector('.cm-mermaid-pending')).toBeNull()
    expect(dom.querySelector('.cm-mermaid')?.innerHTML).toContain('data-stub')
  })

  test('ready: settles to the rendered svg once the debounce fires', async () => {
    const view = mount(makeState('x'))
    mermaidPreviewScheduler.debounceMs = 0
    new MermaidPreviewWidget('graph settle;', 'default').toDOM(view) // schedules
    await settle() // the debounce timer
    await settle() // the render promise

    const dom = new MermaidPreviewWidget('graph settle;', 'default').toDOM(view)
    expect(dom.querySelector('.cm-mermaid')?.innerHTML).toContain('data-stub')
  })

  test('error: the source plus an error affordance, no throw', async () => {
    const view = mount(makeState('x'))
    MermaidWidget.render = async () => {
      throw new Error('parse failed at line 1')
    }
    mermaidPreviewScheduler.debounceMs = 0
    new MermaidPreviewWidget('graph broken preview;', 'default').toDOM(view) // schedules
    await settle()
    await settle()

    const dom = new MermaidPreviewWidget('graph broken preview;', 'default').toDOM(view)
    expect(dom.querySelector('.cm-mermaid pre')?.textContent).toBe('graph broken preview;')
    expect(dom.querySelector('.cm-mermaid-error')?.textContent).toBe('parse failed at line 1')
  })

  test('eq compares source and theme, the same shape as MermaidWidget', () => {
    const widget = new MermaidPreviewWidget('graph a;', 'default')
    expect(widget.eq(new MermaidPreviewWidget('graph a;', 'default'))).toBe(true)
    expect(widget.eq(new MermaidPreviewWidget('graph b;', 'default'))).toBe(false)
    expect(widget.eq(new MermaidPreviewWidget('graph a;', 'dark'))).toBe(false)
  })
})

describe('mermaidPreviewScheduler debounce', () => {
  test('a key arriving while one is pending cancels it; only the latest key renders', async () => {
    const view = mount(makeState('x'))
    const rendered: string[] = []
    MermaidWidget.render = async (source: string) => {
      rendered.push(source)
      return '<svg data-stub="1"></svg>'
    }
    mermaidPreviewScheduler.debounceMs = 10

    new MermaidPreviewWidget('graph v1;', 'default').toDOM(view)
    new MermaidPreviewWidget('graph v2;', 'default').toDOM(view)
    new MermaidPreviewWidget('graph v3;', 'default').toDOM(view)

    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(rendered).toEqual(['graph v3;'])
  })

  test('requesting the same key twice while pending does not reschedule', async () => {
    const view = mount(makeState('x'))
    let renderCalls = 0
    MermaidWidget.render = async () => {
      renderCalls++
      return '<svg data-stub="1"></svg>'
    }
    mermaidPreviewScheduler.debounceMs = 15

    new MermaidPreviewWidget('graph same;', 'default').toDOM(view)
    await new Promise((resolve) => setTimeout(resolve, 5))
    new MermaidPreviewWidget('graph same;', 'default').toDOM(view) // same key: no-op, not a reschedule

    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(renderCalls).toBe(1)
  })

  test('two active fences requesting at once both end up rendered', async () => {
    mermaidPreviewScheduler.debounceMs = 0
    const doc = '```mermaid\ngraph A\n```\n\n```mermaid\ngraph B\n```\n\nx'
    const view = new EditorView({
      state: makeState(doc, { selection: { anchor: 3, head: doc.indexOf('graph B') + 2 } }),
      parent: document.body,
    })
    views.push(view)
    view.dispatch({ effects: redrawEffect.of(null) })
    const ready = () =>
      [...view.dom.querySelectorAll('.cm-mermaid-preview')].filter((box) =>
        box.querySelector('[data-stub]'),
      ).length
    // Poll for both previews, bounded, naming what never arrived.
    for (let i = 0; ready() < 2; i++) {
      if (i > 100) {
        throw new Error(
          `previews never all rendered: ${ready()} of 2; 'graph A' cached: ${
            mermaidHtmlCache.peek('default graph A') !== undefined
          }`,
        )
      }
      await settle()
    }
    expect(mermaidHtmlCache.peek('default graph A')?.status).toBe('ready')
    expect(mermaidHtmlCache.peek('default graph B')?.status).toBe('ready')
  })

  test('rebuilds while two fences wait do not remount either preview', () => {
    // Nothing fires inside this test: the assertion is about the waiting.
    mermaidPreviewScheduler.debounceMs = 60_000
    const doc = '```mermaid\ngraph C\n```\n\n```mermaid\ngraph D\n```\n\nx'
    const view = new EditorView({
      state: makeState(doc, { selection: { anchor: 3, head: doc.indexOf('graph D') + 2 } }),
      parent: document.body,
    })
    views.push(view)
    view.dispatch({ effects: redrawEffect.of(null) })
    const before = [...view.dom.querySelectorAll('.cm-mermaid-preview')]
    expect(before).toHaveLength(2)
    for (let i = 0; i < 3; i++) view.dispatch({ effects: redrawEffect.of(null) })
    const after = [...view.dom.querySelectorAll('.cm-mermaid-preview')]
    expect(after).toHaveLength(2)
    expect(after[0]).toBe(before[0])
    expect(after[1]).toBe(before[1])
  })
})

describe('mermaidPreviewScheduler with two active fences', () => {
  /** Poll until `ready()` holds, or throw naming `what` after `ceilingMs`. */
  async function waitFor(ready: () => boolean, what: string, ceilingMs = 2000): Promise<void> {
    const deadline = Date.now() + ceilingMs
    while (!ready()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }

  test('both fences requested in one update render, and neither preview stays pending', async () => {
    const rendered: string[] = []
    MermaidWidget.render = async (source: string) => {
      rendered.push(source)
      return '<svg data-stub="1"></svg>'
    }
    mermaidPreviewScheduler.debounceMs = 5
    const doc = '```mermaid\ngraph A;\n```\n\ntext\n\n```mermaid\ngraph B;\n```\n\nend'
    const view = mount(makeState(doc, { selection: { anchor: 0, head: doc.length } }))
    view.dispatch({ effects: redrawEffect.of(null) })
    expect(view.dom.querySelectorAll('.cm-mermaid-preview')).toHaveLength(2)
    await waitFor(
      () => view.dom.querySelectorAll('.cm-mermaid-preview .cm-mermaid svg').length === 2,
      'both previews to show their svg',
    )
    expect(view.dom.querySelectorAll('.cm-mermaid-preview .cm-mermaid-pending')).toHaveLength(0)
    expect([...rendered].sort()).toEqual(['graph A;', 'graph B;'])
  })
})
