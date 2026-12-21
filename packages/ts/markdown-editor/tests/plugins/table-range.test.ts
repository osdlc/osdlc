/**
 * The cell-range state: mapping through changes, clearing when the
 * selection moves, resolving against the tree, and keeping the table
 * rendered while a range is set.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { describe, expect, test } = await import('vitest')
const { ChangeSet, EditorSelection } = await import('@codemirror/state')
const { cellRangeField, cellRangeSpec, mapCellRange, resolveCellRange, setCellRange, tableAt } =
  await import('../../src/plugins/table-range.ts')
const { blockReplaceField } = await import('../../src/plugins/widget-support.ts')
const { redrawEffect } = await import('../../src/state.ts')
const { collect, makeState } = await import('../helpers.ts')

const DOC = 'before\n\n| a | b |\n| --- | --- |\n| c | d |\n\nafter'
const TABLE = DOC.indexOf('| a')
const RANGE = { table: TABLE, anchor: { row: 0, col: 0 }, head: { row: 1, col: 1 } }

describe('mapCellRange', () => {
  test('text inserted before the table moves it', () => {
    const changes = ChangeSet.of({ from: 0, insert: 'xx' }, DOC.length)
    expect(mapCellRange(RANGE, changes)).toEqual({ ...RANGE, table: TABLE + 2 })
  })

  test('edits inside the table leave its start alone', () => {
    const changes = ChangeSet.of(
      { from: DOC.indexOf('c |'), to: DOC.indexOf('c |') + 1 },
      DOC.length,
    )
    expect(mapCellRange(RANGE, changes)).toEqual(RANGE)
  })

  test('deleting across the table start drops the range', () => {
    const changes = ChangeSet.of({ from: 0, to: TABLE + 3 }, DOC.length)
    expect(mapCellRange(RANGE, changes)).toBeNull()
  })
})

describe('cellRangeField', () => {
  const withRange = () => {
    const state = makeState(DOC, { selection: 0 })
    return state.update(cellRangeSpec(state, tableAt(state, TABLE)!, RANGE.anchor, RANGE.head))
      .state
  }

  test('the spec sets the range and puts the cursor on the anchor cell', () => {
    const state = withRange()
    expect(state.field(cellRangeField)).toEqual(RANGE)
    expect(state.selection.main.head).toBe(DOC.indexOf('a |'))
  })

  test('moving the selection clears it; re-setting the same selection does not', () => {
    const state = withRange()
    expect(
      state.update({ selection: EditorSelection.cursor(0) }).state.field(cellRangeField),
    ).toBeNull()
    expect(state.update({ selection: state.selection }).state.field(cellRangeField)).toEqual(RANGE)
  })

  test('a doc change maps it; an explicit null clears it', () => {
    const state = withRange()
    const moved = state.update({ changes: { from: 0, insert: 'xx' } }).state
    expect(moved.field(cellRangeField)?.table).toBe(TABLE + 2)
    expect(state.update({ effects: setCellRange.of(null) }).state.field(cellRangeField)).toBeNull()
  })
})

describe('resolveCellRange', () => {
  test('clamps points into the table', () => {
    const state = makeState(DOC).update({
      effects: setCellRange.of({
        table: TABLE,
        anchor: { row: 0, col: 0 },
        head: { row: 9, col: 9 },
      }),
    }).state
    expect(resolveCellRange(state)?.rect).toEqual({ top: 0, left: 0, bottom: 1, right: 1 })
  })

  test('null when no table starts there', () => {
    const state = makeState(DOC).update({ effects: setCellRange.of({ ...RANGE, table: 0 }) }).state
    expect(resolveCellRange(state)).toBeNull()
  })
})

describe('rendering while a range is set', () => {
  test("the table stays a widget with tableEditing 'source', though the cursor is inside", () => {
    const state = makeState(DOC, { selection: 0, overrides: { tableEditing: 'source' } })
    const ranged = state.update(
      cellRangeSpec(state, tableAt(state, TABLE)!, RANGE.anchor, RANGE.head),
    ).state
    const widgets = (s: typeof state) =>
      collect(s.update({ effects: redrawEffect.of(null) }).state.field(blockReplaceField))
    expect(widgets(ranged)).toHaveLength(1)
    const cleared = ranged.update({
      effects: setCellRange.of(null),
      selection: ranged.selection,
    }).state
    expect(widgets(cleared)).toHaveLength(0)
  })
})

describe('a range set in a transaction that pads another table', () => {
  test('its table start maps through the padding changes', () => {
    const doc = '| a | b |\n| --- | --- |\n| c | d |\n\n| e | f |\n| --- | --- |\n| g | h |\n'
    const inC = doc.indexOf('c |')
    let state = makeState(doc, {
      selection: inC + 1,
      overrides: { tablePadding: true, tableEditing: 'source' },
    })
    // Typing in table A leaves it waiting for padding.
    state = state.update({
      changes: { from: inC + 1, insert: 'xxxxx' },
      selection: { anchor: inC + 6 },
      userEvent: 'input.type',
    }).state
    const tableB = tableAt(state, state.doc.toString().indexOf('| e'))!
    // Selecting cells of table B moves the head off A, so A is padded in the same transaction.
    const next = state.update(
      cellRangeSpec(state, tableB, { row: 0, col: 0 }, { row: 1, col: 1 }),
    ).state
    expect(next.doc.toString()).not.toBe(state.doc.toString())
    const range = next.field(cellRangeField)
    expect(range?.table).toBe(next.doc.toString().indexOf('| e'))
    expect(resolveCellRange(next)?.table.from).toBe(range?.table)
  })
})
