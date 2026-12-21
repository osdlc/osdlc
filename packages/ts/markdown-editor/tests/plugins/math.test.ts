/** Live-preview decoration tests for the math plugin. */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

import { describe, expect, test } from 'vitest'
import { EditorView } from '@codemirror/view'
import { hydrateMath, MathWidget, mathCacheEntry } from '../../src/plugins/math.ts'
import { AsyncHtmlCache, blockReplaceField } from '../../src/plugins/widget-support.ts'
import { redrawEffect } from '../../src/state.ts'
import { collect, inlineDecorations, makeState, widgetAt } from '../helpers.ts'

/**
 * `blockReplaceField` after a redraw: the field's create may run before
 * `makeState` has the whole tree, and the redraw rebuilds it on the parsed one.
 */
function replacements(state: import('@codemirror/state').EditorState) {
  return state.update({ effects: redrawEffect.of(null) }).state.field(blockReplaceField)
}

describe('inline math rendering', () => {
  test('an inactive span renders an inline MathWidget without the dollars', () => {
    const state = makeState('x $a+b$ y\n\nz', { selection: 12 })
    const decos = inlineDecorations(state).filter((d) => d.kind === 'widget')
    expect(decos).toHaveLength(1)
    expect(decos[0]).toMatchObject({ from: 2, to: 7 })
    const widget = widgetAt(decos, 0, MathWidget, 'inline math')
    expect(widget.latex).toBe('a+b')
    expect(widget.displayMode).toBe(false)
  })

  test('a selection on the line reveals the source with a cm-math mark', () => {
    const state = makeState('x $a+b$ y\n\nz', { selection: 3 })
    const decos = inlineDecorations(state)
    expect(decos.filter((d) => d.kind === 'widget')).toHaveLength(0)
    expect(decos).toContainEqual(
      expect.objectContaining({ from: 2, to: 7, kind: 'mark', class: 'cm-math' }),
    )
  })

  test('source mode marks and never replaces', () => {
    const state = makeState('x $a+b$ y\n\nz', { selection: 12, mode: 'source' })
    const decos = inlineDecorations(state)
    expect(decos.filter((d) => d.kind === 'widget')).toHaveLength(0)
    expect(decos).toContainEqual(
      expect.objectContaining({ from: 2, to: 7, kind: 'mark', class: 'cm-math' }),
    )
  })
})

describe('block math rendering', () => {
  test('a mid-line display span renders from the inline pass in display mode', () => {
    const state = makeState('a $$x$$ b\n\nz', { selection: 12 })
    const decos = inlineDecorations(state).filter((d) => d.kind === 'widget')
    expect(decos).toHaveLength(1)
    expect(decos[0]).toMatchObject({ from: 2, to: 7 })
    const widget = widgetAt(decos, 0, MathWidget, 'mid-line block math')
    expect(widget.latex).toBe('x')
    expect(widget.displayMode).toBe(true)
  })

  test('a whole-line display span goes through the block-replace field', () => {
    const state = makeState('$$x+y$$\n\nz', { selection: 10 })
    expect(inlineDecorations(state).filter((d) => d.kind === 'widget')).toHaveLength(0)
    const decos = collect(state.field(blockReplaceField))
    expect(decos).toHaveLength(1)
    expect(decos[0]).toMatchObject({ from: 0, to: 7, kind: 'block-replace' })
    const widget = widgetAt(decos, 0, MathWidget, 'whole-line block math')
    expect(widget.latex).toBe('x+y')
    expect(widget.displayMode).toBe(true)
  })

  test('a multi-line display span replaces all of its lines', () => {
    const state = makeState('$$\nE = mc^2\n$$\n\nz', { selection: 17 })
    expect(inlineDecorations(state).filter((d) => d.kind === 'widget')).toHaveLength(0)
    const decos = collect(state.field(blockReplaceField))
    expect(decos).toHaveLength(1)
    expect(decos[0]).toMatchObject({ from: 0, to: 14, kind: 'block-replace' })
    const widget = widgetAt(decos, 0, MathWidget, 'multi-line block math')
    expect(widget.latex).toBe('E = mc^2')
    expect(widget.displayMode).toBe(true)
  })

  test('block math inside a blockquote leaves the quote marks out of the latex', () => {
    const state = makeState('para\n\n> $$\n> x^2\n> $$\n\nend', { selection: 0 })
    const decos = collect(replacements(state))
    expect(widgetAt(decos, 0, MathWidget, 'quoted block math').latex).toBe('x^2')
    const callout = makeState('> [!note]\n> $$\n> a\n>b\n> $$\n\nend', { selection: 30 })
    const calloutDecos = collect(replacements(callout))
    expect(widgetAt(calloutDecos, 0, MathWidget, 'callout block math').latex).toBe('a\nb')
  })

  test('multi-line math that shares its lines with prose does not hide the prose', () => {
    const doc = 'top\n\nThe energy $$\nE = mc^2\n$$ holds for all frames.\n\nend'
    const state = makeState(doc, { selection: 0 })
    expect(collect(replacements(state))).toHaveLength(0)
    // No inline replace either: one may not cross a line break from a plugin.
    const decos = inlineDecorations(state)
    expect(decos.filter((d) => d.kind === 'widget' || d.kind === 'hide')).toHaveLength(0)
    expect(decos).toContainEqual(expect.objectContaining({ kind: 'mark', class: 'cm-math' }))
  })

  test('a multi-line display span with prose around it stays visible as marked source', () => {
    const doc = 'Energy is $$E =\nmc^2$$ which matters.\n\nz'
    const state = makeState(doc, { selection: doc.length })
    expect(state.field(blockReplaceField).size).toBe(0)
    const from = doc.indexOf('$$')
    const to = doc.indexOf(' which')
    const decos = inlineDecorations(state)
    expect(decos.filter((d) => d.kind === 'widget')).toHaveLength(0)
    expect(decos).toContainEqual(
      expect.objectContaining({ from, to, kind: 'mark', class: 'cm-math' }),
    )
  })

  test('a multi-line display span inside a quote or list item still replaces its lines', () => {
    for (const doc of [
      '> $$\n> E = mc^2\n> $$\n\nz',
      '- $$\n  E = mc^2\n  $$\n\nz',
      '> intro\n> $$\n> E = mc^2\n> $$\n\nz',
      'intro\n$$\nE = mc^2\n$$\n\nz',
    ]) {
      const state = makeState(doc, { selection: doc.length })
      const decos = collect(state.field(blockReplaceField))
      expect(decos, doc).toHaveLength(1)
      expect(widgetAt(decos, 0, MathWidget, doc).latex).toContain('E = mc^2')
    }
  })

  test('a selection inside the block suppresses the replace and marks the source', () => {
    const state = makeState('$$\nE = mc^2\n$$\n\nz', { selection: 5 })
    expect(state.field(blockReplaceField).size).toBe(0)
    expect(inlineDecorations(state)).toContainEqual(
      expect.objectContaining({ from: 0, to: 14, kind: 'mark', class: 'cm-math' }),
    )
  })

  test('multi-line math sharing its lines with paragraph text leaves that text visible', () => {
    const doc = 'Intro text $$\nx = 1\n$$ trailing words\n\nend'
    const state = makeState(doc, { selection: doc.length })
    expect(state.field(blockReplaceField).size).toBe(0)
    expect(inlineDecorations(state)).toContainEqual(
      expect.objectContaining({ from: 11, to: 22, kind: 'mark', class: 'cm-math' }),
    )
    const view = new EditorView({ state, parent: document.body })
    expect(view.contentDOM.textContent).toContain('Intro text')
    expect(view.contentDOM.textContent).toContain('trailing words')
    view.destroy()
  })

  test('multi-line math inside a blockquote still renders as a block', () => {
    const state = makeState('> $$\n> x\n> $$\n\nz', { selection: 15 })
    expect(collect(state.field(blockReplaceField))).toEqual([
      expect.objectContaining({ from: 0, to: 13, kind: 'block-replace' }),
    ])
  })

  test('source mode leaves the block-replace field empty', () => {
    const state = makeState('$$x+y$$\n\nz', { selection: 10, mode: 'source' })
    expect(state.field(blockReplaceField).size).toBe(0)
  })
})

describe('MathWidget', () => {
  test('eq compares latex and mode', () => {
    expect(new MathWidget('a', false).eq(new MathWidget('a', false))).toBe(true)
    expect(new MathWidget('a', false).eq(new MathWidget('b', false))).toBe(false)
    expect(new MathWidget('a', false).eq(new MathWidget('a', true))).toBe(false)
  })

  test('toDOM shows the raw source as pending before the render settles', () => {
    const view = new EditorView({ state: makeState('z') })
    const el = new MathWidget('\\zeta_{pending}', false).toDOM(view)
    expect(el.className).toContain('cm-math-inline')
    expect(el.className).toContain('cm-math-pending')
    expect(el.textContent).toBe('\\zeta_{pending}')
    view.destroy()
  })

  test('the widget that drew the pending source is not eq to one built after the render lands', async () => {
    // Pins the repaint fix: see `#entry` on `MathWidget` in src/plugins/math.ts.
    const view = new EditorView({ state: makeState('z') })
    const first = new MathWidget('\\theta_{repaint}', false)
    expect(first.toDOM(view).className).toContain('cm-math-pending')

    // Built while the render is still in flight: same pending entry.
    const whilePending = new MathWidget('\\theta_{repaint}', false)
    expect(whilePending.eq(new MathWidget('\\theta_{repaint}', false))).toBe(true)

    let afterReady = whilePending
    for (let i = 0; i < 100; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      afterReady = new MathWidget('\\theta_{repaint}', false)
      if (!afterReady.toDOM(view).className.includes('cm-math-pending')) break
    }
    expect(afterReady.toDOM(view).className).not.toContain('cm-math-pending')
    expect(whilePending.eq(afterReady)).toBe(false)
    // And two widgets built after it settles are equal again, so a redraw that
    // changes nothing does not churn the DOM.
    expect(afterReady.eq(new MathWidget('\\theta_{repaint}', false))).toBe(true)
    view.destroy()
  })

  test('a settled render swaps the pending source for markup', async () => {
    const view = new EditorView({ state: makeState('z') })
    const widget = new MathWidget('\\eta_{ready}', true)
    expect(widget.toDOM(view).className).toContain('cm-math-pending')
    // Poll until the cached render settles; no assertion on KaTeX markup.
    let el = widget.toDOM(view)
    for (let i = 0; i < 100 && el.className.includes('cm-math-pending'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      el = widget.toDOM(view)
    }
    expect(el.className).toBe('cm-math-block')
    expect(el.innerHTML).not.toBe('')
    view.destroy()
  })
})

describe('one math cache for widgets and table cells', () => {
  test('a cell render fills the cache the widgets read', async () => {
    const root = document.createElement('div')
    root.innerHTML = '<code class="math-inline">\\kappa_{shared}</code>'
    hydrateMath(root)
    const span = root.querySelector('.cm-math-inline')!
    expect(span.classList.contains('cm-math-pending')).toBe(true)
    for (
      let i = 0;
      i < 100 && mathCacheEntry('\\kappa_{shared}', false)?.status === 'pending';
      i++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(mathCacheEntry('\\kappa_{shared}', false)?.status).toBe('ready')
    expect(span.classList.contains('cm-math-pending')).toBe(false)
    // The widget sees the settled entry at once, and a second cell fills synchronously.
    const view = new EditorView({ state: makeState('z') })
    expect(new MathWidget('\\kappa_{shared}', false).toDOM(view).className).not.toContain(
      'cm-math-pending',
    )
    view.destroy()
    const again = document.createElement('div')
    again.innerHTML = '<code class="math-inline">\\kappa_{shared}</code>'
    hydrateMath(again)
    expect(again.querySelector('.cm-math-pending')).toBeNull()
  })

  test('a failed render is remembered and not retried', async () => {
    const cache = new AsyncHtmlCache(4)
    let calls = 0
    const render = () => {
      calls++
      return Promise.reject(new Error('no katex'))
    }
    const first = cache.settled('k', render)
    expect(first).toBeInstanceOf(Promise)
    expect(cache.settled('k', render)).toBe(first)
    expect(await first).toEqual({ status: 'error', message: 'no katex' })
    expect(cache.settled('k', render)).toEqual({ status: 'error', message: 'no katex' })
    expect(calls).toBe(1)
  })

  test('a widget joins the render a cell started instead of starting its own', async () => {
    const cache = new AsyncHtmlCache(4)
    let resolve: (html: string) => void = () => {}
    const pending = cache.settled('k', () => new Promise<string>((r) => (resolve = r)))
    const view = new EditorView({ state: makeState('z'), parent: document.body })
    expect(cache.get('k', view, () => Promise.resolve('other'))).toEqual({ status: 'pending' })
    resolve('<b>k</b>')
    await pending
    expect(cache.peek('k')).toEqual({ status: 'ready', html: '<b>k</b>' })
    view.destroy()
  })
})
