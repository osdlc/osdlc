/**
 * Whole-cell writes: the planner turns values for a block of
 * cells into exact changes, growing the table when the block overflows.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { describe, expect, test } = await import('vitest')
const { syntaxTree } = await import('@codemirror/language')
const { cellRangeField } = await import('../../src/plugins/table-range.ts')
const { cellWritesSpec, planCellWrites } = await import('../../src/plugins/table-writes.ts')
const { tableModel } = await import('../../src/plugins/table-model.ts')
const { makeState } = await import('../helpers.ts')

type EditorState = import('@codemirror/state').EditorState
type SyntaxNode = import('@lezer/common').SyntaxNode
type CellRect = import('../../src/plugins/table-range.ts').CellRect

function firstTable(state: EditorState): SyntaxNode {
  let node: SyntaxNode | null = null
  syntaxTree(state).iterate({
    enter(ref) {
      if (ref.name === 'Table' && !node) node = ref.node
    },
  })
  if (!node) throw new Error('no table')
  return node
}

/** Run the planner and return the new doc, its range and the changed ranges. */
function write(
  doc: string,
  rect: CellRect,
  grid: string[][],
  options: Parameters<typeof makeState>[1] = {},
) {
  const state = makeState(doc, options)
  const plan = planCellWrites(
    state,
    firstTable(state),
    rect,
    (row, col) => grid[row - rect.top]![col - rect.left]!,
  )
  if (!plan) throw new Error('no plan')
  const next = state.update(cellWritesSpec(plan, 'input.paste')).state
  const touched: [number, number][] = []
  plan.changes.iterChangedRanges((fromA, toA) => touched.push([fromA, toA]))
  return { doc: next.sliceDoc(), state: next, plan, touched }
}

const TABLE = 'intro\n\n| a | b |\n| --- | --- |\n| c | d |\n\nafter'

describe('planCellWrites', () => {
  test('a fill inside the table replaces only the cell contents', () => {
    const result = write(TABLE, { top: 1, left: 0, bottom: 1, right: 1 }, [['x|y', 'z']])
    expect(result.doc).toBe(TABLE.replace('| c | d |', '| x\\|y | z |'))
    expect(result.touched).toEqual([
      [TABLE.indexOf('c |'), TABLE.indexOf('c |') + 1],
      [TABLE.indexOf('d |'), TABLE.indexOf('d |') + 1],
    ])
    expect(result.state.selection.main.head).toBe(result.doc.indexOf('x\\|y'))
    expect(result.state.field(cellRangeField)).toEqual({
      table: TABLE.indexOf('| a'),
      anchor: { row: 1, col: 0 },
      head: { row: 1, col: 1 },
    })
  })

  test('overflow grows columns on every closed row and appends rows', () => {
    const result = write(TABLE, { top: 1, left: 1, bottom: 2, right: 2 }, [
      ['1', '2'],
      ['3', '4'],
    ])
    expect(result.doc).toBe(
      'intro\n\n| a | b |  |\n| --- | --- | --- |\n| c | 1 | 2 |\n|  | 3 | 4 |\n\nafter',
    )
    // Nothing outside the table's lines moved.
    for (const [from, to] of result.touched) {
      expect(from).toBeGreaterThanOrEqual(TABLE.indexOf('| a'))
      expect(to).toBeLessThanOrEqual(TABLE.indexOf('\n\nafter'))
    }
  })

  test('rows without edge pipes get cells in their own padding style', () => {
    const doc = 'a | b\n--- | ---\nc\n\nz'
    expect(write(doc, { top: 1, left: 1, bottom: 1, right: 1 }, [['x']]).doc).toBe(
      'a | b\n--- | ---\nc|x|\n\nz',
    )
    expect(write(doc, { top: 1, left: 0, bottom: 1, right: 2 }, [['1', '2', '3']]).doc).toBe(
      'a | b |  |\n--- | --- | --- |\n1|2|3|\n\nz',
    )
  })

  test('a compact table gets compact cells; appended rows are padded, as the row commands make them', () => {
    expect(
      write('|a|b|\n|-|-|\n|c|\n', { top: 1, left: 1, bottom: 2, right: 1 }, [['d'], ['e']]).doc,
    ).toBe('|a|b|\n|-|-|\n|c|d|\n|  | e |\n')
  })

  test('CRLF line breaks survive appended rows', () => {
    const doc = '| a |\r\n| --- |\r\n| b |\r\n'
    const result = write(doc, { top: 2, left: 0, bottom: 3, right: 0 }, [['c'], ['d']], {
      overrides: { lineSeparator: '\r\n' },
    })
    expect(result.doc).toBe('| a |\r\n| --- |\r\n| b |\r\n| c |\r\n| d |\r\n')
  })

  test('a value ending in a backslash gets a pad space before a tight closing pipe', () => {
    const tight = write('|a|b|\n|-|-|\n|c|d|\n', { top: 1, left: 0, bottom: 1, right: 0 }, [
      ['x\\'],
    ])
    expect(tight.doc).toBe('|a|b|\n|-|-|\n|x\\ |d|\n')
    // Typing over a range continues at the cell text's end, before the pad.
    expect(tight.plan.anchorTo).toBe(tight.doc.indexOf('\\ |') + 1)
  })

  test('an empty cell and a padded cell take a backslash value without merging', () => {
    expect(
      write('| a | b |\n| --- | --- |\n||x|\n', { top: 1, left: 0, bottom: 1, right: 0 }, [['y\\']])
        .doc,
    ).toBe('| a | b |\n| --- | --- |\n|y\\ |x|\n')
    expect(write(TABLE, { top: 1, left: 0, bottom: 1, right: 0 }, [['y\\']]).doc).toBe(
      TABLE.replace('| c |', '| y\\ |'),
    )
  })

  test('an even run of backslashes needs no pad', () => {
    expect(
      write('|a|b|\n|-|-|\n|c|d|\n', { top: 1, left: 0, bottom: 1, right: 0 }, [['x\\\\']]).doc,
    ).toBe('|a|b|\n|-|-|\n|x\\\\|d|\n')
  })
})

describe('emptying the first cell of a row with no opening pipe', () => {
  const PIPELESS = 'before\n\na | b\n--- | ---\nc | d\n\nafter'

  test('the header keeps its cell, so the table survives', () => {
    const result = write(PIPELESS, { top: 0, left: 0, bottom: 0, right: 0 }, [['']])
    expect(result.doc).toBe('before\n\n| | b\n--- | ---\nc | d\n\nafter')
    const model = tableModel(result.state, firstTable(result.state))
    expect(model.rows.map((row) => row.cells.length)).toEqual([2, 2])
  })

  test('a body row keeps its cell, so the next cell stays in its column', () => {
    const result = write(PIPELESS, { top: 1, left: 0, bottom: 1, right: 1 }, [['', 'z']])
    expect(result.doc).toBe('before\n\na | b\n--- | ---\n| | z\n\nafter')
    const model = tableModel(result.state, firstTable(result.state))
    expect(model.rows[1]!.cells.length).toBe(2)
  })
})

describe('planCellWrites in a container', () => {
  test('rows appended by a paste into a quoted table carry the quote', () => {
    const doc = '> | a | b |\n> | --- | --- |\n> | c | d |\n\nz'
    const result = write(doc, { top: 1, left: 0, bottom: 3, right: 1 }, [
      ['1', '2'],
      ['3', '4'],
      ['5', '6'],
    ])
    expect(result.doc).toBe(
      '> | a | b |\n> | --- | --- |\n> | 1 | 2 |\n> | 3 | 4 |\n> | 5 | 6 |\n\nz',
    )
  })

  test('rows appended in a list item carry its indent', () => {
    const doc = '- item\n\n  | a |\n  | --- |\n  | c |\n\nz'
    expect(write(doc, { top: 1, left: 0, bottom: 2, right: 0 }, [['1'], ['2']]).doc).toBe(
      '- item\n\n  | a |\n  | --- |\n  | 1 |\n  | 2 |\n\nz',
    )
  })
})
