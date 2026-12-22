import { describe, expect, test } from 'vitest'

import {
  DGRID_LIST_SEPARATOR,
  dGridCheckboxText,
  dGridCoerce,
  dGridCompare,
  dGridFits,
  dGridInferType,
  dGridIsEmpty,
  dGridSortRows,
  dGridText,
  type DGridColumn,
  type DGridRow,
} from '../../app/utils/dataGrid'

describe('dGridInferType', () => {
  test('a column takes a type when most samples fit it', () => {
    expect(dGridInferType(['1', '2.5', '-3', ''])).toBe('number')
    expect(dGridInferType(['2026-01-02', '2026-02-03', '2026-03-04', '2026-04-05', 'soon'])).toBe(
      'date',
    )
    expect(dGridInferType(['yes', 'no', 'x', 'y', 'n/a'])).toBe('checkbox')
    expect(dGridInferType(['https://a.org', '[[Note]]'])).toBe('link')
  })
  test('too many strays keep a column as text', () => {
    expect(dGridInferType(['1', 'two', 'three'])).toBe('text')
    expect(dGridInferType([])).toBe('text')
  })
})

describe('dGridCoerce', () => {
  test('typed values, and the raw text when it does not fit', () => {
    expect(dGridCoerce('1,234.5', 'number')).toBe(1234.5)
    expect(dGridCoerce('n/a', 'number')).toBe('n/a')
    expect(dGridCoerce('1,5', 'number')).toBe('1,5')
    expect(dGridCoerce('0x10', 'number')).toBe('0x10')
    expect(dGridCoerce('yes', 'checkbox')).toBe(true)
    expect(dGridCoerce('maybe', 'checkbox')).toBe('maybe')
    expect(dGridCoerce('a; b;', 'list')).toEqual(['a', 'b'])
    expect(dGridCoerce('[[Projects/Alpha|Alpha]]', 'link')).toEqual({
      label: 'Alpha',
      target: 'Projects/Alpha',
    })
    expect(dGridCoerce('  ', 'text')).toBeNull()
  })
})

describe('dGridText', () => {
  test('groups digits from 10,000 only', () => {
    expect(dGridText(1969, 'number')).toBe('1969')
    expect(dGridText(50000, 'number')).toBe('50,000')
  })
})

describe('dGridSortRows', () => {
  const columns: DGridColumn[] = [{ id: 'n', label: 'N', type: 'number' }]
  const row = (key: string, n: number | null, group?: string): DGridRow => ({
    key,
    cells: { n },
    ...(group ? { group } : {}),
  })

  test('empty cells sort last in both directions', () => {
    const rows = [row('a', 2), row('b', null), row('c', 1)]
    expect(dGridSortRows(rows, columns, { column: 'n', dir: 'asc' }).map((r) => r.key)).toEqual([
      'c',
      'a',
      'b',
    ])
    expect(dGridSortRows(rows, columns, { column: 'n', dir: 'desc' }).map((r) => r.key)).toEqual([
      'a',
      'c',
      'b',
    ])
  })

  test('a number column mixing numbers and leftover text sorts the same whatever the input order', () => {
    const cell = (key: string, n: number | string): DGridRow => ({ key, cells: { n } })
    const a = cell('a', 100)
    const b = cell('b', 10000)
    const c = cell('c', '50x')
    for (const rows of [
      [a, b, c],
      [b, c, a],
      [c, a, b],
      [c, b, a],
    ])
      expect(dGridSortRows(rows, columns, { column: 'n', dir: 'asc' }).map((r) => r.key)).toEqual([
        'a',
        'b',
        'c',
      ])
  })

  test('groups stay together in first-seen order', () => {
    const rows = [row('a', 3, 'x'), row('b', 1, 'y'), row('c', 2, 'x')]
    expect(dGridSortRows(rows, columns, { column: 'n', dir: 'asc' }).map((r) => r.key)).toEqual([
      'c',
      'a',
      'b',
    ])
  })
})

describe('dGridFits', () => {
  test('numbers need digits before an exponent', () => {
    for (const ok of ['1', '-2.5', '+3', '.5', '1,234', '1,234.56', '1e5', '2.5E-3', '.5e2'])
      expect(dGridFits(ok, 'number')).toBe(true)
    for (const bad of ['E1', 'e5', '.e5', '-', '.', '1,5', '1,23', '0x10', '1e', '1.2.3'])
      expect(dGridFits(bad, 'number')).toBe(false)
  })

  test('a column of codes like E1 is not a number column', () => {
    expect(dGridInferType(['E1', 'E2', 'E12', 'E3'])).toBe('text')
  })

  test('dates are ISO, with an optional time, seconds, fraction and zone, and nothing after', () => {
    for (const ok of [
      '2026-01-02',
      '2026-01-02T10:30',
      '2026-01-02 10:30:15',
      '2026-01-02T10:30:15.123Z',
      '2026-01-02T10:30:15+02:00',
      '2026-01-02T10:30-0500',
    ])
      expect(dGridFits(ok, 'date')).toBe(true)
    for (const bad of ['2026-01-02 garbage', '2026-01-02T10', '02/01/2026', '2026-1-2'])
      expect(dGridFits(bad, 'date')).toBe(false)
  })

  test('checkbox and link spellings; empty text fits every type; text fits anything', () => {
    expect(dGridFits('Y', 'checkbox')).toBe(true)
    expect(dGridFits('✓', 'checkbox')).toBe(true)
    expect(dGridFits('maybe', 'checkbox')).toBe(false)
    expect(dGridFits('http://a.org', 'link')).toBe(true)
    expect(dGridFits('[[Note]]', 'link')).toBe(true)
    expect(dGridFits('a.org', 'link')).toBe(false)
    expect(dGridFits('  ', 'number')).toBe(true)
    expect(dGridFits('anything', 'text')).toBe(true)
    expect(dGridFits('anything', 'list')).toBe(true)
  })
})

describe('dGridCoerce, more types', () => {
  test('E1 stays text in a number column', () => {
    expect(dGridCoerce('E1', 'number')).toBe('E1')
  })
  test('a plain URL becomes a link without its scheme in the label', () => {
    expect(dGridCoerce('https://example.org/a', 'link')).toEqual({
      label: 'example.org/a',
      target: 'https://example.org/a',
    })
    expect(dGridCoerce('[[Note]]', 'link')).toEqual({ label: 'Note', target: 'Note' })
  })
  test('a non-link in a link column stays raw', () => {
    expect(dGridCoerce(' just text ', 'link')).toBe(' just text ')
  })
  test('dates pass through as written', () => {
    expect(dGridCoerce('2026-01-02', 'date')).toBe('2026-01-02')
    expect(dGridCoerce('soon', 'date')).toBe('soon')
  })
  test('a custom list separator', () => {
    expect(dGridCoerce('a, b ,c', 'list', ',')).toEqual(['a', 'b', 'c'])
    expect(dGridCoerce('Smith, John; Doe, Jane', 'list')).toEqual(['Smith, John', 'Doe, Jane'])
    expect(DGRID_LIST_SEPARATOR).toBe(';')
  })
  test('checkbox false spellings', () => {
    expect(dGridCoerce('No', 'checkbox')).toBe(false)
    expect(dGridCoerce('✓', 'checkbox')).toBe(true)
  })
})

describe('dGridCompare', () => {
  test('numbers by value, booleans false first', () => {
    expect(dGridCompare(2, 10, 'number')).toBeLessThan(0)
    expect(dGridCompare(true, false, 'checkbox')).toBeGreaterThan(0)
    expect(dGridCompare(false, false, 'checkbox')).toBe(0)
  })
  test('a number sorts before any non-number cell; strays compare as text, numerically', () => {
    expect(dGridCompare(10, 'n/a', 'number')).toBeLessThan(0)
    expect(dGridCompare('9', 10, 'number')).toBeGreaterThan(0)
    expect(dGridCompare('9x', '10x', 'number')).toBeLessThan(0)
  })
  test('in a checkbox column, booleans sort before stray text', () => {
    expect(dGridCompare(true, 'maybe', 'checkbox')).toBeLessThan(0)
    expect(dGridCompare('maybe', false, 'checkbox')).toBeGreaterThan(0)
  })
  test('lists by joined text, links by label, case-insensitively', () => {
    expect(dGridCompare(['a', 'b'], ['a', 'c'], 'list')).toBeLessThan(0)
    expect(
      dGridCompare({ label: 'beta' }, { label: 'Alpha', target: 'x' }, 'link'),
    ).toBeGreaterThan(0)
    expect(dGridCompare('abc', 'ABC', 'text')).toBe(0)
  })
})

describe('dGridText, more cases', () => {
  test('explicit grouping wins over the 10,000 rule', () => {
    expect(dGridText(1969, 'number', true)).toBe('1,969')
    expect(dGridText(50000, 'number', false)).toBe('50000')
  })
  test('a number in a non-number column prints as is', () => {
    expect(dGridText(12345, 'text')).toBe('12345')
  })
  test('null, lists, links and booleans', () => {
    expect(dGridText(null, 'text')).toBe('')
    expect(dGridText(['a', 'b'], 'list')).toBe('a, b')
    expect(dGridText({ label: 'L', target: 'T' }, 'link')).toBe('L')
    expect(dGridText(false, 'checkbox')).toBe('false')
  })
})

describe('dGridIsEmpty', () => {
  test('null, blank, NaN and [] are empty; 0, false and text are not', () => {
    for (const v of [null, '', Number.NaN, []]) expect(dGridIsEmpty(v)).toBe(true)
    for (const v of [0, false, ' ', ['a']]) expect(dGridIsEmpty(v)).toBe(false)
  })
})

describe('dGridSortRows, more cases', () => {
  const columns: DGridColumn[] = [
    { id: 'n', label: 'N', type: 'number' },
    { id: 't', label: 'T', type: 'text' },
  ]
  const row = (key: string, n: number | null, group?: string): DGridRow => ({
    key,
    cells: { n, t: key },
    ...(group !== undefined ? { group } : {}),
  })
  const keys = (rows: DGridRow[]) => rows.map((r) => r.key)

  test('no sort and no groups keeps the input order, as a copy', () => {
    const rows = [row('b', 1), row('a', 2)]
    const out = dGridSortRows(rows, columns, null)
    expect(keys(out)).toEqual(['b', 'a'])
    expect(out).not.toBe(rows)
  })

  test('an unknown column id leaves the order alone', () => {
    const rows = [row('b', 2), row('a', 1)]
    expect(keys(dGridSortRows(rows, columns, { column: 'nope', dir: 'asc' }))).toEqual(['b', 'a'])
  })

  test('ties keep their input order in both directions', () => {
    const rows = [row('a', 1), row('b', 1), row('c', 0), row('d', 1)]
    expect(keys(dGridSortRows(rows, columns, { column: 'n', dir: 'asc' }))).toEqual([
      'c',
      'a',
      'b',
      'd',
    ])
    expect(keys(dGridSortRows(rows, columns, { column: 'n', dir: 'desc' }))).toEqual([
      'a',
      'b',
      'd',
      'c',
    ])
  })

  test('desc sorts inside each group, groups keep first-seen order', () => {
    const rows = [row('a', 1, 'y'), row('b', 5, 'x'), row('c', 3, 'y'), row('d', 9, 'x')]
    expect(keys(dGridSortRows(rows, columns, { column: 'n', dir: 'desc' }))).toEqual([
      'c',
      'a',
      'd',
      'b',
    ])
  })

  test('with no sort, grouped rows gather under their group in first-seen order', () => {
    const rows = [row('a', 1, 'y'), row('b', 2, 'x'), row('c', 3, 'y')]
    expect(keys(dGridSortRows(rows, columns, null))).toEqual(['a', 'c', 'b'])
  })

  test('ungrouped rows in a grouped list form their own group', () => {
    const rows = [row('a', 1), row('b', 2, 'x'), row('c', 0)]
    expect(keys(dGridSortRows(rows, columns, { column: 'n', dir: 'asc' }))).toEqual(['c', 'a', 'b'])
  })

  test('null cells sort last inside a group too', () => {
    const rows = [row('a', null, 'x'), row('b', 2, 'x'), row('c', 1, 'x')]
    expect(keys(dGridSortRows(rows, columns, { column: 'n', dir: 'desc' }))).toEqual([
      'b',
      'c',
      'a',
    ])
  })
})

describe('dGridSortRows, a number column with a mistyped cell', () => {
  test('numbers stay in numeric order around a stray string', () => {
    const columns: DGridColumn[] = [{ id: 'n', label: 'N', type: 'number' }]
    // Comparing numbers as grouped text breaks this set: the numeric collator reads '10,000' as
    // 10, so 10000 sorts below '50x' while 9999 sorts above it, a comparator cycle.
    const values: (number | string)[] = [23954, '23x', 6212, 10000, 24229, '50x', 9999, 23323, 50]
    const rows: DGridRow[] = values.map((n, i) => ({ key: String(i), cells: { n } }))
    const sorted = dGridSortRows(rows, columns, { column: 'n', dir: 'asc' }).map((r) => r.cells.n)
    const numbers = sorted.filter((v): v is number => typeof v === 'number')
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b))
    expect(sorted).toEqual([50, 6212, 9999, 10000, 23323, 23954, 24229, '23x', '50x'])
  })
})

describe('dGridFits, numbers a float cannot hold as written', () => {
  test('zero-padded and unsafe integers are not numbers, so they stay as written', () => {
    for (const bad of ['02134', '00501', '-007', '12345678901234567891', '9007199254740993'])
      expect(dGridFits(bad, 'number')).toBe(false)
    for (const ok of ['0', '0.5', '-0.25', '9007199254740991', '1e20', '10,000'])
      expect(dGridFits(ok, 'number')).toBe(true)
    expect(dGridCoerce('02134', 'number')).toBe('02134')
    expect(dGridCoerce('12345678901234567891', 'number')).toBe('12345678901234567891')
    expect(dGridInferType(['02134', '90210', '00501'])).toBe('text')
  })
})

describe('dGridCoerce, a date with surrounding whitespace', () => {
  test('a date that fits is trimmed, so it sorts with the rest', () => {
    expect(dGridCoerce(' 2026-03-01', 'date')).toBe('2026-03-01')
    const columns: DGridColumn[] = [{ id: 'when', label: 'When', type: 'date' }]
    const rows: DGridRow[] = [' 2026-03-01', '2026-01-01', ' 2025-12-01'].map((raw, i) => ({
      key: String(i),
      cells: { when: dGridCoerce(raw, 'date') },
    }))
    const sorted = dGridSortRows(rows, columns, { column: 'when', dir: 'asc' }).map(
      (r) => r.cells.when,
    )
    expect(sorted).toEqual(['2025-12-01', '2026-01-01', '2026-03-01'])
  })
})

describe('dGridCheckboxText', () => {
  test('a word swaps within its pair and keeps its case', () => {
    expect(dGridCheckboxText('true', false)).toBe('false')
    expect(dGridCheckboxText('false', true)).toBe('true')
    expect(dGridCheckboxText('TRUE', false)).toBe('FALSE')
    expect(dGridCheckboxText('Yes', false)).toBe('No')
    expect(dGridCheckboxText('no', true)).toBe('yes')
    expect(dGridCheckboxText('Y', false)).toBe('N')
    expect(dGridCheckboxText(' n ', true)).toBe('y')
  })

  test('x and ✓ pair with an empty cell', () => {
    expect(dGridCheckboxText('x', false)).toBe('')
    expect(dGridCheckboxText('✓', false)).toBe('')
    expect(dGridCheckboxText('', true, ['x', '', 'x'])).toBe('x')
    expect(dGridCheckboxText('', true, ['X'])).toBe('X')
    expect(dGridCheckboxText('', true, ['✓'])).toBe('✓')
  })

  test('an empty or unrecognised cell takes the column majority words', () => {
    expect(dGridCheckboxText('', true, ['Yes', 'No', 'true'])).toBe('Yes')
    expect(dGridCheckboxText('', false, ['y', 'n', 'n'])).toBe('n')
    expect(dGridCheckboxText('maybe', false, ['TRUE', 'FALSE'])).toBe('FALSE')
  })

  test('with nothing to go by, true and false', () => {
    expect(dGridCheckboxText('', true)).toBe('true')
    expect(dGridCheckboxText('', false, ['', 'maybe'])).toBe('false')
  })
})
