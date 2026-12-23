/**
 * html-blocks plugin tests: details pair detection, summary sanitization,
 * generic sanitized widgets, the wrap command's swap-writer safety, and the
 * fold toggle path on a real view (via happy-dom, so setup-dom loads first).
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, expect, test } from 'vitest'
import { editorCore, helpers } from '../setup-dom.ts'

const { allCommands } = editorCore
const { collect, makeState, run, widgetAt } = helpers

const { EditorView } = await import('@codemirror/view')
const { foldedRanges, unfoldEffect } = await import('@codemirror/language')
const { commandStates } = await import('../../src/commands/catalogue.ts')
const {
  DetailsToggleWidget,
  HtmlBlockWidget,
  buildHtmlBlockDecorations,
  detailsAnalysis,
  detailsFoldRange,
  detailsFolded,
  htmlBlockField,
  toggleDetailsFold,
  wrapInDetails,
} = await import('../../src/plugins/html-blocks.ts')

/** The plugin's HTML-block decorations, flattened for assertions. */
function htmlDecorations(state: import('@codemirror/state').EditorState) {
  return collect(buildHtmlBlockDecorations(state))
}

const FIXTURE = await readFile(new URL('../fixtures/corpus/details.md', import.meta.url), 'utf8')

const SIMPLE = '<details>\n<summary>Setup</summary>\n\nBody line.\n\n</details>\n\nafter'

/** Cursor position on the trailing `after` line, away from every block. */
const AFTER = SIMPLE.length

/** All `{from, to}` spans currently folded. */
function foldedSpans(
  state: import('@codemirror/state').EditorState,
): { from: number; to: number }[] {
  const spans: { from: number; to: number }[] = []
  foldedRanges(state).between(0, state.doc.length, (from, to) => {
    spans.push({ from, to })
  })
  return spans
}

/** A real view over `doc`, mounted into happy-dom. Caller destroys it. */
function realView(doc: string, selection = doc.length): InstanceType<typeof EditorView> {
  return new EditorView({ state: makeState(doc, { selection }), parent: document.body })
}

/** Flush the initial-fold microtask (plus the redraw it dispatches). */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('details pair detection', () => {
  test('simple pair: opener widget, closer hidden', () => {
    const state = makeState(SIMPLE, { selection: AFTER })
    const { pairs } = detailsAnalysis(state)
    expect(pairs).toHaveLength(1)
    const pair = pairs[0]!
    expect(pair.selfContained).toBe(false)
    expect(pair.initiallyOpen).toBe(false)
    expect(pair.summary).toBe('Setup')

    const decos = htmlDecorations(state)
    const widget = decos.find(
      (deco) =>
        deco.kind === 'widget' && deco.from === pair.openerFrom && deco.to === pair.openerTo,
    )
    assert.ok(widget, 'opener block must be replaced by a widget')
    expect(widget.widget).toBeInstanceOf(DetailsToggleWidget)
    expect(decos).toContainEqual(
      expect.objectContaining({ from: pair.closerFrom, to: pair.closerTo, kind: 'hide' }),
    )
  })

  test('<details open> reads as initially open (attribute only, never written)', () => {
    const doc = '<details open>\n<summary>Demo</summary>\n\nbody\n\n</details>\n\nx'
    const state = makeState(doc, { selection: doc.length })
    const pair = detailsAnalysis(state).pairs[0]!
    expect(pair.initiallyOpen).toBe(true)
    expect(pair.summary).toBe('Demo')
  })

  test('nested pairs match openers to closers by depth', () => {
    const doc = [
      '<details>',
      '<summary>Outer</summary>',
      '',
      '<details>',
      '<summary>Inner</summary>',
      '',
      'inner body',
      '',
      '</details>',
      '',
      'outer tail',
      '',
      '</details>',
      '',
      'x',
    ].join('\n')
    const state = makeState(doc, { selection: doc.length })
    const { pairs, byOpener } = detailsAnalysis(state)
    expect(pairs).toHaveLength(2)
    const outer = byOpener.get(0)
    const inner = pairs.find((pair) => pair.openerFrom > 0)
    assert.ok(outer && inner, 'both openers must pair')
    expect(inner.summary).toBe('Inner')
    expect(outer.summary).toBe('Outer')
    // The inner closer belongs to the inner pair; the last closer to the outer.
    expect(inner.closerFrom).toBeGreaterThan(inner.openerTo)
    expect(outer.closerFrom).toBeGreaterThan(inner.closerTo)
    expect(outer.closerTo).toBe(doc.indexOf('x') - 2)
  })

  test('unclosed opener stays plain text: no widget, no hide, no generic render', () => {
    const doc = '<details>\n<summary>Nope</summary>\n\ndangling body\n'
    const state = makeState(doc, { selection: doc.length })
    const analysis = detailsAnalysis(state)
    expect(analysis.pairs).toHaveLength(0)
    expect(analysis.plain.has(0)).toBe(true)
    const decos = htmlDecorations(state)
    expect(decos.filter((deco) => deco.kind === 'widget' || deco.kind === 'hide')).toHaveLength(0)
  })

  test('stray closer stays plain text: no empty widget swallows it', () => {
    const doc = 'text\n\n</details>\n\nafter'
    const state = makeState(doc, { selection: doc.length })
    const analysis = detailsAnalysis(state)
    expect(analysis.pairs).toHaveLength(0)
    expect(analysis.plain.has(doc.indexOf('</details>'))).toBe(true)
    const decos = htmlDecorations(state)
    expect(decos.filter((deco) => deco.kind === 'widget' || deco.kind === 'hide')).toHaveLength(0)
  })

  test('single-node details: one self-contained pair, one widget, nothing hidden', () => {
    const doc = '<details><summary>One</summary>body</details>\n\nafter'
    const state = makeState(doc, { selection: doc.length })
    const { pairs } = detailsAnalysis(state)
    expect(pairs).toHaveLength(1)
    const pair = pairs[0]!
    expect(pair.selfContained).toBe(true)
    expect(pair.openerFrom).toBe(pair.closerFrom)
    expect(pair.summary).toBe('One')
    const decos = htmlDecorations(state)
    const widgets = decos.filter((deco) => deco.kind === 'widget')
    expect(widgets).toHaveLength(1)
    const widget = widgetAt(widgets, 0, DetailsToggleWidget, 'single-node details')
    expect(widget.selfContained).toBe(true)
    expect(decos.filter((deco) => deco.kind === 'hide')).toHaveLength(0)
  })

  test('back-to-back pairs: the second opener shares the first closer block and still pairs', () => {
    const doc =
      '<details>\n<summary>A</summary>\n\nbody A\n\n</details>\n<details>\n<summary>B</summary>\n\nbody B\n\n</details>\n\nafter'
    const state = makeState(doc, { selection: doc.length })
    const { pairs, plain } = detailsAnalysis(state)
    expect(pairs.map((pair) => pair.summary)).toEqual(['A', 'B'])
    expect(plain.size).toBe(0)
    const [a, b] = pairs
    assert.ok(a && b)
    const secondOpener = doc.indexOf('<details>', 1)
    expect(b.openerFrom).toBe(secondOpener)
    // Folding A must not fold away B's header.
    expect(detailsFoldRange(a)!.to).toBeLessThan(secondOpener)

    const decos = htmlDecorations(state)
    // A's closer line and B's closer hide; B's opener keeps its own widget.
    const hidden = decos
      .filter((deco) => deco.kind === 'hide')
      .map((deco) => doc.slice(deco.from, deco.to))
    expect(hidden).toEqual(['</details>\n', '</details>'])
    const widgets = decos.filter((deco) => deco.kind === 'widget')
    expect(widgets.map((deco) => deco.from)).toEqual([0, secondOpener])
    expect(widgetAt(widgets, 1, DetailsToggleWidget, 'B opener').summary).toBe('B')
  })

  test('a stray closer between back-to-back pairs stays visible and B still pairs', () => {
    const doc =
      '<details>\n<summary>A</summary>\n\nbody A\n\n</details>\n</details>\n<details>\n<summary>B</summary>\n\nbody B\n\n</details>\n\nafter'
    const state = makeState(doc, { selection: doc.length })
    const { pairs, plain } = detailsAnalysis(state)
    expect(pairs.map((pair) => pair.summary)).toEqual(['A', 'B'])
    expect(plain.size).toBe(0)
    const decos = htmlDecorations(state)
    const hidden = decos
      .filter((deco) => deco.kind === 'hide')
      .map((deco) => doc.slice(deco.from, deco.to))
    // A's closer line and B's closer hide; the stray `</details>` line stays.
    expect(hidden).toEqual(['</details>\n', '</details>'])
    const widgets = decos.filter((deco) => deco.kind === 'widget')
    const secondOpener = doc.indexOf('<details>', 1)
    expect(widgets.map((deco) => deco.from)).toEqual([0, secondOpener])
  })

  test('text after a split opener in its block shows while open, and folds with the body', () => {
    const body = '\n<summary>S</summary>\nIntro line in body\n\nmore\n\n</details>\n\nend'
    for (const [opener, open] of [
      ['<details open>', true],
      ['<details>', false],
    ] as const) {
      const doc = opener + body
      const view = realView(doc)
      const widgets = htmlDecorations(view.state).filter((deco) => deco.kind === 'widget')
      const widget = widgetAt(widgets, 0, DetailsToggleWidget, 'split opener with intro')
      const shown = new DetailsToggleWidget(widget.source, widget.summary, open, 0, false)
      const text = shown.toDOM(view).textContent ?? ''
      expect(text).toContain('S')
      expect(text.includes('Intro line in body')).toBe(open)
      view.destroy()
    }
  })

  test('text after a paired closer in its block stays visible', () => {
    const doc =
      '<details>\n<summary>S</summary>\n\nbody\n\n</details>\nImportant trailing text\n\nend'
    const state = makeState(doc, { selection: doc.length })
    const pair = detailsAnalysis(state).pairs[0]!
    const trailing = doc.indexOf('Important')
    const tagEnd = doc.indexOf('</details>') + '</details>'.length
    expect(pair.closerTo).toBeGreaterThan(trailing)
    expect(pair.closerTagTo).toBe(tagEnd)
    expect(detailsFoldRange(pair)).toEqual({ from: pair.openerTo, to: tagEnd })
    const decos = htmlDecorations(state)
    expect(decos).toContainEqual(
      expect.objectContaining({ from: pair.closerFrom, to: tagEnd, kind: 'hide' }),
    )
    expect(decos.filter((deco) => deco.to > tagEnd)).toHaveLength(0)
  })

  test('text after a paired closer stays visible whether the pair is folded or open', async () => {
    const rest = '\n<summary>S</summary>\n\nbody\n\n</details>\nImportant trailing text\n\nend'
    for (const [opener, folded] of [
      ['<details>', true],
      ['<details open>', false],
    ] as const) {
      const doc = opener + rest
      const view = realView(doc)
      await settle()
      const pair = detailsAnalysis(view.state).pairs[0]!
      expect(detailsFolded(view.state, pair)).toBe(folded)
      const text = view.contentDOM.textContent ?? ''
      expect(text).toContain('Important trailing text')
      expect(text.includes('body')).toBe(!folded)
      expect(text).not.toContain('</details>')
      view.destroy()
    }
  })

  test('text between the details tag and a later summary renders as body while open', () => {
    const doc = '<details open>\nLead text\n<summary>S</summary>\n\nbody\n\n</details>\n\nend'
    const view = realView(doc)
    const widgets = htmlDecorations(view.state).filter((deco) => deco.kind === 'widget')
    const widget = widgetAt(widgets, 0, DetailsToggleWidget, 'opener with lead text')
    const text = widget.toDOM(view).textContent ?? ''
    expect(text).toContain('Lead text')
    expect(text.indexOf('S')).toBeLessThan(text.indexOf('Lead text'))
    view.destroy()
  })

  test('the corpus fixture yields its five pairs and one unclosed opener', () => {
    const state = makeState(FIXTURE, { selection: 0 })
    const analysis = detailsAnalysis(state)
    expect(analysis.pairs).toHaveLength(5)
    expect(analysis.pairs.filter((pair) => pair.selfContained)).toHaveLength(1)
    expect(analysis.pairs.filter((pair) => pair.initiallyOpen)).toHaveLength(2)
    expect(analysis.plain.size).toBe(1)
  })
})

describe('summary rendering', () => {
  test('missing summary falls back to "Details"', () => {
    const doc = '<details>\n\nbody\n\n</details>\n\nx'
    const state = makeState(doc, { selection: doc.length })
    const pair = detailsAnalysis(state).pairs[0]!
    expect(pair.summary).toBeNull()
    const view = realView(doc)
    const widgets = htmlDecorations(view.state).filter((deco) => deco.kind === 'widget')
    const dom = widgetAt(widgets, 0, DetailsToggleWidget, 'summary fallback').toDOM(view)
    expect(dom.textContent).toContain('Details')
    view.destroy()
  })

  test('summary markup is sanitized: no onerror survives into widget DOM', () => {
    const doc =
      '<details>\n<summary><img src=x onerror="evil()">Hi</summary>\n\nbody\n\n</details>\n\nx'
    const view = realView(doc)
    const widgets = htmlDecorations(view.state).filter((deco) => deco.kind === 'widget')
    const dom = widgetAt(widgets, 0, DetailsToggleWidget, 'summary injection').toDOM(view)
    expect(dom.querySelector('[onerror]')).toBeNull()
    expect(dom.textContent).toContain('Hi')
    view.destroy()
  })
})

describe('generic HTML blocks', () => {
  test('a non-details block renders its sanitized HTML', () => {
    const doc = '<div class="note-box">\n  <p>plain html</p>\n</div>\n\nx'
    const view = realView(doc)
    const widgets = htmlDecorations(view.state).filter((deco) => deco.kind === 'widget')
    expect(widgets).toHaveLength(1)
    const dom = widgetAt(widgets, 0, HtmlBlockWidget, 'div block').toDOM()
    expect(dom.querySelector('p')?.textContent).toBe('plain html')
    view.destroy()
  })

  test("a block inside a blockquote renders without its lines' quote marks", () => {
    const doc = 'para\n\n> <div>\n> hi there\n> </div>\n\nend'
    const widgets = htmlDecorations(makeState(doc, { selection: 0 })).filter(
      (deco) => deco.kind === 'widget',
    )
    const widget = widgetAt(widgets, 0, HtmlBlockWidget, 'quoted div')
    expect(widget.source).toBe('<div>\nhi there\n</div>')
    expect(widget.toDOM().textContent).not.toContain('>')
  })

  test('a <script> block comes out sanitized', () => {
    const doc = '<script>alert(1)</script>\n\nx'
    const view = realView(doc)
    const widgets = htmlDecorations(view.state).filter((deco) => deco.kind === 'widget')
    expect(widgets).toHaveLength(1)
    const dom = widgetAt(widgets, 0, HtmlBlockWidget, 'script block').toDOM()
    expect(dom.querySelector('script')).toBeNull()
    expect(dom.textContent).not.toContain('alert')
    view.destroy()
  })
})

describe('suppression and modes', () => {
  test('widgets vanish when the selection touches the opener line', () => {
    const state = makeState(SIMPLE, { selection: 3 })
    const pair = detailsAnalysis(state).pairs[0]!
    const decos = htmlDecorations(state)
    expect(
      decos.filter((deco) => deco.kind === 'widget' && deco.from === pair.openerFrom),
    ).toHaveLength(0)
  })

  test('source mode contributes no widgets or hides', () => {
    const state = makeState(FIXTURE, { selection: 0, mode: 'source' })
    const decos = htmlDecorations(state)
    expect(decos.filter((deco) => deco.kind === 'widget' || deco.kind === 'hide')).toHaveLength(0)
  })

  test('the large-file force (effective mode) blanks this layer too', () => {
    const state = makeState(SIMPLE, {
      selection: AFTER,
      mode: 'live',
      overrides: { sourceModeThreshold: 4 },
    })
    expect(htmlDecorations(state)).toHaveLength(0)
  })
})

describe('block.details command', () => {
  test('wraps a multi-line selection with pure insertions; summary placeholder selected', () => {
    const state = makeState('alpha\nbeta\ngamma', { selection: { anchor: 0, head: 10 } })
    const next = run(wrapInDetails, state)
    expect(next.sliceDoc()).toBe(
      '<details>\n<summary>Details</summary>\n\nalpha\nbeta\n\n</details>\n\ngamma',
    )
    const main = next.selection.main
    expect(next.sliceDoc(main.from, main.to)).toBe('Details')
  })

  test('a text line after the wrap stays outside the closer block', () => {
    const state = makeState('alpha\nbeta\ngamma **bold**', { selection: 7 })
    const wrapped = run(wrapInDetails, state)
    const doc = wrapped.sliceDoc()
    // Re-parse with the cursor away from every block, as the user sees it.
    const view = makeState(doc, { selection: 0 })
    const gamma = doc.indexOf('gamma')
    const hidesGamma = htmlDecorations(view).filter((deco) => deco.from <= gamma && deco.to > gamma)
    expect(hidesGamma).toEqual([])
    expect(detailsAnalysis(view).pairs).toHaveLength(1)
  })

  test('byte safety: every byte outside the inserted ranges is untouched', () => {
    const doc = '# Title\n\nalpha\nbeta\n\ntail'
    const from = doc.indexOf('alpha')
    const to = doc.indexOf('beta') + 'beta'.length
    const state = makeState(doc, { selection: { anchor: from, head: to } })
    const next = run(wrapInDetails, state)
    const openLen = '<details>\n<summary>Details</summary>\n\n'.length
    // Prefix, wrapped body, and suffix all byte-identical.
    expect(next.sliceDoc(0, from)).toBe(doc.slice(0, from))
    expect(next.sliceDoc(from + openLen, to + openLen)).toBe(doc.slice(from, to))
    const closeLen = '\n\n</details>'.length
    expect(next.sliceDoc(to + openLen + closeLen)).toBe(doc.slice(to))
  })

  test('empty selection wraps the current line', () => {
    const state = makeState('one\ntwo\nthree', { selection: 5 })
    const next = run(wrapInDetails, state)
    expect(next.sliceDoc()).toBe(
      'one\n<details>\n<summary>Details</summary>\n\ntwo\n\n</details>\n\nthree',
    )
  })

  test('CRLF state: inserted framing uses \\r\\n, no lone \\n corruption', () => {
    const doc = 'alpha\r\nbeta\r\ngamma'
    const state = makeState(doc, {
      selection: { anchor: 0, head: 10 },
      overrides: { lineSeparator: '\r\n' },
    })
    const next = run(wrapInDetails, state)
    const text = next.sliceDoc()
    expect(text).toBe(
      '<details>\r\n<summary>Details</summary>\r\n\r\nalpha\r\nbeta\r\n\r\n</details>\r\n\r\ngamma',
    )
    const loneLf = [...text].filter((ch, i) => ch === '\n' && text[i - 1] !== '\r')
    expect(loneLf).toHaveLength(0)
    expect(next.sliceDoc(next.selection.main.from, next.selection.main.to)).toBe('Details')
  })

  test('respects readOnly', () => {
    const state = makeState('text', { overrides: { readOnly: true } })
    const handled = wrapInDetails({
      state,
      dispatch: () => {
        throw new Error('readOnly command must not dispatch')
      },
    })
    expect(handled).toBe(false)
  })

  test('registered in the catalogue with group and slash metadata', () => {
    const command = allCommands(makeState('x')).find((entry) => entry.id === 'block.details')
    assert.ok(command, 'block.details must be in the catalogue')
    expect(command.group).toBe('block')
    assert.ok(command.slash, 'slash metadata expected')
    expect(command.slash.keywords).toContain('details')
    expect(command.icon).toMatch(/^i-lucide-/)
  })

  test('active with the cursor inside a pair, inactive outside', () => {
    const inside = makeState(SIMPLE, { selection: SIMPLE.indexOf('Body') })
    const outside = makeState(SIMPLE, { selection: AFTER })
    expect(commandStates(inside)['block.details']?.active).toBe(true)
    expect(commandStates(outside)['block.details']?.active).toBe(false)
  })
})

describe('fold effects on a real view', () => {
  test('initial folds: closed pairs fold, <details open> stays unfolded, doc untouched', async () => {
    const view = realView(FIXTURE, 0)
    await settle()
    const { pairs } = detailsAnalysis(view.state)
    const spans = foldedSpans(view.state)
    for (const pair of pairs) {
      if (pair.selfContained) continue
      const expected = { from: pair.openerTo, to: pair.closerTo }
      if (pair.initiallyOpen) expect(spans).not.toContainEqual(expected)
      else expect(spans).toContainEqual(expected)
    }
    expect(view.state.sliceDoc()).toBe(FIXTURE)
    view.destroy()
  })

  test('toggleDetailsFold folds and unfolds; the open attribute is never written', async () => {
    const doc = '<details open>\n<summary>Demo</summary>\n\nbody\n\n</details>\n\nx'
    const view = realView(doc)
    await settle()
    const pair = detailsAnalysis(view.state).pairs[0]!
    expect(detailsFolded(view.state, pair)).toBe(false)

    expect(toggleDetailsFold(view, pair.openerFrom)).toBe(true)
    expect(detailsFolded(view.state, pair)).toBe(true)
    expect(foldedSpans(view.state)).toContainEqual({ from: pair.openerTo, to: pair.closerTo })

    expect(toggleDetailsFold(view, pair.openerFrom)).toBe(true)
    expect(detailsFolded(view.state, pair)).toBe(false)

    // Fold state is view state only: the document never changed.
    expect(view.state.sliceDoc()).toBe(doc)
    view.destroy()
  })

  test('a drifted fold end still reads as folded, and the toggle unfolds it', async () => {
    const doc = '<details>\n<summary>Drift</summary>\n\nbody\n\n</details>\n\nx'
    const view = realView(doc)
    await settle()
    let pair = detailsAnalysis(view.state).pairs[0]!
    expect(detailsFolded(view.state, pair)).toBe(true)

    // Grow the closer block: the recomputed closerTo drifts past the
    // recorded fold's mapped end.
    const closerEnd = doc.indexOf('</details>') + '</details>'.length
    view.dispatch({ changes: { from: closerEnd, insert: ' tail' }, userEvent: 'input.type' })
    await settle()
    pair = detailsAnalysis(view.state).pairs[0]!
    expect(detailsFolded(view.state, pair)).toBe(true)

    expect(toggleDetailsFold(view, pair.openerFrom)).toBe(true)
    expect(detailsFolded(view.state, pair)).toBe(false)
    expect(foldedSpans(view.state)).toHaveLength(0)
    view.destroy()
  })

  test('an unfold CodeMirror dispatches alone still reopens the chevron', async () => {
    const view = realView(SIMPLE)
    await settle()
    const pair = detailsAnalysis(view.state).pairs[0]!
    expect(detailsFolded(view.state, pair)).toBe(true)
    const folded = foldedSpans(view.state)[0]!

    // Clicking `.cm-foldPlaceholder` dispatches the unfold with no redraw
    // effect and no doc/selection change; the widget must still redraw open.
    view.dispatch({ effects: unfoldEffect.of(folded) })

    expect(detailsFolded(view.state, pair)).toBe(false)
    const decos = collect(view.state.field(htmlBlockField))
    const widget = widgetAt(decos, 0, DetailsToggleWidget, 'unfolded via placeholder')
    expect(widget.open).toBe(true)
    view.destroy()
  })

  test('a user unfold is never re-folded by the initializer', async () => {
    const doc = '<details>\n<summary>Once</summary>\n\nbody\n\n</details>\n\nx'
    const view = realView(doc)
    await settle()
    const pair = detailsAnalysis(view.state).pairs[0]!
    expect(detailsFolded(view.state, pair)).toBe(true)

    toggleDetailsFold(view, pair.openerFrom)
    expect(detailsFolded(view.state, pair)).toBe(false)

    // An unrelated edit reruns the initializer; the pair stays unfolded.
    view.dispatch({
      changes: { from: view.state.doc.length, insert: 'y' },
      userEvent: 'input.type',
    })
    await settle()
    const after = detailsAnalysis(view.state).pairs[0]!
    expect(detailsFolded(view.state, after)).toBe(false)
    view.destroy()
  })

  test('a user unfold stays unfolded in a note with very many pairs', async () => {
    const doc = `${'<details>\n\nbody\n\n</details>\n\n'.repeat(520)}x`
    const view = realView(doc)
    await settle()
    const pair = detailsAnalysis(view.state).pairs[0]!
    expect(toggleDetailsFold(view, pair.openerFrom)).toBe(true)
    view.dispatch({ changes: { from: view.state.doc.length, insert: 'y' } })
    await settle()
    expect(detailsFolded(view.state, detailsAnalysis(view.state).pairs[0]!)).toBe(false)
    // Blocks pasted and deleted again push no remembered one out.
    const end = view.state.doc.length
    for (let i = 0; i < 2; i++) {
      view.dispatch({ changes: { from: end, insert: `\n\n${doc}` } })
      await settle()
      view.dispatch({ changes: { from: end, to: view.state.doc.length } })
      await settle()
    }
    expect(detailsFolded(view.state, detailsAnalysis(view.state).pairs[0]!)).toBe(false)
    view.destroy()
  })

  test('replacing the opener tag does not re-fold a user unfold', async () => {
    const doc = 'a\n\n<details>\n<summary>S</summary>\n\nbody\n\n</details>\n\nx'
    const view = realView(doc)
    await settle()
    const opener = doc.indexOf('<details>')
    expect(toggleDetailsFold(view, opener)).toBe(true)
    view.dispatch({ changes: { from: opener, to: opener + 9, insert: '<details class="x">' } })
    await settle()
    expect(detailsFolded(view.state, detailsAnalysis(view.state).pairs[0]!)).toBe(false)
    view.destroy()
  })

  test('a line inserted at the opener start does not re-fold a user unfold', async () => {
    const doc = 'intro\n\n<details>\n<summary>Once</summary>\n\nbody\n\n</details>\n\nx'
    const view = realView(doc)
    const pair = detailsAnalysis(view.state).pairs[0]!
    // Wait for the default fold, bounded.
    for (let i = 0; !detailsFolded(view.state, pair); i++) {
      if (i > 100) throw new Error('the default fold never arrived')
      await settle()
    }
    toggleDetailsFold(view, pair.openerFrom)
    expect(detailsFolded(view.state, pair)).toBe(false)

    view.dispatch({ changes: { from: pair.openerFrom, insert: '\n' }, userEvent: 'input' })
    // Asserting that no fold arrives, so a fixed drain is the right wait.
    await settle()
    await settle()
    const after = detailsAnalysis(view.state).pairs[0]!
    expect(after.openerFrom).toBe(pair.openerFrom + 1)
    expect(detailsFolded(view.state, after)).toBe(false)
    view.destroy()
  })
})
