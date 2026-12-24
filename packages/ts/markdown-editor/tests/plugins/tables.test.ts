/**
 * Tables plugin tests : tree-driven `tableModel` geometry, the
 * `table.*` / `insert.table` catalogue commands (doc shape, enabled gates,
 * and cell-local byte identity), Tab/Enter cell navigation, the
 * live-mode `TableWidget` with click-to-cell mapping and hover controls, math
 * and images in cells, the bounded render cache, and `tableSeparatorFilter`.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

// KaTeX checks the document mode when it first loads and refuses happy-dom's
// default quirks mode, so this is set before any test imports it.
Object.defineProperty(document, 'compatMode', { value: 'CSS1Compat', configurable: true })

const { afterEach, describe, expect, test } = await import('vitest')
const { undo } = await import('@codemirror/commands')
const { syntaxTree } = await import('@codemirror/language')
const { EditorView } = await import('@codemirror/view')
const {
  TABLE_HTML_CACHE_MAX,
  TableWidget,
  insertRowBelow,
  renderTableHtml,
  tableEnterRow,
  tableHtmlCache,
  tableModel,
  tableTabNext,
  tableTabPrev,
} = await import('../../src/plugins/tables.ts')
const { padRowSplice } = await import('../../src/plugins/table-splices.ts')
const { blockReplaceField } = await import('../../src/plugins/widget-support.ts')
const { redrawEffect } = await import('../../src/state.ts')
const { setOptions } = await import('../../src/options.ts')
const { commandStates, findCommand } = await import('../../src/commands/catalogue.ts')
const { collect, inlineDecorations, makeState, run, widgetAt } = await import('../helpers.ts')

type EditorState = import('@codemirror/state').EditorState
type StateCommand = import('@codemirror/state').StateCommand
type Transaction = import('@codemirror/state').Transaction
type SyntaxNode = import('@lezer/common').SyntaxNode

/** The canonical two-by-one table, blank-line fenced by prose on both sides. */
const DOC = 'before\n\n| a | b |\n| --- | --- |\n| c | d |\n\nafter'
const TABLE_FROM = DOC.indexOf('| a') // 8: first table line start
const TABLE_TO = DOC.indexOf('\n\nafter') // 41: last table line end
const IN_A = DOC.indexOf('| a') + 2 // header cell 0 content
const IN_B = DOC.indexOf('b |') // header cell 1 content
const IN_C = DOC.indexOf('| c') + 2 // body cell 0 content
const IN_D = DOC.indexOf('d |') // body cell 1 content

const TABLE_COMMAND_IDS = [
  'insert.table',
  'table.row.insert-above',
  'table.row.insert-below',
  'table.col.insert-left',
  'table.col.insert-right',
  'table.row.delete',
  'table.col.delete',
  'table.align.left',
  'table.align.center',
  'table.align.right',
] as const

/** The first parsed `Table` node; `makeState` already ensured the tree. */
function tableNodeIn(state: EditorState): SyntaxNode {
  let node: SyntaxNode | null = null
  syntaxTree(state).iterate({
    enter(ref) {
      if (ref.name === 'Table' && !node) node = ref.node
    },
  })
  if (!node) throw new Error('no Table node parsed')
  return node
}

function modelAt(doc: string, selection = 0) {
  const state = makeState(doc, { selection })
  return { state, model: tableModel(state, tableNodeIn(state)) }
}

/** Run a catalogue command headless, capturing its transaction (swap-writer style). */
function runById(state: EditorState, id: string): Transaction | null {
  const command = findCommand(state, id)
  if (!command) throw new Error(`unknown command ${id}`)
  let tr: Transaction | null = null
  command.run({ state, dispatch: (t: Transaction) => (tr = t) } as unknown as InstanceType<
    typeof EditorView
  >)
  return tr
}

/**
 * Swap-writer check scoped to one table: every changed range sits within the
 * table's own lines, and the bytes before and after those lines survive.
 */
function assertTableLocal(before: EditorState, tr: Transaction, from: number, to: number): void {
  tr.changes.iterChangedRanges((fromA, toA) => {
    expect(fromA).toBeGreaterThanOrEqual(from)
    expect(toA).toBeLessThanOrEqual(to)
  })
  const beforeDoc = before.doc.toString()
  const afterDoc = tr.state.doc.toString()
  expect(afterDoc.startsWith(beforeDoc.slice(0, from))).toBe(true)
  expect(afterDoc.endsWith(beforeDoc.slice(to))).toBe(true)
}

// ── tableModel ──────────────────────────────────────────────────────────────

describe('tableModel', () => {
  test('parses header, delimiter, and body rows with trimmed cell content', () => {
    const { state, model } = modelAt(DOC, IN_C)
    expect(model.columns).toBe(2)
    expect(model.rows).toHaveLength(2) // header + one body row; delimiter separate
    expect(model.delimiter).not.toBeNull()
    const texts = model.rows.map((row) =>
      row.cells.map((cell) => state.sliceDoc(cell.content.from, cell.content.to)),
    )
    expect(texts).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ])
    // Content spans exclude the pipe-adjacent padding.
    expect(model.rows[0]?.cells[0]?.content).toEqual({ from: IN_A, to: IN_A + 1 })
    expect(model.delimiter?.cells).toHaveLength(2)
  })

  test('alignment array reads :--- / :---: / ---: / ---', () => {
    const doc = '| w | x | y | z |\n| :--- | :---: | ---: | --- |\n| 1 | 2 | 3 | 4 |\n\nend'
    const { model } = modelAt(doc)
    expect(model.align).toEqual(['left', 'center', 'right', 'none'])
  })

  test('an escaped pipe stays inside one cell', () => {
    const doc = '| a \\| b | c |\n| --- | --- |\n| d | e |\n\nx'
    const { state, model } = modelAt(doc)
    expect(model.columns).toBe(2)
    const header = model.rows[0]!.cells.map((cell) =>
      state.sliceDoc(cell.content.from, cell.content.to),
    )
    expect(header).toEqual(['a \\| b', 'c'])
  })

  test('ragged rows keep their own cell counts; columns comes from the header', () => {
    const doc = '| a | b | c |\n| --- | --- | --- |\n| d |\n| e | f | g | h |\n\nx'
    const { model } = modelAt(doc)
    expect(model.columns).toBe(3)
    expect(model.rows.map((row) => row.cells.length)).toEqual([3, 1, 4])
  })

  test('whitespace after the closing pipe is no cell; pipes come from the tree', () => {
    const doc = '| a | b |\n| --- | --- |\n| c | d |  \n| e | f\n\nx'
    const { model } = modelAt(doc)
    const [, padded, open] = model.rows
    expect(padded!.cells).toHaveLength(2)
    expect(padded!.pipes).toEqual([24, 28, 32])
    expect(padded!.to).toBe(35) // the row node still spans the trailing spaces
    expect(open!.cells).toHaveLength(2)
    expect(open!.pipes).toEqual([36, 40])
  })
})

// ── Catalogue commands ──────────────────────────────────────────────────────

describe('table commands via the catalogue', () => {
  test('insert.table drops a two-column skeleton, cursor in the first header cell', () => {
    const state = makeState('hello\n\nworld', { selection: 0 })
    const tr = runById(state, 'insert.table')
    expect(tr).not.toBeNull()
    expect(tr!.state.doc.toString()).toBe('hello\n\n|  |  |\n| --- | --- |\n|  |  |\n\nworld')
    expect(tr!.state.selection.main.head).toBe(9) // first header cell content start
  })

  // Structural commands at IN_C (body row, column 0): expected doc + cursor.
  const structural: Array<[string, string, number | null]> = [
    [
      'table.row.insert-above',
      'before\n\n| a | b |\n| --- | --- |\n|  |  |\n| c | d |\n\nafter',
      34,
    ],
    [
      'table.row.insert-below',
      'before\n\n| a | b |\n| --- | --- |\n| c | d |\n|  |  |\n\nafter',
      44,
    ],
    [
      'table.col.insert-left',
      'before\n\n|  | a | b |\n| --- | --- | --- |\n|  | c | d |\n\nafter',
      43,
    ],
    [
      'table.col.insert-right',
      'before\n\n| a |  | b |\n| --- | --- | --- |\n| c |  | d |\n\nafter',
      47,
    ],
    ['table.row.delete', 'before\n\n| a | b |\n| --- | --- |\n\nafter', 31],
    ['table.col.delete', 'before\n\n| b |\n| --- |\n| d |\n\nafter', 24],
    // Alignment rewrites the delimiter cell only; the selection just maps through.
    ['table.align.left', 'before\n\n| a | b |\n| :--- | --- |\n| c | d |\n\nafter', null],
    ['table.align.center', 'before\n\n| a | b |\n| :---: | --- |\n| c | d |\n\nafter', null],
    ['table.align.right', 'before\n\n| a | b |\n| ---: | --- |\n| c | d |\n\nafter', null],
  ]

  test.each(structural)('%s edits the table and only the table', (id, expected, head) => {
    const state = makeState(DOC, { selection: IN_C })
    const tr = runById(state, id)
    expect(tr).not.toBeNull()
    expect(tr!.state.doc.toString()).toBe(expected)
    if (head !== null) expect(tr!.state.selection.main.head).toBe(head)
    assertTableLocal(state, tr!, TABLE_FROM, TABLE_TO)
  })

  test('alignment follows the cursor column, delimiter row included', () => {
    // Header cell 1: align.center rewrites the second delimiter cell.
    const fromHeader = runById(makeState(DOC, { selection: IN_B }), 'table.align.center')
    expect(fromHeader!.state.doc.toString()).toBe(
      'before\n\n| a | b |\n| --- | :---: |\n| c | d |\n\nafter',
    )
    // Cursor on the delimiter row itself: the column comes from the delimiter.
    const secondDash = DOC.indexOf('---', DOC.indexOf('---') + 1)
    const fromDelimiter = runById(makeState(DOC, { selection: secondDash }), 'table.align.right')
    expect(fromDelimiter!.state.doc.toString()).toBe(
      'before\n\n| a | b |\n| --- | ---: |\n| c | d |\n\nafter',
    )
  })

  test('isEnabled: inside the table, outside it, and readOnly', () => {
    const inside = commandStates(makeState(DOC, { selection: IN_C }))
    const outside = commandStates(makeState(DOC, { selection: 0 }))
    const readOnly = commandStates(
      makeState(DOC, { selection: IN_C, overrides: { readOnly: true } }),
    )
    for (const id of TABLE_COMMAND_IDS) {
      // None of the table commands defines isActive: never active.
      expect(inside[id]).toEqual({ active: false, enabled: true })
      // insert.table works anywhere writable; the structural nine need a table.
      expect(outside[id]?.enabled).toBe(id === 'insert.table')
      expect(readOnly[id]?.enabled).toBe(false)
    }
  })

  test('structural commands decline outside a table without dispatching', () => {
    const state = makeState(DOC, { selection: 0 })
    for (const id of TABLE_COMMAND_IDS.filter((cmd) => cmd !== 'insert.table')) {
      const command = findCommand(state, id)!
      const returned = command.run({
        state,
        dispatch: () => {
          throw new Error(`${id} dispatched outside a table`)
        },
      } as unknown as InstanceType<typeof EditorView>)
      expect(returned).toBe(false)
    }
  })
})

// ── Edge cases ──────────────────────────────────────────────────────────────

describe('table command edge cases', () => {
  test('deleteRow on the header row deletes the whole table', () => {
    const tr = runById(makeState(DOC, { selection: IN_A }), 'table.row.delete')
    expect(tr!.state.doc.toString()).toBe('before\n\n\nafter')
  })

  test('deleteColumn on a single-column table deletes the table', () => {
    const doc = 'x\n\n| a |\n| --- |\n| b |\n\ny'
    const tr = runById(makeState(doc, { selection: doc.indexOf('b') }), 'table.col.delete')
    expect(tr!.state.doc.toString()).toBe('x\n\n\ny')
  })

  test('column edits on a ragged table never pad rows to the header width', () => {
    const doc = '| a | b | c |\n| --- | --- | --- |\n| d |\n| e | f | g | h |\n\nx'
    const state = makeState(doc, { selection: doc.indexOf('d') })
    const tr = runById(state, 'table.col.insert-right')
    // The short row gains the one new cell at its own end; the long row keeps
    // its extra cell. Every change stays within the table's lines.
    const out = tr!.state.doc.toString()
    expect(out).toBe(
      '| a |  | b | c |\n| --- | --- | --- | --- |\n| d |  |\n| e |  | f | g | h |\n\nx',
    )
    expect(tr!.state.selection.main.head).toBe(out.indexOf('| d |  |') + 6)
    assertTableLocal(state, tr!, 0, doc.indexOf('\n\nx'))
  })

  test('appending a column lands after the closing pipe, before trailing whitespace', () => {
    const doc = '| a | b |\n| --- | --- |\n| c | d |  \n\nx'
    const tr = runById(makeState(doc, { selection: doc.indexOf('b') }), 'table.col.insert-right')
    expect(tr!.state.doc.toString()).toBe('| a | b |  |\n| --- | --- | --- |\n| c | d |  |  \n\nx')
  })

  test("a cursor in a row line's container prefix acts on that row, not the one above", () => {
    const quoted = '> | a | b |\n> | --- | --- |\n> | 1 | 2 |\n> | 3 | 4 |'
    const at = quoted.indexOf('> | 3')
    const del = runById(makeState(quoted, { selection: at }), 'table.row.delete')
    expect(del!.state.doc.toString()).toBe('> | a | b |\n> | --- | --- |\n> | 1 | 2 |')
    const col = runById(makeState(quoted, { selection: at }), 'table.col.delete')
    expect(col!.state.doc.toString()).toBe('> | b |\n> | --- |\n> | 2 |\n> | 4 |')
    const listed = '- | a | b |\n  | --- | --- |\n  | 1 | 2 |\n  | 3 | 4 |'
    const inList = runById(
      makeState(listed, { selection: listed.indexOf('  | 3') }),
      'table.row.delete',
    )
    expect(inList!.state.doc.toString()).toBe('- | a | b |\n  | --- | --- |\n  | 1 | 2 |')
  })

  test('Enter on the delimiter row moves to the cursor column of the first body row', () => {
    const doc = '| a | b | c |\n| --- | --- | --- |\n| x | y | z |'
    const after = run(tableEnterRow, makeState(doc, { selection: doc.indexOf('---') + 1 }))
    expect(after.selection.main.head).toBe(doc.indexOf('x'))
  })

  test('appending a column to a table with no closing pipes widens it', () => {
    const doc = 'a | b\n--- | ---\n1 | 2'
    const tr = runById(makeState(doc, { selection: doc.indexOf('b') }), 'table.col.insert-right')
    expect(tr).not.toBeNull()
    const next = tr!.state
    expect(tableModel(next, tableNodeIn(next)).columns).toBe(3)
    expect(next.doc.toString()).toBe('a | b |  |\n--- | --- | --- |\n1 | 2')
  })

  test('deleting a column of a two-column table without edge pipes keeps a table', () => {
    const doc = 'a | b\n--- | ---\nc | d\n'
    for (const [cursor, expected] of [
      ['a', '| b |\n| --- |\n| d |\n'],
      ['b', 'a |\n--- |\nc |\n'],
    ] as const) {
      const tr = runById(makeState(doc, { selection: doc.indexOf(cursor) }), 'table.col.delete')
      const next = tr!.state
      expect(next.doc.toString()).toBe(expected)
      expect(tableModel(next, tableNodeIn(next)).columns).toBe(1)
    }
  })

  test('deleting the first column of a table without edge pipes keeps every row and cell', () => {
    const doc = 'a | b | c\n--- | --- | ---\nd | - | e\nf | | g\nh\ni |      j | k\n'
    const tr = runById(makeState(doc, { selection: 0 }), 'table.col.delete')
    const next = tr!.state
    expect(next.doc.toString()).toBe('| b | c\n| --- | ---\n| - | e\n| | g\n|\n|      j | k\n')
    const model = tableModel(next, tableNodeIn(next))
    expect(model.rows.map((row) => row.cells.length)).toEqual([2, 2, 2, 0, 2])
  })

  test('deleting a column of a two-column table with only leading pipes keeps a table', () => {
    const doc = '| a | b\n| --- | ---\n| c | d\n'
    for (const [cursor, expected] of [
      ['a', '| b |\n| --- |\n| d |\n'],
      ['b', '| a |\n| --- |\n| c |\n'],
    ] as const) {
      const tr = runById(makeState(doc, { selection: doc.indexOf(cursor) }), 'table.col.delete')
      const next = tr!.state
      expect(next.doc.toString()).toBe(expected)
      expect(tableModel(next, tableNodeIn(next)).columns).toBe(1)
    }
  })

  test('aligning an already-aligned column succeeds without dispatching', () => {
    const doc = '| a | b |\n| :--- | --- |\n| c | d |\n\nx'
    const state = makeState(doc, { selection: doc.indexOf('c') })
    const command = findCommand(state, 'table.align.left')!
    const returned = command.run({
      state,
      dispatch: () => {
        throw new Error('no-op alignment dispatched')
      },
    } as unknown as InstanceType<typeof EditorView>)
    expect(returned).toBe(true)
  })
})

// ── Column splices: every byte outside the spliced cell survives ────────────

/**
 * The adversarial shape: double-space padding, a one-cell row, a row with no
 * trailing pipe, and a compact row. Each golden string keeps every one of
 * those quirks; only the spliced cell's bytes differ.
 */
const RAGGED = [
  'before',
  '',
  '| A | B | C |',
  '| --- | --- | --- |',
  '|  one  |  two  |',
  '| only |',
  '| open | ended | no trailing pipe',
  '|x|y|z|',
  '',
  'after',
].join('\n')
const RAGGED_FROM = RAGGED.indexOf('| A')
const RAGGED_TO = RAGGED.indexOf('\n\nafter')
const IN_HA = RAGGED.indexOf('A |')
const IN_HB = RAGGED.indexOf('B |')
const IN_HC = RAGGED.indexOf('C |')
const IN_DELIM_2 = RAGGED.indexOf('---', RAGGED.indexOf('---') + 1)

function ragged(lines: string[]): string {
  return ['before', '', ...lines, '', 'after'].join('\n')
}

describe('column splices', () => {
  const cases: Array<[string, string, number, string[], number]> = [
    [
      'insert-right of A',
      'table.col.insert-right',
      IN_HA,
      [
        '| A |  | B | C |',
        '| --- | --- | --- | --- |',
        '|  one  |  |  two  |',
        '| only |  |',
        '| open |  | ended | no trailing pipe',
        '|x||y|z|',
      ],
      RAGGED_FROM + 6,
    ],
    [
      'insert-left of A',
      'table.col.insert-left',
      IN_HA,
      [
        '|  | A | B | C |',
        '| --- | --- | --- | --- |',
        '|  |  one  |  two  |',
        '|  | only |',
        '|  | open | ended | no trailing pipe',
        '||x|y|z|',
      ],
      RAGGED_FROM + 2,
    ],
    [
      'insert-right of C (append)',
      'table.col.insert-right',
      IN_HC,
      [
        '| A | B | C |  |',
        '| --- | --- | --- | --- |',
        '|  one  |  two  |  |',
        '| only |  |',
        '| open | ended | no trailing pipe',
        '|x|y|z||',
      ],
      RAGGED_FROM + 14,
    ],
    [
      'insert-right from the delimiter row, column 1',
      'table.col.insert-right',
      IN_DELIM_2,
      [
        '| A | B |  | C |',
        '| --- | --- | --- | --- |',
        '|  one  |  two  |  |',
        '| only |  |',
        '| open | ended |  | no trailing pipe',
        '|x|y||z|',
      ],
      RAGGED_FROM + 17 + 14,
    ],
    [
      'delete B',
      'table.col.delete',
      IN_HB,
      ['| A | C |', '| --- | --- |', '|  one  |', '| only |', '| open | no trailing pipe', '|x|z|'],
      RAGGED_FROM + 6,
    ],
    [
      'delete C',
      'table.col.delete',
      IN_HC,
      // The unclosed last cell goes with the pipe before it; the space after
      // `ended` is that cell's own padding and stays.
      ['| A | B |', '| --- | --- |', '|  one  |  two  |', '| only |', '| open | ended ', '|x|y|'],
      RAGGED_FROM + 6,
    ],
    [
      'delete A',
      'table.col.delete',
      IN_HA,
      ['| B | C |', '| --- | --- |', '|  two  |', '|', '| ended | no trailing pipe', '|y|z|'],
      RAGGED_FROM + 2,
    ],
  ]

  test.each(cases)('%s splices only the column cell on each line', (_name, id, at, lines, head) => {
    const state = makeState(RAGGED, { selection: at })
    const tr = runById(state, id)
    expect(tr).not.toBeNull()
    expect(tr!.state.doc.toString()).toBe(ragged(lines))
    expect(tr!.state.selection.main.head).toBe(head)
    assertTableLocal(state, tr!, RAGGED_FROM, RAGGED_TO)
  })

  test('a row with no opening pipe gains one only when its first cell is spliced in', () => {
    const doc = '| a | b |\n| --- | --- |\nc | d\n\nx'
    const left = runById(makeState(doc, { selection: doc.indexOf('a') }), 'table.col.insert-left')
    expect(left!.state.doc.toString()).toBe('|  | a | b |\n| --- | --- | --- |\n|  |c | d\n\nx')
    const right = runById(makeState(doc, { selection: doc.indexOf('a') }), 'table.col.insert-right')
    expect(right!.state.doc.toString()).toBe('| a |  | b |\n| --- | --- | --- |\nc |  | d\n\nx')
  })
})

// ── Padding cells ───────────────────────────────────────────────────────────

describe('padRowSplice', () => {
  /**
   * Pad row `row` of the doc's first table to `width`. Returns the new doc, the
   * content starts the splice reports (`heads`), and the re-parsed new cells'
   * content starts (`cells`).
   */
  function pad(doc: string, row: number, width: number, crlf = false) {
    const state = makeState(doc, crlf ? { overrides: { lineSeparator: '\r\n' } } : {})
    const model = tableModel(state, tableNodeIn(state))
    const result = padRowSplice(state, model.rows[row]!, width)
    if (!result) return { doc, heads: [], cells: [] }
    const next = state.update({ changes: { from: result.from, insert: result.insert } }).state
    const nextRow = tableModel(next, tableNodeIn(next)).rows[row]!
    return {
      doc: next.sliceDoc(),
      heads: result.contents.map((offset) => result.from + offset),
      cells: nextRow.cells.slice(model.rows[row]!.cells.length).map((cell) => cell.content.from),
    }
  }

  test('a row with a trailing pipe gets cells in its own padding style', () => {
    const doc = '| a | b | c |\n| --- | --- | --- |\n| x |\n\nafter'
    const result = pad(doc, 1, 3)
    expect(result.doc).toBe('| a | b | c |\n| --- | --- | --- |\n| x |  |  |\n\nafter')
    expect(result.heads).toEqual(result.cells)
    expect(result.heads).toHaveLength(2)
  })

  test('a compact row gets bare cells', () => {
    const result = pad('|a|b|c|\n|-|-|-|\n|x|\n', 1, 3)
    expect(result.doc).toBe('|a|b|c|\n|-|-|-|\n|x|||\n')
    expect(result.heads).toEqual(result.cells)
  })

  test('a row without a trailing pipe is closed first', () => {
    const spaced = pad('a | b | c\n--- | --- | ---\n1 | 2\n', 1, 3)
    expect(spaced.doc).toBe('a | b | c\n--- | --- | ---\n1 | 2 |  |\n')
    expect(spaced.heads).toEqual(spaced.cells)
    const compact = pad('a|b|c\n-|-|-\n1|2\n', 1, 3)
    expect(compact.doc).toBe('a|b|c\n-|-|-\n1|2||\n')
    expect(compact.heads).toEqual(compact.cells)
  })

  test('a wide enough row is left alone', () => {
    const { state, model } = modelAt('| a | b |\n| --- | --- |\n| x | y |\n')
    expect(padRowSplice(state, model.rows[1]!, 2)).toBeNull()
  })

  test('a CRLF document keeps its line breaks', () => {
    const doc = '| a | b |\r\n| --- | --- |\r\n| x |\r\n'
    expect(pad(doc, 1, 2, true).doc).toBe('| a | b |\r\n| --- | --- |\r\n| x |  |\r\n')
  })
})

// ── Cell navigation ─────────────────────────────────────────────────────────

describe('table cell navigation', () => {
  test('Tab moves to the next cell content start', () => {
    expect(run(tableTabNext, makeState(DOC, { selection: IN_A })).selection.main.head).toBe(IN_B)
    // Header row wraps into the body row past the delimiter.
    expect(run(tableTabNext, makeState(DOC, { selection: IN_B })).selection.main.head).toBe(IN_C)
  })

  test('Tab on the last cell appends a blank row and enters it', () => {
    const after = run(tableTabNext, makeState(DOC, { selection: IN_D }))
    expect(after.doc.toString()).toBe(
      'before\n\n| a | b |\n| --- | --- |\n| c | d |\n|  |  |\n\nafter',
    )
    expect(after.selection.main.head).toBe(44) // new row, column 0
  })

  test('Shift-Tab moves to the previous cell; the first cell stays put', () => {
    expect(run(tableTabPrev, makeState(DOC, { selection: IN_B })).selection.main.head).toBe(IN_A)
    expect(run(tableTabPrev, makeState(DOC, { selection: IN_A })).selection.main.head).toBe(IN_A)
  })

  test('Enter moves to the same column of the next row', () => {
    expect(run(tableEnterRow, makeState(DOC, { selection: IN_A })).selection.main.head).toBe(IN_C)
    expect(run(tableEnterRow, makeState(DOC, { selection: IN_B })).selection.main.head).toBe(IN_D)
  })

  test('Enter on the delimiter row keeps the cursor column', () => {
    const inFirstDelimiter = DOC.indexOf('| ---') + 2
    const state = makeState(DOC, { selection: inFirstDelimiter })
    expect(run(tableEnterRow, state).selection.main.head).toBe(IN_C)
  })

  test('Enter on the last row appends a row keeping the column', () => {
    const after = run(tableEnterRow, makeState(DOC, { selection: IN_D }))
    expect(after.doc.toString()).toBe(
      'before\n\n| a | b |\n| --- | --- |\n| c | d |\n|  |  |\n\nafter',
    )
    expect(after.selection.main.head).toBe(47) // new row, column 1
  })

  test('all four bindings return false outside a table (keymap falls through)', () => {
    const commands: StateCommand[] = [tableTabNext, tableTabPrev, tableEnterRow, insertRowBelow]
    for (const command of commands) {
      const state = makeState(DOC, { selection: 0 })
      const returned = command({
        state,
        dispatch: () => {
          throw new Error('navigation dispatched outside a table')
        },
      })
      expect(returned).toBe(false)
    }
  })

  test('readOnly: moves still work, the row-appending Tab declines', () => {
    const move = makeState(DOC, { selection: IN_A, overrides: { readOnly: true } })
    expect(run(tableTabNext, move).selection.main.head).toBe(IN_B)
    const append = makeState(DOC, { selection: IN_D, overrides: { readOnly: true } })
    expect(
      tableTabNext({
        state: append,
        dispatch: () => {
          throw new Error('readOnly Tab appended a row')
        },
      }),
    ).toBe(false)
  })
})

// ── Widget rendering and click mapping ──────────────────────────────────────

const views: InstanceType<typeof EditorView>[] = []

function mount(state: EditorState): InstanceType<typeof EditorView> {
  const view = new EditorView({ state, parent: document.body })
  views.push(view)
  // The block-replace field's create ran before makeState ensured the tree.
  view.dispatch({ effects: redrawEffect.of(null) })
  return view
}

afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
  tableHtmlCache.clear()
})

/** Table widgets in the block-replace field, after a tree-aware redraw. */
function tableReplacements(state: EditorState) {
  const redrawn = state.update({ effects: redrawEffect.of(null) }).state
  return collect(redrawn.field(blockReplaceField)).filter(
    (deco) => deco.widget instanceof TableWidget,
  )
}

describe('table widget', () => {
  test('an inactive table in live mode becomes a full-line TableWidget', () => {
    const decos = tableReplacements(makeState(DOC, { selection: 0 }))
    expect(decos).toEqual([
      expect.objectContaining({ from: TABLE_FROM, to: TABLE_TO, kind: 'block-replace' }),
    ])
    expect(widgetAt(decos, 0, TableWidget, 'table widget').source).toBe(
      DOC.slice(TABLE_FROM, TABLE_TO),
    )
  })

  test("with tableEditing 'source' a selection inside shows source with cm-table-line chrome", () => {
    const state = makeState(DOC, { selection: IN_C, overrides: { tableEditing: 'source' } })
    expect(tableReplacements(state)).toHaveLength(0)
    const lines = inlineDecorations(state).filter((deco) => deco.class === 'cm-table-line')
    expect(lines.map((deco) => [deco.from, deco.kind])).toEqual([
      [8, 'line'],
      [18, 'line'],
      [32, 'line'],
    ])
  })

  test('with tableEditing unset a selection inside keeps the widget and drops the chrome', () => {
    const state = makeState(DOC, { selection: IN_C })
    expect(tableReplacements(state)).toHaveLength(1)
    expect(inlineDecorations(state).filter((deco) => deco.class === 'cm-table-line')).toEqual([])
  })

  test("with tableEditing 'cell' a selection inside keeps the widget and drops the chrome", () => {
    const state = makeState(DOC, { selection: IN_C, overrides: { tableEditing: 'cell' } })
    expect(tableReplacements(state)).toHaveLength(1)
    expect(inlineDecorations(state).filter((deco) => deco.class === 'cm-table-line')).toEqual([])
  })

  test('source mode never renders the widget', () => {
    expect(tableReplacements(makeState(DOC, { selection: 0, mode: 'source' }))).toHaveLength(0)
  })

  test('the large-file guard blanks the widget even while the mode facet says live', () => {
    const state = makeState(DOC, { selection: 0, overrides: { sourceModeThreshold: 8 } })
    expect(tableReplacements(state)).toHaveLength(0)
  })

  test('the mounted widget renders a real table; in source mode a cell click moves the cursor', () => {
    const view = mount(makeState(DOC, { selection: 0, overrides: { tableEditing: 'source' } }))
    const widget = view.dom.querySelector('.cm-table-widget')
    expect(widget).not.toBeNull()
    const cells = Array.from(widget!.querySelectorAll('th,td'))
    expect(cells.map((cell) => cell.textContent)).toEqual(['a', 'b', 'c', 'd'])
    // A click on the body cell 'd' lands the cursor at its content start.
    const target = cells.find((cell) => cell.textContent === 'd')!
    target.dispatchEvent(
      new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }),
    )
    // In source mode the cursor moves on release, so a drag can select cells instead.
    target.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true, cancelable: true }))
    expect(view.state.selection.main.head).toBe(IN_D)
  })

  test("the table is the widget's first child — no stray whitespace text node", () => {
    // Pins the trim in `TableWidget.toDOM` (src/plugins/tables.ts): untrimmed,
    // the fragment's edge newlines become a selectable text node beside the
    // table. The buttons are the two hover controls.
    const view = mount(makeState(DOC, { selection: 0 }))
    const widget = view.dom.querySelector('.cm-table-widget')!
    expect(Array.from(widget.childNodes, (node) => node.nodeName)).toEqual([
      'TABLE',
      'BUTTON',
      'BUTTON',
    ])
  })
})

describe('table hover controls', () => {
  function press(button: Element): void {
    button.dispatchEvent(
      new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }),
    )
    button.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true, cancelable: true }))
  }

  test('the add-column bar appends a column and puts the cursor in its header cell', () => {
    const view = mount(makeState(DOC, { selection: 0 }))
    press(view.dom.querySelector('.cm-table-add-column')!)
    expect(view.state.doc.toString()).toBe(
      'before\n\n| a | b |  |\n| --- | --- | --- |\n| c | d |  |\n\nafter',
    )
    expect(view.state.selection.main.head).toBe('before\n\n| a | b | '.length)
  })

  test('the add-column bar widens a table with no closing pipes', () => {
    for (const [doc, expected] of [
      ['a | b\n--- | ---\nc | d', 'a | b |  |\n--- | --- | --- |\nc | d'],
      ['| a | b\n| - | -\n| c | d', '| a | b |  |\n| - | - | --- |\n| c | d'],
    ] as const) {
      const view = mount(makeState(`${doc}\n\nx`, { selection: doc.length + 2 }))
      press(view.dom.querySelector('.cm-table-add-column')!)
      expect(view.state.doc.toString()).toBe(`${expected}\n\nx`)
      expect(view.dom.querySelectorAll('th')).toHaveLength(3)
    }
  })

  test('the add-row bar appends a row and puts the cursor in its first cell', () => {
    const view = mount(makeState(DOC, { selection: 0 }))
    press(view.dom.querySelector('.cm-table-add-row')!)
    expect(view.state.doc.toString()).toBe(
      'before\n\n| a | b |\n| --- | --- |\n| c | d |\n|  |  |\n\nafter',
    )
    expect(view.state.selection.main.head).toBe(TABLE_TO + '\n| '.length)
  })

  test('the bar mousedown is cancelled, so the editor keeps focus', () => {
    const view = mount(makeState(DOC, { selection: 0 }))
    const event = new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true })
    view.dom.querySelector('.cm-table-add-row')!.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(view.state.doc.toString()).toBe(DOC)
  })

  test('a read-only editor renders no controls', () => {
    const view = mount(makeState(DOC, { selection: 0, overrides: { readOnly: true } }))
    expect(view.dom.querySelector('.cm-table-widget')).not.toBeNull()
    expect(view.dom.querySelector('.cm-table-add')).toBeNull()
  })

  test('tableControls: false renders no bars and reserves no space for them', () => {
    const view = mount(makeState(DOC, { selection: 0, overrides: { tableControls: false } }))
    const widget = view.dom.querySelector('.cm-table-widget')!
    expect(widget).not.toBeNull()
    expect(widget.querySelector('.cm-table-add')).toBeNull()
    // The reserved padding and fit-content sizing hang off this class.
    expect(widget.classList.contains('cm-table-editable')).toBe(false)
  })

  test('setOptions toggles the bars on a running editor', () => {
    const view = mount(makeState(DOC, { selection: 0 }))
    expect(view.dom.querySelectorAll('.cm-table-add')).toHaveLength(2)
    setOptions(view, { tableControls: false })
    expect(view.dom.querySelector('.cm-table-add')).toBeNull()
    expect(view.dom.querySelector('.cm-table-editable')).toBeNull()
    setOptions(view, { tableControls: true })
    expect(view.dom.querySelectorAll('.cm-table-add')).toHaveLength(2)
    expect(view.dom.querySelector('.cm-table-editable')).not.toBeNull()
  })
})

describe('cell editor transactions', () => {
  test('an edit made in the cell editor reaches the outer view tagged tableCellEdit', async () => {
    const { activeCellEditor, tableCellEdit } =
      await import('../../src/plugins/table-cell-editor.ts')
    const { StateEffect } = await import('@codemirror/state')
    const view = mount(makeState(DOC, { selection: 0, overrides: { tableEditing: 'cell' } }))
    const target = Array.from(view.dom.querySelectorAll('.cm-table-widget td')).find(
      (cell) => cell.textContent === 'd',
    )!
    target.dispatchEvent(
      new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }),
    )
    const inner = activeCellEditor(view)
    expect(inner).not.toBeNull()
    const tagged: boolean[] = []
    view.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.updateListener.of((update) => {
          for (const tr of update.transactions) {
            if (tr.docChanged) tagged.push(tr.annotation(tableCellEdit) === true)
          }
        }),
      ),
    })
    inner!.dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' })
    expect(view.state.doc.toString()).toContain('| xd |')
    expect(tagged).toEqual([true])
  })
})

describe('padding cells of a short row', () => {
  const SHORT = 'x\n\n| a | b | c |\n| --- | --- | --- |\n| one |\n\nafter'

  function clickPadding(view: InstanceType<typeof EditorView>, col: number): void {
    const row = view.dom.querySelectorAll('.cm-table-widget tr')[1]!
    row.children[col]!.dispatchEvent(
      new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }),
    )
    row.children[col]?.dispatchEvent(
      new MouseEvent('mouseup', { button: 0, bubbles: true, cancelable: true }),
    )
  }

  test('a click appends the missing cells and puts the cursor in the clicked one', () => {
    const view = mount(makeState(SHORT, { selection: 0 }))
    clickPadding(view, 2)
    const expected = SHORT.replace('| one |', '| one |  |  |')
    expect(view.state.doc.toString()).toBe(expected)
    expect(view.state.selection.main.head).toBe(expected.indexOf('|  |\n\nafter') + 2)
    let undone = view.state
    undo({ state: view.state, dispatch: (tr) => (undone = tr.state) })
    expect(undone.doc.toString()).toBe(SHORT)
  })

  test('with cell editing the cell editor opens on the new cell', async () => {
    const { activeCellEditor } = await import('../../src/plugins/table-cell-editor.ts')
    const view = mount(makeState(SHORT, { selection: 0, overrides: { tableEditing: 'cell' } }))
    clickPadding(view, 1)
    expect(view.state.doc.toString()).toBe(SHORT.replace('| one |', '| one |  |'))
    const inner = activeCellEditor(view)
    expect(inner).not.toBeNull()
    inner!.dispatch({ changes: { from: 0, insert: 'two' }, userEvent: 'input.type' })
    expect(view.state.doc.toString()).toBe(SHORT.replace('| one |', '| one | two |'))
  })
})

describe('a table inside a callout', () => {
  /** Table lines carry the callout's `> ` prefix; the cursor sits outside. */
  const QUOTED = '> [!note] Stats\n> | a | b |\n> | --- | --- |\n> | 1 | 2 |\n\ntail'
  const QUOTED_FROM = QUOTED.indexOf('> | a')
  const QUOTED_TO = QUOTED.indexOf('\n\ntail')
  const QUOTED_IN_1 = QUOTED.indexOf('1 |')

  test('the widget source is the tree rows, without the quote marks', () => {
    const decos = tableReplacements(makeState(QUOTED, { selection: QUOTED.length - 1 }))
    expect(decos).toEqual([
      expect.objectContaining({ from: QUOTED_FROM, to: QUOTED_TO, kind: 'block-replace' }),
    ])
    expect(widgetAt(decos, 0, TableWidget, 'quoted table widget').source).toBe(
      '| a | b |\n| --- | --- |\n| 1 | 2 |',
    )
  })

  test('a cell click maps back to the quoted source cell', () => {
    const view = mount(
      makeState(QUOTED, { selection: QUOTED.length - 1, overrides: { tableEditing: 'source' } }),
    )
    const widget = view.dom.querySelector('.cm-table-widget')
    expect(widget).not.toBeNull()
    const cells = Array.from(widget!.querySelectorAll('th,td'))
    expect(cells.map((cell) => cell.textContent)).toEqual(['a', 'b', '1', '2'])
    const target = cells.find((cell) => cell.textContent === '1')!
    target.dispatchEvent(
      new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }),
    )
    // In source mode the cursor moves on release, so a drag can select cells instead.
    target.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true, cancelable: true }))
    expect(view.state.selection.main.head).toBe(QUOTED_IN_1)
  })
})

// ── Render cache ────────────────────────────────────────────────────────────

describe('renderTableHtml cache', () => {
  test('the same source hits the cache instead of re-rendering', () => {
    const source = '| h |\n| --- |\n| v |'
    tableHtmlCache.clear()
    // A seeded entry is served verbatim: the cache is consulted first.
    tableHtmlCache.set(source, '<sentinel/>')
    expect(renderTableHtml(source)).toBe('<sentinel/>')
    tableHtmlCache.clear()
    const first = renderTableHtml(source)
    expect(first).toContain('<table')
    expect(renderTableHtml(source)).toBe(first)
    expect(tableHtmlCache.size).toBe(1)
  })

  test('the cache is bounded by TABLE_HTML_CACHE_MAX, evicting oldest first', () => {
    tableHtmlCache.clear()
    const sourceFor = (i: number) => `| h${i} |\n| --- |\n| v |`
    for (let i = 0; i < TABLE_HTML_CACHE_MAX + 5; i++) renderTableHtml(sourceFor(i))
    expect(tableHtmlCache.size).toBe(TABLE_HTML_CACHE_MAX)
    expect(tableHtmlCache.get(sourceFor(0))).toBeUndefined()
    expect(tableHtmlCache.get(sourceFor(TABLE_HTML_CACHE_MAX + 4))).toBeDefined()
  })

  test('the cache weighs each entry by its key plus HTML characters', () => {
    tableHtmlCache.clear()
    const source = '| h |\n| --- |\n| v |'
    const html = renderTableHtml(source)
    expect(tableHtmlCache.weight).toBe(source.length + html.length)
    tableHtmlCache.clear()
    expect(tableHtmlCache.weight).toBe(0)
  })
})

// ── Math in cells ───────────────────────────────────────────────────────────

describe('math in table cells', () => {
  const MATH_TABLE = '| a | b |\n| --- | --- |\n| $x^2$ | $a \\| b$ |'

  test('math on parses $…$ into placeholders; off keeps raw text', () => {
    tableHtmlCache.clear()
    expect(renderTableHtml(MATH_TABLE, true)).toContain('math-inline')
    expect(renderTableHtml(MATH_TABLE)).not.toContain('math-inline')
    expect(renderTableHtml(MATH_TABLE)).toContain('$x^2$')
    // Both variants are cached separately.
    expect(tableHtmlCache.size).toBe(2)
  })

  test('the widget renders KaTeX in cells once KaTeX loads, and an escaped pipe stays in its cell', async () => {
    const view = new EditorView({ state: makeState(DOC), parent: document.body })
    const dom = new TableWidget(MATH_TABLE, false, true).toDOM(view)
    const cells = dom.querySelectorAll('tbody td')
    expect(cells).toHaveLength(2)
    expect(cells[0]!.textContent).toBe('x^2')
    for (let i = 0; i < 50 && dom.querySelector('.cm-math-pending'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(cells[0]!.querySelector('.katex')).not.toBeNull()
    expect(cells[1]!.querySelector('.katex')).not.toBeNull()
    expect(cells[1]!.querySelector('annotation')?.textContent).toBe('a | b')
    view.destroy()
  })

  test('without math the widget leaves $…$ as raw text', () => {
    const view = new EditorView({ state: makeState(DOC), parent: document.body })
    const dom = new TableWidget(MATH_TABLE, false, false).toDOM(view)
    expect(dom.querySelector('.katex')).toBeNull()
    expect(dom.querySelector('tbody td')!.textContent).toBe('$x^2$')
    view.destroy()
  })

  test('the live widget enables math only with the math plugin', () => {
    const doc = `before\n\n${MATH_TABLE}\n\nafter`
    const on = widgetAt(
      tableReplacements(makeState(doc, { selection: 0 })),
      0,
      TableWidget,
      'table',
    )
    expect(on.math).toBe(true)
    const off = widgetAt(
      tableReplacements(makeState(doc, { selection: 0, overrides: { omit: ['core.math'] } })),
      0,
      TableWidget,
      'table',
    )
    expect(off.math).toBe(false)
  })
})

// ── Images in cells ─────────────────────────────────────────────────────────

describe('images in table cells', () => {
  const DATA =
    'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E'
  const IMAGE_TABLE = [
    '| a | b | c | d |',
    '| --- | --- | --- | --- |',
    `| ![one](${DATA}) | ![[img.png]] | ![two](img.png) | ![[nope.png]] |`,
  ].join('\n')
  const doc = `before\n\n${IMAGE_TABLE}\n\nafter`

  test('tableImageUrls reads the data: sources the renderer strips', () => {
    const state = makeState(doc, { selection: 0 })
    const table = widgetAt(tableReplacements(state), 0, TableWidget, 'table')
    expect(table.images).toEqual([DATA])
  })

  test('the widget draws images through the provider and restores data: sources', () => {
    const view = new EditorView({ state: makeState(doc, { selection: 0 }), parent: document.body })
    const widget = widgetAt(tableReplacements(view.state), 0, TableWidget, 'table')
    const dom = widget.toDOM(view)
    const imgs = [...dom.querySelectorAll('tbody img')]
    expect(imgs.map((img) => img.getAttribute('src'))).toEqual([
      DATA,
      '/assets/img.png',
      '/assets/img.png',
    ])
    expect(imgs.map((img) => img.getAttribute('alt'))).toEqual(['one', 'img.png', 'two'])
    expect(dom.querySelector('markdown-embed')).toBeNull()
    expect(dom.querySelector('.cm-wikilink-missing')?.textContent).toBe('nope.png')
    view.destroy()
  })

  test('widgets with different image sources are not equal', () => {
    expect(
      new TableWidget(IMAGE_TABLE, false, false, [DATA]).eq(
        new TableWidget(IMAGE_TABLE, false, false, []),
      ),
    ).toBe(false)
    expect(
      new TableWidget(IMAGE_TABLE, false, false, [DATA]).eq(
        new TableWidget(IMAGE_TABLE, false, false, [DATA]),
      ),
    ).toBe(true)
  })
})

// ── Separator under a rendered table ────────────────────────────────────────

describe('tableSeparatorFilter', () => {
  const BLANK = TABLE_TO + 1 // the empty separator line
  const typeAt = (state: EditorState, text: string, event = 'input.type') =>
    state.update({
      changes: { from: BLANK, insert: text },
      selection: { anchor: BLANK + text.length },
      userEvent: event,
    }).state

  test.each(['input.type', 'input.paste', 'input.complete', 'input.drop'])(
    '%s on the blank line adds a break before and after in source mode',
    (event) => {
      const next = typeAt(makeState(DOC, { overrides: { tableEditing: 'source' } }), 'Hi', event)
      expect(next.doc.toString()).toBe(DOC.slice(0, BLANK) + '\nHi\n' + DOC.slice(BLANK))
      expect(next.selection.main.head).toBe(BLANK + 3)
    },
  )

  test('also applies with the default cell editing, where the table stays rendered', () => {
    const state = makeState(DOC)
    expect(typeAt(state, 'Hi').doc.toString()).toContain('| c | d |\n\nHi\n\nafter')
  })

  test('no break goes after the text when no paragraph follows', () => {
    for (const tail of ['', '\n', '\n\nafter']) {
      const doc = DOC.slice(0, BLANK) + tail
      const next = makeState(doc).update({
        changes: { from: BLANK, insert: 'Hi' },
        userEvent: 'input.type',
      }).state
      expect(next.doc.toString()).toBe(DOC.slice(0, BLANK) + '\nHi' + tail)
      expect(next.selection.main.head).toBe(BLANK + 3)
    }
  })

  test('typing a pipe there starts a row and adds nothing', () => {
    expect(typeAt(makeState(DOC), '|').doc.toString()).toBe(
      DOC.slice(0, BLANK) + '|' + DOC.slice(BLANK),
    )
  })

  test('a typed line break is left alone', () => {
    expect(typeAt(makeState(DOC), '\n').doc.toString()).toBe(
      DOC.slice(0, BLANK) + '\n' + DOC.slice(BLANK),
    )
  })

  test('source mode is unaffected', () => {
    const next = typeAt(makeState(DOC, { mode: 'source' }), 'Hi')
    expect(next.doc.toString()).toBe(DOC.slice(0, BLANK) + 'Hi' + DOC.slice(BLANK))
  })

  test('not applied while the table shows its source', () => {
    // A selection range reaching from the table to the blank line makes it active.
    const state = makeState(DOC, {
      selection: { anchor: TABLE_FROM, head: BLANK },
      overrides: { tableEditing: 'source' },
    })
    const next = state.update({
      changes: { from: BLANK, insert: 'Hi' },
      userEvent: 'input.type',
    }).state
    expect(next.doc.toString()).toBe(DOC.slice(0, BLANK) + 'Hi' + DOC.slice(BLANK))
  })

  test('other lines and other events are unaffected', () => {
    const state = makeState(DOC)
    const typed = state.update({ changes: { from: 0, insert: 'X' }, userEvent: 'input.type' })
    expect(typed.state.doc.toString()).toBe('X' + DOC)
    const programmatic = state.update({ changes: { from: BLANK, insert: 'Hi' } })
    expect(programmatic.state.doc.toString()).toBe(DOC.slice(0, BLANK) + 'Hi' + DOC.slice(BLANK))
  })

  test('a space typed first keeps the line blank, then the text gets the breaks', () => {
    const spaced = typeAt(makeState(DOC), ' ')
    expect(spaced.doc.toString()).toBe(DOC.slice(0, BLANK) + ' ' + DOC.slice(BLANK))
    const next = spaced.update({
      changes: { from: BLANK + 1, insert: 'x' },
      selection: { anchor: BLANK + 2 },
      userEvent: 'input.type',
    }).state
    expect(next.doc.toString()).toBe(DOC.slice(0, BLANK) + '\n x\n' + DOC.slice(BLANK))
    expect(next.selection.main.head).toBe(BLANK + 3)
  })

  test('text in the middle of a whitespace-only line keeps the spaces around it', () => {
    const doc = DOC.slice(0, BLANK) + '    ' + DOC.slice(BLANK)
    const next = makeState(doc).update({
      changes: { from: BLANK + 2, insert: 'x' },
      userEvent: 'input.type',
    }).state
    expect(next.doc.toString()).toBe(DOC.slice(0, BLANK) + '\n  x  \n' + DOC.slice(BLANK))
    expect(next.selection.main.head).toBe(BLANK + 4)
  })

  test('IME composition passes through', () => {
    const next = typeAt(makeState(DOC), 'か', 'input.type.compose')
    expect(next.doc.toString()).toBe(DOC.slice(0, BLANK) + 'か' + DOC.slice(BLANK))
  })

  test('a multi-line paste in a CRLF document keeps its line breaks', () => {
    const doc = '| a | b |\r\n| --- | --- |\r\n| 1 | 2 |\r\n\r\nend'
    const state = makeState(doc, { overrides: { lineSeparator: '\r\n' } })
    const at = state.doc.line(4).from
    const next = state.update({
      changes: { from: at, insert: state.toText('foo\r\nbar') },
      userEvent: 'input.paste',
    }).state
    expect(next.sliceDoc()).toBe(
      '| a | b |\r\n| --- | --- |\r\n| 1 | 2 |\r\n\r\nfoo\r\nbar\r\n\r\nend',
    )
    expect(next.doc.line(5).text).toBe('foo')
    expect(next.selection.main.head).toBe(next.doc.line(6).to)
  })

  test('undo removes the typed text and the break in one step', () => {
    const typed = typeAt(makeState(DOC), 'Hi')
    let undone = typed
    undo({ state: typed, dispatch: (tr) => (undone = tr.state) })
    expect(undone.doc.toString()).toBe(DOC)
  })
})

describe('rows added to a table inside a container', () => {
  /** Run `id` with the cursor at `cursor` and return the doc and the new cursor. */
  function runAt(doc: string, cursor: number, id: string) {
    const tr = runById(makeState(doc, { selection: cursor }), id)!
    return { doc: tr.state.doc.toString(), head: tr.state.selection.main.head }
  }

  const cases: [string, string, string][] = [
    ['blockquote', '> | a | b |\n> | --- | --- |\n> | 1 | 2 |\n\nz', '> '],
    ['nested blockquote', '> > | a | b |\n> > | --- | --- |\n> > | 1 | 2 |\n\nz', '> > '],
    ['callout', '> [!note] Stats\n> | a | b |\n> | --- | --- |\n> | 1 | 2 |\n\nz', '> '],
    ['list item', '- item\n\n  | a | b |\n  | --- | --- |\n  | 1 | 2 |\n\nz', '  '],
  ]

  for (const [name, doc, prefix] of cases) {
    test(`a row below in a ${name} carries the prefix`, () => {
      const result = runAt(doc, doc.indexOf('1 |'), 'table.row.insert-below')
      const row = `${prefix}| 1 | 2 |`
      expect(result.doc).toBe(doc.replace(row, `${row}\n${prefix}|  |  |`))
      expect(result.head).toBe(result.doc.indexOf(`${prefix}|  |  |`) + prefix.length + 2)
    })

    test(`a row above in a ${name} carries the prefix`, () => {
      const result = runAt(doc, doc.indexOf('1 |'), 'table.row.insert-above')
      const row = `${prefix}| 1 | 2 |`
      expect(result.doc).toBe(doc.replace(row, `${prefix}|  |  |\n${row}`))
    })

    test(`a column in a ${name} leaves the prefix alone`, () => {
      const result = runAt(doc, doc.indexOf('2 |'), 'table.col.insert-right')
      expect(result.doc).toBe(
        doc
          .replace('| a | b |', '| a | b |  |')
          .replace('| --- | --- |', '| --- | --- | --- |')
          .replace('| 1 | 2 |', '| 1 | 2 |  |'),
      )
    })
  }

  test('a row in a list-item table whose header shares the marker line takes the indent', () => {
    const doc = '- | a | b |\n  | --- | --- |\n  | 1 | 2 |\n\nz'
    const result = runAt(doc, doc.indexOf('| a') + 2, 'table.row.insert-below')
    expect(result.doc).toBe(doc.replace('| --- | --- |', '| --- | --- |\n  |  |  |'))
  })

  test('the hover add-row bar on a quoted table keeps the quote', () => {
    const doc = 'x\n\n> | a | b |\n> | --- | --- |\n> | 1 | 2 |\n\nz'
    const view = mount(makeState(doc, { selection: 0 }))
    const bar = view.dom.querySelector('.cm-table-add-row')!
    bar.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }))
    bar.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true, cancelable: true }))
    expect(view.state.doc.toString()).toBe(doc.replace('> | 1 | 2 |', '> | 1 | 2 |\n> |  |  |'))
  })
})
