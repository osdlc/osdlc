import { describe, expect, test } from 'vitest'
import { readDelimited, tableGrid } from '@osdlc/gfm-table'
import {
  dsGridColumnIndex,
  dsGridFromDelimited,
  dsGridFromRecords,
  dsGridFromTable,
  dsGridRawField,
  dsGridRawHeader,
  dsGridRowIndex,
} from '../app/utils/dataGridSources'

describe('dsGridFromRecords', () => {
  test('labels, ids, inferred types and typed cells', () => {
    const { columns, rows } = dsGridFromRecords({
      header: ['Title', 'Year', 'Read', 'Added', 'Link'],
      rows: [
        { fields: ['Dune', '1965', 'yes', '2024-01-02', 'https://a.example'] },
        { fields: ['Emma', '1815', 'no', '2024-02-03', '[[Emma]]'] },
      ],
    })
    expect(columns.map((c) => [c.id, c.label, c.type])).toEqual([
      ['c0', 'Title', 'text'],
      ['c1', 'Year', 'number'],
      ['c2', 'Read', 'checkbox'],
      ['c3', 'Added', 'date'],
      ['c4', 'Link', 'link'],
    ])
    expect(rows.map((r) => r.key)).toEqual(['r0', 'r1'])
    expect(rows[0]!.cells).toEqual({
      c0: 'Dune',
      c1: 1965,
      c2: true,
      c3: '2024-01-02',
      c4: { label: 'a.example', target: 'https://a.example' },
    })
    expect(rows[1]!.cells.c4).toEqual({ label: 'Emma', target: 'Emma' })
  })

  test('no header: columns are numbered', () => {
    const { columns } = dsGridFromRecords({ header: null, rows: [{ fields: ['a', 'b'] }] })
    expect(columns.map((c) => c.label)).toEqual(['Column 1', 'Column 2'])
  })

  test('long rows add unnamed columns; short rows leave null cells', () => {
    const { columns, rows } = dsGridFromRecords({
      header: ['a', ' '],
      rows: [{ fields: ['1', '2', '3'] }, { fields: ['4'] }],
    })
    expect(columns.map((c) => c.label)).toEqual(['a', 'Column 2', 'Column 3'])
    expect(rows[1]!.cells).toEqual({ c0: 4, c1: null, c2: null })
  })

  test('mistyped cells keep their text and get a cell issue', () => {
    const { rows } = dsGridFromRecords({
      header: ['n'],
      rows: [1, 2, 3, 4, 5].map((n) => ({ fields: [String(n)] })).concat([{ fields: ['n/a'] }]),
    })
    expect(rows[5]!.cells.c0).toBe('n/a')
    expect(rows[5]!.cellIssues).toEqual({ c0: 'Not a number' })
    expect(rows[0]!.cellIssues).toBeUndefined()
  })

  test('record issues become row issues, with the line when known', () => {
    const { rows } = dsGridFromRecords({
      header: ['a'],
      rows: [
        { fields: ['x'], line: 4, issue: 'bad' },
        { fields: ['y'], issue: 'worse' },
      ],
    })
    expect(rows[0]!.issue).toBe('Line 4: bad')
    expect(rows[1]!.issue).toBe('worse')
  })

  test('types override inference by label; list separator splits', () => {
    const { columns, rows } = dsGridFromRecords(
      { header: ['Tags', 'Year'], rows: [{ fields: ['a|b', '1999'] }] },
      { types: { Tags: 'list', Year: 'text' }, listSeparator: '|' },
    )
    expect(columns.map((c) => c.type)).toEqual(['list', 'text'])
    expect(rows[0]!.cells).toEqual({ c0: ['a', 'b'], c1: '1999' })
  })

  test('a column labelled like an object member is inferred when `types` does not name it', () => {
    const { columns } = dsGridFromRecords(
      { header: ['constructor', 'toString'], rows: [{ fields: ['1', '2'] }] },
      { types: { ['toString' as string]: 'text' } },
    )
    expect(columns.map((c) => c.type)).toEqual(['number', 'text'])
  })

  test('GFM alignment maps to grid alignment', () => {
    const { columns } = dsGridFromRecords({
      header: ['a', 'b', 'c', 'd'],
      rows: [],
      align: ['none', 'left', 'center', 'right'],
    })
    expect(columns.map((c) => c.align)).toEqual([undefined, 'start', 'center', 'end'])
  })

  test('id prefix and sample size', () => {
    const { columns, rows } = dsGridFromRecords(
      {
        header: ['v'],
        rows: [{ fields: ['1'] }, { fields: ['x'] }, { fields: ['y'] }],
      },
      { idPrefix: 'p', sample: 1 },
    )
    expect(columns[0]!.id).toBe('pc0')
    expect(columns[0]!.type).toBe('number')
    expect(rows[0]!.key).toBe('pr0')
  })

  test('empty input', () => {
    expect(dsGridFromRecords({ header: null, rows: [] })).toEqual({ columns: [], rows: [] })
  })
})

describe('dsGridFromDelimited', () => {
  test('a ragged semicolon file: meta, issues and row issues', () => {
    const source = dsGridFromDelimited(readDelimited('name;age\nAda;36\nBob\nCy;41;x\n'))
    expect(source.meta).toEqual({
      delimiter: 'semicolon',
      header: 'first row',
      columns: '1 unnamed',
    })
    expect(source.columns.map((c) => c.label)).toEqual(['name', 'age', 'Column 3'])
    expect(source.issues).toEqual([
      { line: 3, message: '1 fields, header has 2' },
      { line: 4, message: '3 fields, header has 2' },
    ])
    expect(source.rows.map((r) => r.issue)).toEqual([
      undefined,
      'Line 3: 1 fields, header has 2',
      'Line 4: 3 fields, header has 2',
    ])
  })

  test('a headerless tab file', () => {
    const source = dsGridFromDelimited(readDelimited('1\t2\n3\t4\n'))
    expect(source.meta).toEqual({ delimiter: 'tab', header: 'none' })
    expect(source.rows).toHaveLength(2)
  })

  test('an empty file has no columns or rows', () => {
    const source = dsGridFromDelimited(readDelimited(''))
    expect(source.columns).toEqual([])
    expect(source.rows).toEqual([])
  })

  test('300,000 rows convert without overflowing the stack', () => {
    const lines = ['id,amount']
    for (let i = 0; i < 300_000; i++) lines.push(`${i},${i % 97}`)
    const source = dsGridFromDelimited(readDelimited(lines.join('\n')))
    expect(source.rows).toHaveLength(300_000)
    expect(source.columns.map((c) => c.type)).toEqual(['number', 'number'])
    expect(source.rows[299_999]!.cells).toEqual({ c0: 299_999, c1: 299_999 % 97 })
  })
})

describe('dsGridFromTable', () => {
  test('a markdown table with alignment, escapes, links and ragged rows', () => {
    const grid = tableGrid([
      '| Bed | Plant | Count |',
      '| :-- | :-: | --: |',
      '| A \\| north | [[Tomato]] | 4 |',
      '| B | [[Basil]] |',
    ])!
    const source = dsGridFromTable(grid)
    expect(source.columns.map((c) => [c.id, c.type, c.align])).toEqual([
      ['mc0', 'text', 'start'],
      ['mc1', 'link', 'center'],
      ['mc2', 'number', 'end'],
    ])
    expect(source.rows[0]!.cells).toEqual({
      mc0: 'A | north',
      mc1: { label: 'Tomato', target: 'Tomato' },
      mc2: 4,
    })
    expect(source.rows[1]!.cells.mc2).toBeNull()
    expect(source.rows[1]!.issue).toBe('Line 4: 2 cells, header has 3; padded')
    expect(source.issues).toEqual([{ line: 4, message: '2 cells, header has 3; padded' }])
    expect(source.meta).toEqual({ source: 'markdown table' })
  })
})

describe('mapping a grid back to its records', () => {
  test('row keys and column ids give their indexes, with the prefix', () => {
    expect(dsGridRowIndex('r0')).toBe(0)
    expect(dsGridRowIndex('r12')).toBe(12)
    expect(dsGridColumnIndex('c3')).toBe(3)
    expect(dsGridRowIndex('xr4', 'x')).toBe(4)
    expect(dsGridColumnIndex('xc4', 'x')).toBe(4)
    for (const bad of ['', 'r', 'r01', 'r-1', 'r1.5', 'c1', 'group:r1', 'xr1'])
      expect(dsGridRowIndex(bad)).toBeNull()
    expect(dsGridColumnIndex('r1')).toBeNull()
  })

  test('the raw field and header, untrimmed and unquoted, by reference', () => {
    const read = readDelimited(' name ,qty\n"Ada, L", 1.50\nshort\n')
    const source = dsGridFromDelimited(read)
    expect(source.raw?.rows).toBe(read.rows)
    expect(dsGridRawField(source, 'r0', 'c0')).toBe('Ada, L')
    expect(dsGridRawField(source, 'r0', 'c1')).toBe(' 1.50')
    expect(dsGridRawField(source, 'r1', 'c1')).toBe('')
    expect(dsGridRawField(source, 'r9', 'c0')).toBeUndefined()
    expect(dsGridRawField(source, 'r0', 'zz')).toBeUndefined()
    expect(dsGridRawHeader(source, 'c0')).toBe(' name ')
    expect(dsGridRawHeader(source, 'c5')).toBe('')
  })

  test('a headerless file has no raw header; a markdown table has no raw text', () => {
    expect(dsGridRawHeader(dsGridFromDelimited(readDelimited('1,2\n')), 'c0')).toBeUndefined()
    const table = dsGridFromTable(tableGrid(['| a |', '| --- |', '| 1 |'])!)
    expect(dsGridRawField(table, 'mr0', 'mc0')).toBeUndefined()
  })
})
