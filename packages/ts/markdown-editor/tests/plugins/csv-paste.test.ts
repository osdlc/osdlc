/**
 * CSV on the clipboard pastes as cells. The reading view's table copy button
 * writes `toCsv` text and nothing else, so that is the format a paste into a
 * live table meets; prose with commas stays text.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { afterEach, describe, expect, test } = await import('vitest')
const { markdown, markdownLanguage } = await import('@codemirror/lang-markdown')
const { EditorSelection } = await import('@codemirror/state')
const { EditorView } = await import('@codemirror/view')
const { toCsv } = await import('@osdlc/gfm-table')
const { gridFromClipboard } = await import('../../src/plugins/table-clipboard.ts')
const { activeCellEditor } = await import('../../src/plugins/table-cell-editor.ts')
const { redrawEffect } = await import('../../src/state.ts')
const { makeState } = await import('../helpers.ts')

type EditorViewType = import('@codemirror/view').EditorView

const MD = markdown({ base: markdownLanguage })

describe('CSV on the clipboard', () => {
  test('code and prose with commas stay text', () => {
    expect(gridFromClipboard({ html: '', text: 'f(a,b)\ng(c,d)' }, MD)).toBeNull()
    expect(gridFromClipboard({ html: '', text: 'Hello, world\r\nand more, words' }, MD)).toBeNull()
  })

  test('the clipboard tries CSV after TSV and markdown rows', () => {
    expect(gridFromClipboard({ html: '', text: 'a,b\r\nc,d' }, MD)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ])
    expect(gridFromClipboard({ html: '', text: 'a,b\tc\nd,e\tf' }, MD)).toEqual([
      ['a,b', 'c'],
      ['d,e', 'f'],
    ])
    expect(gridFromClipboard({ html: '', text: '| a,b | c |' }, MD)).toEqual([['a,b', 'c']])
  })
})

const DOC = 'before\n\n| a | b |\n| --- | --- |\n| c | d |\n\nafter'

const views: EditorViewType[] = []

afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
})

describe('pasting CSV into a cell', () => {
  test('fills cells from the cell on, growing the table', () => {
    const view = new EditorView({
      state: makeState(DOC, { selection: 0, overrides: { tableEditing: 'cell' } }),
      parent: document.body,
    })
    views.push(view)
    view.dispatch({ effects: redrawEffect.of(null) })
    const target = Array.from(view.dom.querySelectorAll('.cm-table-widget td')).find(
      (cell) => cell.textContent === 'c',
    )!
    target.dispatchEvent(
      new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }),
    )
    const inner = activeCellEditor(view)!
    inner.dispatch({ selection: EditorSelection.cursor(inner.state.doc.length) })
    const data = new DataTransfer()
    data.setData(
      'text/plain',
      toCsv([
        ['x', 'y|z'],
        ['1,5', 'w'],
      ]),
    )
    inner.contentDOM.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    )
    expect(view.state.doc.toString()).toBe(
      'before\n\n| a | b |\n| --- | --- |\n| x | y\\|z |\n| 1,5 | w |\n\nafter',
    )
  })
})
