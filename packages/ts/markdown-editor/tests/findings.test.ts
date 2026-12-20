/**
 * Host-pushed finding markers: what a push draws, how a marker rides an edit,
 * and that an editor nobody pushes to does no work per transaction.
 */

import assert from 'node:assert/strict'
import { describe, expect, test } from 'vitest'
import { editorCore, editorFindings, editorVue, helpers, vue } from './setup-dom.ts'
import type { NoteFinding } from '../src/findings.ts'

const { useMarkdownEditor } = editorVue
const { clearNoteFindings, setNoteFindings } = editorCore
const { noteFindingLines } = editorFindings
// Same module instance `editorCore` loaded, so this is safe after the DOM setup.
const { noteFindingsField } = await import('../src/findings.ts')
const { stubProvider } = helpers

function mount(initial: string) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const scope = vue.effectScope()
  const editor = scope.run(() =>
    useMarkdownEditor(vue.ref(host), {
      doc: vue.ref(initial),
      // Source mode: every line is a plain `.cm-line`, no widgets in the way.
      mode: vue.ref('source' as const),
      options: { provider: stubProvider() },
    }),
  )
  assert.ok(editor, 'a fresh effect scope must run its setup')
  const view = editor.view.value
  assert.ok(view, 'mounting must create an EditorView')
  return { view, scope }
}

function marked(view: { dom: HTMLElement }): HTMLElement[] {
  return [...view.dom.querySelectorAll<HTMLElement>('.cm-line.cm-note-finding')]
}

const error = (line: number, message = 'boom'): NoteFinding => ({ line, level: 'error', message })

describe('note findings', () => {
  test('a push marks the line with its level and message', () => {
    const { view, scope } = mount('one\ntwo\nthree')
    setNoteFindings(view, [error(2, 'duplicate section')])
    const lines = marked(view)
    expect(lines.length).toBe(1)
    expect(lines[0]?.textContent).toBe('two')
    expect(lines[0]?.classList.contains('cm-note-finding-error')).toBe(true)
    expect(lines[0]?.getAttribute('title')).toBe('duplicate section')
    expect(noteFindingLines(view)).toEqual([2])
    scope.stop()
  })

  test('warning and info carry their own classes', () => {
    const { view, scope } = mount('a\nb')
    setNoteFindings(view, [
      { line: 1, level: 'warning', message: 'w' },
      { line: 2, level: 'info', message: 'i' },
    ])
    const [a, b] = marked(view)
    expect(a?.classList.contains('cm-note-finding-warning')).toBe(true)
    expect(b?.classList.contains('cm-note-finding-info')).toBe(true)
    scope.stop()
  })

  test('muted marks a line only when every finding on it is muted', () => {
    const { view, scope } = mount('a\nb')
    setNoteFindings(view, [
      { line: 1, level: 'error', message: 'old', muted: true },
      { line: 2, level: 'error', message: 'old', muted: true },
      { line: 2, level: 'warning', message: 'new' },
    ])
    const [a, b] = marked(view)
    expect(a?.classList.contains('cm-note-finding-muted')).toBe(true)
    expect(b?.classList.contains('cm-note-finding-muted')).toBe(false)
    scope.stop()
  })

  test('several findings on a line share it: highest level, stacked messages', () => {
    const { view, scope } = mount('a')
    setNoteFindings(view, [
      { line: 1, level: 'info', message: 'first' },
      { line: 1, level: 'warning', message: 'second' },
    ])
    const lines = marked(view)
    expect(lines.length).toBe(1)
    expect(lines[0]?.classList.contains('cm-note-finding-warning')).toBe(true)
    expect(lines[0]?.classList.contains('cm-note-finding-info')).toBe(false)
    expect(lines[0]?.getAttribute('title')).toBe('first\nsecond')
    scope.stop()
  })

  test('a second push replaces, clear empties, an empty push clears', () => {
    const { view, scope } = mount('a\nb\nc')
    setNoteFindings(view, [error(1)])
    setNoteFindings(view, [error(3)])
    expect(noteFindingLines(view)).toEqual([3])
    clearNoteFindings(view)
    expect(marked(view).length).toBe(0)
    setNoteFindings(view, [error(2)])
    setNoteFindings(view, [])
    expect(noteFindingLines(view)).toEqual([])
    scope.stop()
  })

  test('clearing an empty editor dispatches nothing', () => {
    const { view, scope } = mount('a')
    const before = view.state
    clearNoteFindings(view)
    setNoteFindings(view, [])
    expect(view.state).toBe(before)
    scope.stop()
  })

  test('lines the document lacks are dropped, valid siblings stay', () => {
    const { view, scope } = mount('a\nb')
    setNoteFindings(view, [error(0), error(9), error(1.5), error(2)])
    expect(noteFindingLines(view)).toEqual([2])
    scope.stop()
  })

  test('a marker follows its line through edits above it', () => {
    const { view, scope } = mount('a\nb\nc')
    setNoteFindings(view, [error(2)])
    view.dispatch({ changes: { from: 0, insert: 'new\n' } })
    expect(noteFindingLines(view)).toEqual([2 + 1])
    expect(marked(view)[0]?.textContent).toBe('b')
    // Deleting the inserted line brings it back.
    view.dispatch({ changes: { from: 0, to: 4 } })
    expect(noteFindingLines(view)).toEqual([2])
    scope.stop()
  })

  test('a newline inserted at the start of the marked line moves the marker down with it', () => {
    const { view, scope } = mount('a\nb\nc')
    setNoteFindings(view, [error(2)])
    view.dispatch({ changes: { from: view.state.doc.line(2).from, insert: '\n' } })
    expect(view.state.doc.toString()).toBe('a\n\nb\nc')
    expect(noteFindingLines(view)).toEqual([3])
    expect(marked(view)[0]?.textContent).toBe('b')
    scope.stop()
  })

  test('typing at the start of the marked line keeps the marker on it', () => {
    const { view, scope } = mount('a\nb\nc')
    setNoteFindings(view, [error(2)])
    view.dispatch({ changes: { from: view.state.doc.line(2).from, insert: 'x' } })
    expect(noteFindingLines(view)).toEqual([2])
    expect(marked(view)[0]?.textContent).toBe('xb')
    scope.stop()
  })

  test('an edit on another line leaves the marker where it is', () => {
    const { view, scope } = mount('a\nb\nc')
    setNoteFindings(view, [error(2)])
    const c = view.state.doc.line(3)
    view.dispatch({ changes: { from: c.from, to: c.to, insert: 'changed' } })
    expect(noteFindingLines(view)).toEqual([2])
    scope.stop()
  })

  test('typing on the marked line keeps the marker on it', () => {
    const { view, scope } = mount('a\nb\nc')
    setNoteFindings(view, [error(2)])
    const b = view.state.doc.line(2)
    view.dispatch({ changes: { from: b.to, insert: ' more' } })
    expect(marked(view)[0]?.textContent).toBe('b more')
    scope.stop()
  })

  test('retyping the marked line keeps its marker', () => {
    const { view, scope } = mount('a\nb\nc')
    setNoteFindings(view, [error(2)])
    const b = view.state.doc.line(2)
    view.dispatch({ changes: { from: b.from, to: b.to, insert: 'replaced' } })
    expect(marked(view)[0]?.textContent).toBe('replaced')
    scope.stop()
  })

  test('deleting the marked line removes its marker', () => {
    const { view, scope } = mount('a\nb\nc')
    setNoteFindings(view, [error(2)])
    const b = view.state.doc.line(2)
    view.dispatch({ changes: { from: b.from, to: b.to + 1 } })
    expect(marked(view).length).toBe(0)
    expect(noteFindingLines(view)).toEqual([])
    scope.stop()
  })

  test('a deletion taking the newline before the line removes its marker too', () => {
    const { view, scope } = mount('a\nb\nc')
    setNoteFindings(view, [error(2)])
    const a = view.state.doc.line(1)
    const b = view.state.doc.line(2)
    view.dispatch({ changes: { from: a.to, to: b.to } })
    expect(view.state.doc.toString()).toBe('a\nc')
    expect(noteFindingLines(view)).toEqual([])
    scope.stop()
  })

  test('deleting the whole line above a flagged blank line keeps its marker', () => {
    const { view, scope } = mount('a\nb\n\nd')
    setNoteFindings(view, [error(3)])
    view.dispatch({ changes: { from: 2, to: 4 } })
    expect(view.state.doc.toString()).toBe('a\n\nd')
    expect(noteFindingLines(view)).toEqual([2])
    scope.stop()
  })

  test('backspacing a flagged blank line away still removes its marker', () => {
    const { view, scope } = mount('a\nb\n\nd')
    setNoteFindings(view, [error(3)])
    view.dispatch({ changes: { from: 3, to: 4 } })
    expect(view.state.doc.toString()).toBe('a\nb\nd')
    expect(noteFindingLines(view)).toEqual([])
    scope.stop()
  })

  test('a line break inserted at the start of the marked line moves the marker with its text', () => {
    const { view, scope } = mount('a\nb\nc')
    setNoteFindings(view, [error(2)])
    view.dispatch({ changes: { from: 2, insert: '\n' } })
    expect(noteFindingLines(view)).toEqual([3])
    expect(marked(view)[0]?.textContent).toBe('b')
    view.dispatch({ changes: { from: 0, insert: 'title\n' } })
    expect(noteFindingLines(view)).toEqual([4])
    scope.stop()
  })

  test('pasting several lines over the marked line text keeps the marker on the first', () => {
    const { view, scope } = mount('a\nb\nc')
    setNoteFindings(view, [error(2)])
    view.dispatch({ changes: { from: 2, to: 3, insert: 'x\ny' } })
    expect(view.state.doc.toString()).toBe('a\nx\ny\nc')
    expect(noteFindingLines(view)).toEqual([2])
    scope.stop()
  })

  test('typing at the start of the marked line keeps the marker on it', () => {
    const { view, scope } = mount('a\nb\nc')
    setNoteFindings(view, [error(2)])
    view.dispatch({ changes: { from: 2, insert: 'x' } })
    expect(noteFindingLines(view)).toEqual([2])
    expect(marked(view)[0]?.textContent).toBe('xb')
    scope.stop()
  })

  test('with nothing pushed, an edit leaves the field untouched', () => {
    // The cost claim: an editor whose host never pushes does no per-edit work.
    // Identity across a transaction means the update returned `value` as is.
    const { view, scope } = mount('a\nb')
    const before = view.state.field(noteFindingsField)
    view.dispatch({ changes: { from: 0, insert: 'x' } })
    expect(view.state.field(noteFindingsField)).toBe(before)
    scope.stop()
  })
})

describe('note findings on a rendered table', () => {
  const TABLE = 'intro\n\n| a | b |\n| --- | --- |\n| c | d |\n| e | f |\n\nend'

  function mountLive(overrides: Record<string, unknown> = {}) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const scope = vue.effectScope()
    const editor = scope.run(() =>
      useMarkdownEditor(vue.ref(host), {
        doc: vue.ref(TABLE),
        mode: vue.ref('live' as const),
        options: { provider: stubProvider(), tableEditing: 'cell', ...overrides },
      }),
    )
    const view = editor?.view.value
    assert.ok(view, 'mounting must create an EditorView')
    return { view, scope }
  }

  function rows(view: { dom: HTMLElement }): HTMLTableRowElement[] {
    return [...view.dom.querySelectorAll<HTMLTableRowElement>('.cm-table-widget tr')]
  }

  test('a finding on a table line marks its rendered row', () => {
    const { view, scope } = mountLive()
    setNoteFindings(view, [
      { line: 5, level: 'error', message: 'bad row' },
      { line: 4, level: 'warning', message: 'bad delimiter' },
    ])
    const [header, c, e] = rows(view)
    expect(c?.classList.contains('cm-note-finding-error')).toBe(true)
    expect(c?.getAttribute('title')).toBe('bad row')
    // The delimiter line is not rendered; its finding marks the header.
    expect(header?.classList.contains('cm-note-finding-warning')).toBe(true)
    expect(e?.classList.contains('cm-note-finding')).toBe(false)
    clearNoteFindings(view)
    expect(rows(view).some((tr) => tr.classList.contains('cm-note-finding'))).toBe(false)
    scope.stop()
  })

  test('a push while a cell editor is open marks the row and keeps the editor', () => {
    const { view, scope } = mountLive()
    const cell = [...view.dom.querySelectorAll('.cm-table-widget td')].find(
      (td) => td.textContent === 'c',
    )!
    cell.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }))
    const inner = editorCore.activeCellEditor(view)
    assert.ok(inner, 'the click must open a cell editor')
    setNoteFindings(view, [{ line: 5, level: 'error', message: 'bad row' }])
    expect(rows(view)[1]?.classList.contains('cm-note-finding-error')).toBe(true)
    expect(editorCore.activeCellEditor(view)).toBe(inner)
    expect(inner.dom.isConnected).toBe(true)
    scope.stop()
  })

  test('the row mark follows its row through an edit above the table', () => {
    const { view, scope } = mountLive()
    setNoteFindings(view, [{ line: 6, level: 'error', message: 'x' }])
    view.dispatch({ changes: { from: 0, insert: 'new\n' } })
    const marked = rows(view).filter((tr) => tr.classList.contains('cm-note-finding'))
    // The renderer pretty-prints its HTML, so a row's own textContent carries
    // whitespace between cells; compare the cells.
    expect(marked.map((tr) => [...tr.cells].map((cell) => cell.textContent))).toEqual([['e', 'f']])
    scope.stop()
  })
})
