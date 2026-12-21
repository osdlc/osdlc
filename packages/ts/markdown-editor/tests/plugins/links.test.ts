/** Live-preview decoration tests for the markdown-links plugin. */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

import { EditorView } from '@codemirror/view'
import { describe, expect, test } from 'vitest'
import { EditorState } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { syntaxTree } from '@codemirror/language'
import { blockWidgetField } from '../../src/decorations.ts'
import { redrawEffect } from '../../src/state.ts'
import { ImageWidget } from '../../src/plugins/embeds.ts'
import { commandStates } from '../../src/commands/catalogue.ts'
import { isUnresolvedReference } from '../../src/tree.ts'
import { collect, inlineDecorations, makeState, widgetAt } from '../helpers.ts'

/**
 * `blockWidgetField` after a redraw: the field's create may run before
 * `makeState` has the whole tree, and the redraw rebuilds it on the parsed one.
 */
function blockWidgets(state: EditorState) {
  return state.update({ effects: redrawEffect.of(null) }).state.field(blockWidgetField)
}

describe('markdown links', () => {
  test('markdown link shows label only', () => {
    const state = makeState('a [label](https://x.y) b\n\nx', { selection: 26 })
    const decos = inlineDecorations(state)
    expect(decos).toContainEqual(
      expect.objectContaining({ from: 3, to: 8, kind: 'mark', class: 'cm-link' }),
    )
    expect(decos).toContainEqual(expect.objectContaining({ from: 2, to: 3, kind: 'hide' }))
    expect(decos).toContainEqual(expect.objectContaining({ from: 8, to: 22, kind: 'hide' }))
  })

  test('markdown image with absolute URL renders below the line', () => {
    const state = makeState('![alt](https://x.y/i.png)\n\nx', { selection: 27 })
    const block = collect(state.field(blockWidgetField))
    expect(block).toHaveLength(1)
    const image = widgetAt(block, 0, ImageWidget, 'block image')
    expect(image.src).toBe('https://x.y/i.png')
    expect(image.alt).toBe('alt')
  })

  test("an image in a table's last row is drawn by the table only, not below it", () => {
    const doc = 'intro\n\n| a | b |\n| - | - |\n| ![x](https://e.com/i.png) | 2 |\n\nend'
    expect(collect(blockWidgets(makeState(doc, { selection: 0 })))).toHaveLength(0)
  })

  test('an image in a table shown as source keeps its block preview off the cursor line', () => {
    const doc = 'intro\n\n| a | b |\n| - | - |\n| ![x](https://e.com/i.png) | 2 |\n\nend'
    const state = makeState(doc, { selection: 9, overrides: { tableEditing: 'source' } })
    expect(collect(blockWidgets(state))).toHaveLength(1)
    const omitted = makeState(doc, { selection: 0, overrides: { omit: ['core.tables'] } })
    expect(collect(blockWidgets(omitted))).toHaveLength(1)
  })

  test('a bracketed span with no reference definition stays literal text', () => {
    const state = makeState('See [1] and arr[0] here [TODO].\n\nx', { selection: 33 })
    const decos = inlineDecorations(state)
    expect(decos.filter((d) => d.class === 'cm-link')).toHaveLength(0)
    expect(decos.filter((d) => d.kind === 'hide')).toHaveLength(0)
    expect(commandStates(makeState('See [1] here', { selection: 5 }))['link.remove']?.enabled).toBe(
      false,
    )
  })

  test('collapsed and full references with no definition stay literal text', () => {
    const doc =
      'a [foo][] b [foo][bar] c [x][foo] d [baz][]\n\n[foo]: https://f.x\n\n[baz]: https://b.x\n\ny'
    const decos = inlineDecorations(makeState(doc, { selection: doc.length }))
    const links = decos.filter((d) => d.class === 'cm-link').map((d) => doc.slice(d.from, d.to))
    // `[foo][bar]` names no definition; the other three resolve.
    expect(links).toEqual(['foo', 'x', 'baz'])
    const lone = 'See [foo][] and [a][b] here.\n\nx'
    const loneDecos = inlineDecorations(makeState(lone, { selection: lone.length }))
    expect(loneDecos.filter((d) => d.class === 'cm-link')).toHaveLength(0)
    expect(loneDecos.filter((d) => d.kind === 'hide')).toHaveLength(0)
  })

  test('a shortcut reference with a definition still renders as a link', () => {
    const doc = 'See [Foo  Bar] here.\n\n[foo bar]: https://x.y\n\nx'
    const decos = inlineDecorations(makeState(doc, { selection: doc.length }))
    expect(decos).toContainEqual(
      expect.objectContaining({ from: 5, to: 13, kind: 'mark', class: 'cm-link' }),
    )
  })

  test('a reference is not judged unresolved before the parse reaches its definition', () => {
    // Big enough that the create-time parse budget stops well short of the
    // definition at the end; the precondition below pins that.
    const filler = 'Lorem ipsum dolor sit amet.\n\n'.repeat(100_000)
    const doc = `See [x] here.\n\n${filler}[x]: https://x.y\n`
    const state = EditorState.create({ doc, extensions: markdown() })
    const tree = syntaxTree(state)
    expect(tree.length).toBeLessThan(doc.length)
    const link = tree.resolveInner(doc.indexOf('[x]') + 1, 1)
    expect(link?.name).toBe('Link')
    expect(isUnresolvedReference(state, link)).toBe(false)
  })

  test('an angle-bracket destination resolves without its brackets', () => {
    const doc = 'x\n\n![a](<img.png>)\n\n![b](<https://x.y/a b.png>)'
    const state = makeState(doc, { selection: 0 })
    const block = collect(blockWidgets(state))
    expect(block).toHaveLength(2)
    expect(widgetAt(block, 0, ImageWidget, 'asset image').src).toBe('/assets/img.png')
    expect(widgetAt(block, 1, ImageWidget, 'direct image').src).toBe('https://x.y/a b.png')
    const hides = inlineDecorations(state).filter((d) => d.kind === 'hide')
    expect(hides).toHaveLength(2)
  })

  test('a bare destination undoes its backslash escapes, like the bracketed form', () => {
    const state = makeState('x\n\n![a](img\\.png)', { selection: 0 })
    const block = collect(blockWidgets(state))
    expect(widgetAt(block, 0, ImageWidget, 'asset image').src).toBe('/assets/img.png')
  })

  test('a multi-line image or link title does not crash the live view', () => {
    for (const doc of [
      '![alt\ntext](https://x.y/i.png)\n\nx',
      '[a](https://x.y\n"title") b\n\nx',
    ]) {
      const view = new EditorView({ state: makeState(doc, { selection: doc.length }) })
      view.dispatch({ selection: { anchor: 0 } })
      view.dispatch({ selection: { anchor: doc.length } })
      expect(view.state.doc.toString()).toBe(doc)
      view.destroy()
    }
  })
})

describe('links spanning a line break', () => {
  const crossesBreak = (state: ReturnType<typeof makeState>) =>
    inlineDecorations(state).filter(
      (d) =>
        (d.kind === 'hide' || d.kind === 'widget') &&
        state.doc.lineAt(d.from).number !== state.doc.lineAt(d.to).number,
    )

  test('a link whose title sits on the next line hides no line break', () => {
    const doc = 'start\n\n[a](http://x\n"title") tail\n\nend'
    const state = makeState(doc, { selection: 0 })
    expect(crossesBreak(state)).toEqual([])
    // The hidden markup is still hidden, one line at a time.
    const hides = inlineDecorations(state).filter((d) => d.kind === 'hide')
    expect(hides).toContainEqual(expect.objectContaining({ from: 9, to: 19 }))
    expect(hides).toContainEqual(expect.objectContaining({ from: 20, to: 28 }))
  })

  test('the view mounts and moves the caret off such a link without throwing', () => {
    const doc = 'start\n\n[a](http://x\n"title") tail\n\nend'
    const view = new EditorView({ state: makeState(doc, { selection: 9 }), parent: document.body })
    expect(() => view.dispatch({ selection: { anchor: 0 } })).not.toThrow()
    view.destroy()
    expect(
      () => new EditorView({ state: makeState('![a](\nhttp://x.png)\n\nend', { selection: 22 }) }),
    ).not.toThrow()
  })
})
