/**
 * The `tablePadding` option: an edited table is padded with
 * `padTable` once the selection head leaves its lines.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { afterEach, describe, expect, test } = await import('vitest')
const { redo, undo } = await import('@codemirror/commands')
const { EditorSelection, EditorState, Transaction } = await import('@codemirror/state')
const { markdownEditorExtensions } = await import('../../src/index.ts')
const { EditorView, runScopeHandlers } = await import('@codemirror/view')
const { activeCellEditor } = await import('../../src/plugins/table-cell-editor.ts')
const { redrawEffect } = await import('../../src/state.ts')
const { planCellWrites, cellWritesSpec } = await import('../../src/plugins/table-writes.ts')
const { tableAt } = await import('../../src/plugins/table-range.ts')
const { makeState, stubProvider } = await import('../helpers.ts')

type EditorState = import('@codemirror/state').EditorState
type StateCommand = import('@codemirror/state').StateCommand
type EditorViewType = import('@codemirror/view').EditorView
type TablePadding = import('../../src/index.ts').TablePadding

const TABLE = 'intro\n\n| a | b |\n| --- | --- |\n| c | d |\n\nafter'
const PADDED = 'intro\n\n| a   | b   |\n| --- | --- |\n| c   | d   |\n\nafter'

function stateOf(doc: string, tablePadding?: TablePadding, head = 0): EditorState {
  return makeState(doc, {
    selection: head,
    overrides: tablePadding === undefined ? {} : { tablePadding },
  })
}

/** Insert `text` at `at` as typing, the head after it. */
function type(state: EditorState, at: number, text: string): EditorState {
  return state.update({
    changes: { from: at, insert: text },
    selection: EditorSelection.cursor(at + text.length),
    userEvent: 'input.type',
  }).state
}

/** Move the head to `pos`, as a click would. */
function moveTo(state: EditorState, pos: number): EditorState {
  return state.update({ selection: EditorSelection.cursor(pos), userEvent: 'select' }).state
}

/** Type `text` into the doc before `marker`, then click at the doc end, below the table. */
function editAndLeave(doc: string, marker: string, text: string, padding?: TablePadding): string {
  const at = doc.indexOf(marker)
  let state = stateOf(doc, padding, at)
  state = type(state, at, text)
  return moveTo(state, state.doc.length).doc.toString()
}

describe('tablePadding on', () => {
  test('an edited table is padded when the head leaves it, and not before', () => {
    const at = TABLE.indexOf('c |')
    let state = stateOf(TABLE, true, at)
    state = type(state, at + 1, 'x')
    // Still in the table: only the typed byte changed.
    expect(state.doc.toString()).toBe(TABLE.replace('| c |', '| cx |'))
    state = moveTo(state, state.doc.line(state.doc.lines).from)
    expect(state.doc.toString()).toBe(
      'intro\n\n| a   | b   |\n| --- | --- |\n| cx  | d   |\n\nafter',
    )
    expect(state.selection.main.head).toBe(state.doc.toString().indexOf('after'))
  })

  test('bytes outside the table are unchanged, and padding twice changes nothing', () => {
    const doc = `before\n${TABLE}\n\n| e | f |\n|---|---|\n| g | h |\n\nend`
    const padded = editAndLeave(doc, 'c |', 'x', true)
    const start = doc.indexOf('| a')
    const end = doc.indexOf('\n\nafter')
    expect(padded.slice(0, start)).toBe(doc.slice(0, start))
    expect(padded.slice(padded.indexOf('\n\nafter'))).toBe(doc.slice(end))
    // The other, untouched table keeps its compact delimiter row.
    expect(padded).toContain('|---|---|')
    // A padded table edited without changing its widths stays as typed.
    const again = editAndLeave(padded, 'xc', 'y', true)
    expect(again).toBe(padded.replace('| xc  |', '| yxc |'))
  })

  test('moving through a table without editing it pads nothing', () => {
    let state = stateOf(TABLE, true, 0)
    state = moveTo(state, TABLE.indexOf('c |'))
    state = moveTo(state, 0)
    expect(state.doc.toString()).toBe(TABLE)
  })

  test('a cell over the cap is left as is and does not widen its column', () => {
    const doc = '| a | b |\n| :-- | --: |\n| a long cell | x |\n\nz'
    expect(editAndLeave(doc, 'x |', 'y', { maxColumnWidth: 5 })).toBe(
      '| a    |    b |\n| :--- | ---: |\n| a long cell |   yx |\n\nz',
    )
    // `true` caps at 40, so the same cell widens its column.
    expect(editAndLeave(doc, 'x |', 'y', true)).toBe(
      '| a           |    b |\n| :---------- | ---: |\n| a long cell |   yx |\n\nz',
    )
  })

  test('a table with a pipe after an escaped backslash is left unchanged', () => {
    const doc = '| a | b |\n| --- | --- |\n| c\\\\| d |\n\nz'
    expect(editAndLeave(doc, 'd |', 'x', true)).toBe(doc.replace('d |', 'xd |'))
  })

  test('undo takes the padding back, and leaving again does not redo it', () => {
    const at = TABLE.indexOf('c |')
    let state = type(stateOf(TABLE, true, at), at + 1, 'x')
    const typed = state.doc.toString()
    state = moveTo(state, 0)
    expect(state.doc.toString()).not.toBe(typed)
    let undone = state
    undo({ state, dispatch: (tr) => (undone = tr.state) })
    expect(undone.doc.toString()).toBe(typed)
    expect(moveTo(undone, 0).doc.toString()).toBe(typed)
  })

  test('a paste into cells pads once the head leaves the table', () => {
    let state = stateOf(TABLE, true, TABLE.indexOf('c |'))
    const table = tableAt(state, TABLE.indexOf('| a'))!
    const plan = planCellWrites(
      state,
      table,
      { top: 1, left: 0, bottom: 1, right: 1 },
      () => 'xyzw',
    )
    state = state.update(cellWritesSpec(plan!, 'input.paste')).state
    expect(state.doc.toString()).toBe(TABLE.replace('| c | d |', '| xyzw | xyzw |'))
    expect(moveTo(state, 0).doc.toString()).toBe(
      'intro\n\n| a    | b    |\n| ---- | ---- |\n| xyzw | xyzw |\n\nafter',
    )
  })
})

/** Run a history command headless. */
function history(command: StateCommand, state: EditorState): EditorState {
  let next = state
  command({ state, dispatch: (tr) => (next = tr.state) })
  return next
}

const TWO =
  'intro\n\n| a | b |\n| --- | --- |\n| c | d |\n\n| e | f |\n| --- | --- |\n| g | h |\n\nend'

describe('tablePadding edge cases', () => {
  test('redo puts the padding back', () => {
    const at = TABLE.indexOf('c |')
    const typed = type(stateOf(TABLE, true, at), at, 'x')
    const left = moveTo(typed, typed.doc.length)
    const padded = left.doc.toString()
    const undone = history(undo, left)
    expect(undone.doc.toString()).toBe(typed.doc.toString())
    const redone = history(redo, undone)
    expect(redone.doc.toString()).toBe(padded)
    expect(moveTo(redone, 0).doc.toString()).toBe(padded)
  })

  test('a change with no user event does not mark its table', () => {
    const at = TABLE.indexOf('c |')
    let state = stateOf(TABLE, true, at)
    state = state.update({ changes: { from: at, insert: 'x' } }).state
    expect(moveTo(state, state.doc.length).doc.toString()).toBe(TABLE.replace('| c |', '| xc |'))
  })

  test('a remote transaction neither marks a table nor pads one it leaves', () => {
    const at = TABLE.indexOf('c |')
    let state = stateOf(TABLE, true, at)
    const remote = state.update({
      changes: { from: at, insert: 'x' },
      userEvent: 'input.type',
      annotations: Transaction.remote.of(true),
    }).state
    expect(moveTo(remote, remote.doc.length).doc.toString()).toBe(TABLE.replace('| c |', '| xc |'))
    // A local edit, then a remote transaction that moves the head off: no padding yet.
    state = type(state, at, 'x')
    const moved = state.update({
      selection: EditorSelection.cursor(state.doc.length),
      annotations: Transaction.remote.of(true),
    }).state
    expect(moved.doc.toString()).toBe(TABLE.replace('| c |', '| xc |'))
    // The next local transaction pads it.
    expect(moveTo(moved, 0).doc.toString()).toBe(
      'intro\n\n| a   | b   |\n| --- | --- |\n| xc  | d   |\n\nafter',
    )
  })

  for (const maxColumnWidth of [0, -3, 1.5, Number.NaN]) {
    test(`an invalid cap (${maxColumnWidth}) turns padding off instead of throwing`, () => {
      expect(editAndLeave(TABLE, 'c |', 'x', { maxColumnWidth })).toBe(
        TABLE.replace('| c |', '| xc |'),
      )
    })
  }

  test('with several selections, a table stays unpadded while any head is on it', () => {
    const a = TWO.indexOf('c |')
    const b = TWO.indexOf('g |')
    let state = EditorState.create({
      doc: TWO,
      selection: EditorSelection.create([EditorSelection.cursor(a), EditorSelection.cursor(b)]),
      extensions: [
        markdownEditorExtensions({ provider: stubProvider(), tablePadding: true }),
        EditorState.allowMultipleSelections.of(true),
      ],
    })
    state = state.update({
      changes: [
        { from: a, insert: 'x' },
        { from: b, insert: 'y' },
      ],
      selection: EditorSelection.create([
        EditorSelection.cursor(a + 1),
        EditorSelection.cursor(b + 2),
      ]),
      userEvent: 'input.type',
    }).state
    const typed = TWO.replace('| c |', '| xc |').replace('| g |', '| yg |')
    expect(state.doc.toString()).toBe(typed)
    // The secondary head leaves the second table; the main head stays in the first.
    state = state.update({
      selection: EditorSelection.create([
        EditorSelection.cursor(a + 1),
        EditorSelection.cursor(state.doc.length),
      ]),
      userEvent: 'select',
    }).state
    const secondPadded = typed.replace(
      '| e | f |\n| --- | --- |\n| yg | h |',
      '| e   | f   |\n| --- | --- |\n| yg  | h   |',
    )
    expect(state.doc.toString()).toBe(secondPadded)
    // No head is left on the first table.
    expect(moveTo(state, state.doc.length).doc.toString()).toBe(
      secondPadded.replace(
        '| a | b |\n| --- | --- |\n| xc | d |',
        '| a   | b   |\n| --- | --- |\n| xc  | d   |',
      ),
    )
  })

  test('a deleted edited table does not pass its mark to the table that moves up', () => {
    const doc = '| a | b |\n| --- | --- |\n| c | d |\n\n| e | f |\n| --- | --- |\n| g | h |\n\nend'
    const at = doc.indexOf('c |')
    let state = type(stateOf(doc, true, at), at, 'x')
    const second = state.doc.toString().indexOf('| e')
    // The host removes the edited table, with no user event.
    state = state.update({ changes: { from: 0, to: second } }).state
    expect(moveTo(state, state.doc.length).doc.toString()).toBe(
      '| e | f |\n| --- | --- |\n| g | h |\n\nend',
    )
  })

  test("a change over some of a table's lines marks it", () => {
    const from = TABLE.indexOf('---')
    const to = TABLE.indexOf('c |')
    let state = stateOf(TABLE, true, from)
    state = state.update({
      changes: { from, to, insert: ':-- | --- |\n| ' },
      selection: EditorSelection.cursor(from),
      userEvent: 'input.paste',
    }).state
    expect(moveTo(state, state.doc.length).doc.toString()).toBe(
      'intro\n\n| a    | b   |\n| :--- | --- |\n| c    | d   |\n\nafter',
    )
  })

  test('one change spanning two tables marks both', () => {
    const from = TWO.indexOf('d |')
    const to = TWO.indexOf(' f |')
    let state = stateOf(TWO, true, from)
    state = state.update({
      changes: { from, to, insert: 'dd |\n\n| ee |' },
      selection: EditorSelection.cursor(from),
      userEvent: 'input.paste',
    }).state
    expect(moveTo(state, state.doc.length).doc.toString()).toBe(
      'intro\n\n| a   | b   |\n| --- | --- |\n| c   | dd  |\n\n' +
        '| ee  | f   |\n| --- | --- |\n| g   | h   |\n\nend',
    )
  })
})

describe('tablePadding in a container', () => {
  test('a quoted table keeps its quote marks on every line', () => {
    const doc = '> | a | b |\n> | --- | --- |\n> | c | d |\n\nz'
    expect(editAndLeave(doc, 'c |', 'x', true)).toBe(
      '> | a   | b   |\n> | --- | --- |\n> | xc  | d   |\n\nz',
    )
  })

  test('quoted rows with uneven indents take the header indent', () => {
    const doc = '>  | a | b |\n>| --- | --- |\n>   | c | d |\n\nz'
    expect(editAndLeave(doc, 'c |', 'x', true)).toBe(
      '>  | a   | b   |\n>  | --- | --- |\n>  | xc  | d   |\n\nz',
    )
  })

  test('a table in a list item keeps its indent', () => {
    const doc = '- item\n\n  | a | b |\n  | --- | --- |\n  | c | d |\n\nz'
    expect(editAndLeave(doc, 'c |', 'x', true)).toBe(
      '- item\n\n  | a   | b   |\n  | --- | --- |\n  | xc  | d   |\n\nz',
    )
  })

  test('a table that starts on a list marker line keeps the item indent', () => {
    const doc = '- | a | b |\n  | --- | --- |\n  | c | d |\n\nz'
    expect(editAndLeave(doc, 'c |', 'x', true)).toBe(
      '- | a   | b   |\n  | --- | --- |\n  | xc  | d   |\n\nz',
    )
  })

  test('a quoted table with a lazy row at column 0 is left unpadded', () => {
    const doc = '> | a | b |\n> | --- | --- |\n| c | d |\n\nz'
    expect(editAndLeave(doc, 'a |', 'x', true)).toBe(doc.replace('| a |', '| xa |'))
  })

  test('a table in a quoted list item keeps both prefixes', () => {
    const doc = '> - x\n>\n>   | a | b |\n>   |--|--|\n>   | c | d |\n\nz'
    expect(editAndLeave(doc, 'c |', 'x', true)).toBe(
      '> - x\n>\n>   | a   | b   |\n>   | --- | --- |\n>   | xc  | d   |\n\nz',
    )
  })
})

describe('tablePadding off', () => {
  for (const padding of [undefined, false] as const) {
    test(`edits keep today's minimal splices (tablePadding: ${padding})`, () => {
      const at = TABLE.indexOf('c |')
      let state = stateOf(TABLE, padding, at)
      const edited = state.update({
        changes: { from: at, insert: 'x' },
        selection: EditorSelection.cursor(at + 1),
        userEvent: 'input.type',
      })
      const touched: [number, number][] = []
      edited.changes.iterChangedRanges((fromA, toA) => touched.push([fromA, toA]))
      expect(touched).toEqual([[at, at]])
      state = edited.state
      const left = state.update({ selection: EditorSelection.cursor(0), userEvent: 'select' })
      expect(left.docChanged).toBe(false)
      expect(left.state.doc.toString()).toBe(TABLE.replace('| c |', '| xc |'))
    })
  }

  test('an already padded table edited with padding off stays as typed', () => {
    expect(editAndLeave(PADDED, 'c ', 'long', false)).toBe(PADDED.replace('| c   |', '| longc   |'))
  })
})

describe('tablePadding with the cell editor', () => {
  const views: EditorViewType[] = []
  afterEach(() => {
    for (const view of views.splice(0)) view.destroy()
  })

  /** Mount `TABLE` with padding on and open the cell editor on the cell `text`. */
  function openCell(text: string) {
    const state = makeState(TABLE, {
      selection: 0,
      overrides: { tableEditing: 'cell', tablePadding: true },
    })
    const view = new EditorView({ state, parent: document.body })
    views.push(view)
    view.dispatch({ effects: redrawEffect.of(null) })
    const target = Array.from(view.dom.querySelectorAll('.cm-table-widget td')).find(
      (cell) => cell.textContent === text,
    )!
    target.dispatchEvent(
      new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }),
    )
    const inner = activeCellEditor(view)!
    inner.dispatch({ selection: EditorSelection.cursor(inner.state.doc.length) })
    return { view, inner }
  }

  function typeInto(inner: EditorViewType, text: string): void {
    const at = inner.state.selection.main.head
    inner.dispatch({
      changes: { from: at, insert: text },
      selection: EditorSelection.cursor(at + text.length),
      userEvent: 'input.type',
    })
  }

  function press(view: EditorViewType, key: string): boolean {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    return runScopeHandlers(view, event, 'editor')
  }

  test('a space typed at the end of a cell is kept, and moving between cells pads nothing', () => {
    const { view, inner } = openCell('c')
    typeInto(inner, 'x ')
    expect(inner.state.doc.toString()).toBe('cx ')
    typeInto(inner, 'y')
    expect(view.state.doc.toString()).toBe(TABLE.replace('| c |', '| cx y |'))
    expect(press(inner, 'ArrowRight')).toBe(true)
    expect(activeCellEditor(view)!.state.doc.toString()).toBe('d')
    expect(view.state.doc.toString()).toBe(TABLE.replace('| c |', '| cx y |'))
  })

  test('leaving the table from a cell pads it', () => {
    const { view, inner } = openCell('d')
    typeInto(inner, 'long')
    expect(press(inner, 'ArrowDown')).toBe(true)
    expect(activeCellEditor(view)).toBeNull()
    expect(view.state.doc.toString()).toBe(
      'intro\n\n| a   | b     |\n| --- | ----- |\n| c   | dlong |\n\nafter',
    )
    expect(view.state.selection.main.head).toBe(view.state.doc.toString().indexOf('\n\nafter') + 1)
  })
})

describe('tablePadding with a cell-range drag', () => {
  const views: EditorViewType[] = []
  afterEach(() => {
    for (const view of views.splice(0)) view.destroy()
  })

  test('a drag over another table keeps its range after the first table is padded', async () => {
    const { resolveCellRange } = await import('../../src/plugins/table-range.ts')
    const doc = '| a | b |\n| --- | --- |\n| c | d |\n\n| e | f |\n| --- | --- |\n| g | h |\n'
    const inC = doc.indexOf('c |') + 1
    const view = new EditorView({
      state: makeState(doc, {
        selection: inC,
        overrides: { tableEditing: 'source', tablePadding: true },
      }),
      parent: document.body,
    })
    views.push(view)
    // Table A waits for padding; the head stays in it.
    view.dispatch({
      changes: { from: inC, insert: 'xxxxx' },
      selection: EditorSelection.cursor(inC + 5),
      userEvent: 'input.type',
    })
    view.dispatch({ effects: redrawEffect.of(null) })
    const cellOfB = (text: string) =>
      Array.from(view.dom.querySelectorAll('.cm-table-widget td, .cm-table-widget th')).find(
        (cell) => cell.textContent === text,
      )!
    const fire = (type: string, text: string) =>
      cellOfB(text).dispatchEvent(
        new MouseEvent(type, { button: 0, bubbles: true, cancelable: true }),
      )
    fire('mousedown', 'e')
    // The first move takes the head off A, so A is padded and B shifts down.
    fire('mousemove', 'f')
    fire('mousemove', 'h')
    fire('mouseup', 'h')
    const range = resolveCellRange(view.state)
    expect(range?.table.from).toBe(view.state.doc.toString().indexOf('| e'))
    expect(range?.rect).toEqual({ top: 0, left: 0, bottom: 1, right: 1 })
    expect(view.state.selection.main.head).toBe(view.state.doc.toString().indexOf('e |'))
  })
})
