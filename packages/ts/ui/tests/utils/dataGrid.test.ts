import { describe, expect, test } from 'vitest'

import {
  DGRID_LIST_SEPARATOR,
  dsGridCheckboxText,
  dsGridCoerce,
  dsGridCompare,
  dsGridFits,
  dsGridInferType,
  dsGridIsEmpty,
  dsGridSortRows,
  dsGridText,
  type DsGridColumn,
  type DsGridRow,
} from '../../app/utils/dataGrid'

describe('dsGridInferType', () => {
  test('a column takes a type when most samples fit it', () => {
    expect(dsGridInferType(['1', '2.5', '-3', ''])).toBe('number')
    expect(dsGridInferType(['2026-01-02', '2026-02-03', '2026-03-04', '2026-04-05', 'soon'])).toBe(
      'date',
    )
    expect(dsGridInferType(['yes', 'no', 'x', 'y', 'n/a'])).toBe('checkbox')
    expect(dsGridInferType(['https://a.org', '[[Note]]'])).toBe('link')
  })
  test('too many strays keep a column as text', () => {
    expect(dsGridInferType(['1', 'two', 'three'])).toBe('text')
    expect(dsGridInferType([])).toBe('text')
  })
})

describe('dsGridCoerce', () => {
  test('typed values, and the raw text when it does not fit', () => {
    expect(dsGridCoerce('1,234.5', 'number')).toBe(1234.5)
    expect(dsGridCoerce('n/a', 'number')).toBe('n/a')
    expect(dsGridCoerce('1,5', 'number')).toBe('1,5')
    expect(dsGridCoerce('0x10', 'number')).toBe('0x10')
    expect(dsGridCoerce('yes', 'checkbox')).toBe(true)
    expect(dsGridCoerce('maybe', 'checkbox')).toBe('maybe')
    expect(dsGridCoerce('a; b;', 'list')).toEqual(['a', 'b'])
    expect(dsGridCoerce('[[Projects/Alpha|Alpha]]', 'link')).toEqual({
      label: 'Alpha',
      target: 'Projects/Alpha',
    })
    expect(dsGridCoerce('  ', 'text')).toBeNull()
  })
})

describe('dsGridText', () => {
  test('groups digits from 10,000 only', () => {
    expect(dsGridText(1969, 'number')).toBe('1969')
    expect(dsGridText(50000, 'number')).toBe('50,000')
  })
})

describe('dsGridSortRows', () => {
  const columns: DsGridColumn[] = [{ id: 'n', label: 'N', type: 'number' }]
  const row = (key: string, n: number | null, group?: string): DsGridRow => ({
    key,
    cells: { n },
    ...(group ? { group } : {}),
  })

  test('empty cells sort last in both directions', () => {
    const rows = [row('a', 2), row('b', null), row('c', 1)]
    expect(dsGridSortRows(rows, columns, { column: 'n', dir: 'asc' }).map((r) => r.key)).toEqual([
      'c',
      'a',
      'b',
    ])
    expect(dsGridSortRows(rows, columns, { column: 'n', dir: 'desc' }).map((r) => r.key)).toEqual([
      'a',
      'c',
      'b',
    ])
  })

  test('a number column mixing numbers and leftover text sorts the same whatever the input order', () => {
    const cell = (key: string, n: number | string): DsGridRow => ({ key, cells: { n } })
    const a = cell('a', 100)
    const b = cell('b', 10000)
    const c = cell('c', '50x')
    for (const rows of [
      [a, b, c],
      [b, c, a],
      [c, a, b],
      [c, b, a],
    ])
      expect(dsGridSortRows(rows, columns, { column: 'n', dir: 'asc' }).map((r) => r.key)).toEqual([
        'a',
        'b',
        'c',
      ])
  })

  test('groups stay together in first-seen order', () => {
    const rows = [row('a', 3, 'x'), row('b', 1, 'y'), row('c', 2, 'x')]
    expect(dsGridSortRows(rows, columns, { column: 'n', dir: 'asc' }).map((r) => r.key)).toEqual([
      'c',
      'a',
      'b',
    ])
  })
})

describe('dsGridFits', () => {
  test('numbers need digits before an exponent', () => {
    for (const ok of ['1', '-2.5', '+3', '.5', '1,234', '1,234.56', '1e5', '2.5E-3', '.5e2'])
      expect(dsGridFits(ok, 'number')).toBe(true)
    for (const bad of ['E1', 'e5', '.e5', '-', '.', '1,5', '1,23', '0x10', '1e', '1.2.3'])
      expect(dsGridFits(bad, 'number')).toBe(false)
  })

  test('a column of codes like E1 is not a number column', () => {
    expect(dsGridInferType(['E1', 'E2', 'E12', 'E3'])).toBe('text')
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
      expect(dsGridFits(ok, 'date')).toBe(true)
    for (const bad of ['2026-01-02 garbage', '2026-01-02T10', '02/01/2026', '2026-1-2'])
      expect(dsGridFits(bad, 'date')).toBe(false)
  })

  test('checkbox and link spellings; empty text fits every type; text fits anything', () => {
    expect(dsGridFits('Y', 'checkbox')).toBe(true)
    expect(dsGridFits('✓', 'checkbox')).toBe(true)
    expect(dsGridFits('maybe', 'checkbox')).toBe(false)
    expect(dsGridFits('http://a.org', 'link')).toBe(true)
    expect(dsGridFits('[[Note]]', 'link')).toBe(true)
    expect(dsGridFits('a.org', 'link')).toBe(false)
    expect(dsGridFits('  ', 'number')).toBe(true)
    expect(dsGridFits('anything', 'text')).toBe(true)
    expect(dsGridFits('anything', 'list')).toBe(true)
  })
})

describe('dsGridCoerce, more types', () => {
  test('E1 stays text in a number column', () => {
    expect(dsGridCoerce('E1', 'number')).toBe('E1')
  })
  test('a plain URL becomes a link without its scheme in the label', () => {
    expect(dsGridCoerce('https://example.org/a', 'link')).toEqual({
      label: 'example.org/a',
      target: 'https://example.org/a',
    })
    expect(dsGridCoerce('[[Note]]', 'link')).toEqual({ label: 'Note', target: 'Note' })
  })
  test('a non-link in a link column stays raw', () => {
    expect(dsGridCoerce(' just text ', 'link')).toBe(' just text ')
  })
  test('dates pass through as written', () => {
    expect(dsGridCoerce('2026-01-02', 'date')).toBe('2026-01-02')
    expect(dsGridCoerce('soon', 'date')).toBe('soon')
  })
  test('a custom list separator', () => {
    expect(dsGridCoerce('a, b ,c', 'list', ',')).toEqual(['a', 'b', 'c'])
    expect(dsGridCoerce('Smith, John; Doe, Jane', 'list')).toEqual(['Smith, John', 'Doe, Jane'])
    expect(DGRID_LIST_SEPARATOR).toBe(';')
  })
  test('checkbox false spellings', () => {
    expect(dsGridCoerce('No', 'checkbox')).toBe(false)
    expect(dsGridCoerce('✓', 'checkbox')).toBe(true)
  })
})

describe('dsGridCompare', () => {
  test('numbers by value, booleans false first', () => {
    expect(dsGridCompare(2, 10, 'number')).toBeLessThan(0)
    expect(dsGridCompare(true, false, 'checkbox')).toBeGreaterThan(0)
    expect(dsGridCompare(false, false, 'checkbox')).toBe(0)
  })
  test('a number sorts before any non-number cell; strays compare as text, numerically', () => {
    expect(dsGridCompare(10, 'n/a', 'number')).toBeLessThan(0)
    expect(dsGridCompare('9', 10, 'number')).toBeGreaterThan(0)
    expect(dsGridCompare('9x', '10x', 'number')).toBeLessThan(0)
  })
  test('in a checkbox column, booleans sort before stray text', () => {
    expect(dsGridCompare(true, 'maybe', 'checkbox')).toBeLessThan(0)
    expect(dsGridCompare('maybe', false, 'checkbox')).toBeGreaterThan(0)
  })
  test('lists by joined text, links by label, case-insensitively', () => {
    expect(dsGridCompare(['a', 'b'], ['a', 'c'], 'list')).toBeLessThan(0)
    expect(
      dsGridCompare({ label: 'beta' }, { label: 'Alpha', target: 'x' }, 'link'),
    ).toBeGreaterThan(0)
    expect(dsGridCompare('abc', 'ABC', 'text')).toBe(0)
  })
})

describe('dsGridText, more cases', () => {
  test('explicit grouping wins over the 10,000 rule', () => {
    expect(dsGridText(1969, 'number', true)).toBe('1,969')
    expect(dsGridText(50000, 'number', false)).toBe('50000')
  })
  test('a number too small for six decimals is not shown as zero', () => {
    expect(dsGridText(3.2e-8, 'number')).toBe('3.2e-8')
    expect(dsGridText(-3.2e-8, 'number', true)).toBe('-3.2e-8')
    expect(dsGridText(0.0000012, 'number')).toBe('0.000001')
    expect(dsGridText(0, 'number')).toBe('0')
  })

  test('a number in a non-number column prints as is', () => {
    expect(dsGridText(12345, 'text')).toBe('12345')
  })
  test('null, lists, links and booleans', () => {
    expect(dsGridText(null, 'text')).toBe('')
    expect(dsGridText(['a', 'b'], 'list')).toBe('a, b')
    expect(dsGridText({ label: 'L', target: 'T' }, 'link')).toBe('L')
    expect(dsGridText(false, 'checkbox')).toBe('false')
  })
})

describe('dsGridIsEmpty', () => {
  test('null, blank, NaN and [] are empty; 0, false and text are not', () => {
    for (const v of [null, '', Number.NaN, []]) expect(dsGridIsEmpty(v)).toBe(true)
    for (const v of [0, false, ' ', ['a']]) expect(dsGridIsEmpty(v)).toBe(false)
  })
})

describe('dsGridSortRows, more cases', () => {
  const columns: DsGridColumn[] = [
    { id: 'n', label: 'N', type: 'number' },
    { id: 't', label: 'T', type: 'text' },
  ]
  const row = (key: string, n: number | null, group?: string): DsGridRow => ({
    key,
    cells: { n, t: key },
    ...(group !== undefined ? { group } : {}),
  })
  const keys = (rows: DsGridRow[]) => rows.map((r) => r.key)

  test('no sort and no groups keeps the input order, as a copy', () => {
    const rows = [row('b', 1), row('a', 2)]
    const out = dsGridSortRows(rows, columns, null)
    expect(keys(out)).toEqual(['b', 'a'])
    expect(out).not.toBe(rows)
  })

  test('an unknown column id leaves the order alone', () => {
    const rows = [row('b', 2), row('a', 1)]
    expect(keys(dsGridSortRows(rows, columns, { column: 'nope', dir: 'asc' }))).toEqual(['b', 'a'])
  })

  test('ties keep their input order in both directions', () => {
    const rows = [row('a', 1), row('b', 1), row('c', 0), row('d', 1)]
    expect(keys(dsGridSortRows(rows, columns, { column: 'n', dir: 'asc' }))).toEqual([
      'c',
      'a',
      'b',
      'd',
    ])
    expect(keys(dsGridSortRows(rows, columns, { column: 'n', dir: 'desc' }))).toEqual([
      'a',
      'b',
      'd',
      'c',
    ])
  })

  test('desc sorts inside each group, groups keep first-seen order', () => {
    const rows = [row('a', 1, 'y'), row('b', 5, 'x'), row('c', 3, 'y'), row('d', 9, 'x')]
    expect(keys(dsGridSortRows(rows, columns, { column: 'n', dir: 'desc' }))).toEqual([
      'c',
      'a',
      'd',
      'b',
    ])
  })

  test('with no sort, grouped rows gather under their group in first-seen order', () => {
    const rows = [row('a', 1, 'y'), row('b', 2, 'x'), row('c', 3, 'y')]
    expect(keys(dsGridSortRows(rows, columns, null))).toEqual(['a', 'c', 'b'])
  })

  test('ungrouped rows in a grouped list form their own group', () => {
    const rows = [row('a', 1), row('b', 2, 'x'), row('c', 0)]
    expect(keys(dsGridSortRows(rows, columns, { column: 'n', dir: 'asc' }))).toEqual([
      'c',
      'a',
      'b',
    ])
  })

  test('null cells sort last inside a group too', () => {
    const rows = [row('a', null, 'x'), row('b', 2, 'x'), row('c', 1, 'x')]
    expect(keys(dsGridSortRows(rows, columns, { column: 'n', dir: 'desc' }))).toEqual([
      'b',
      'c',
      'a',
    ])
  })
})

describe('dsGridSortRows, a number column with a mistyped cell', () => {
  test('numbers stay in numeric order around a stray string', () => {
    const columns: DsGridColumn[] = [{ id: 'n', label: 'N', type: 'number' }]
    // Comparing numbers as grouped text breaks this set: the numeric collator reads '10,000' as
    // 10, so 10000 sorts below '50x' while 9999 sorts above it, a comparator cycle.
    const values: (number | string)[] = [23954, '23x', 6212, 10000, 24229, '50x', 9999, 23323, 50]
    const rows: DsGridRow[] = values.map((n, i) => ({ key: String(i), cells: { n } }))
    const sorted = dsGridSortRows(rows, columns, { column: 'n', dir: 'asc' }).map((r) => r.cells.n)
    const numbers = sorted.filter((v): v is number => typeof v === 'number')
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b))
    expect(sorted).toEqual([50, 6212, 9999, 10000, 23323, 23954, 24229, '23x', '50x'])
  })
})

describe('dsGridFits, numbers a float cannot hold as written', () => {
  test('a number past the largest float stays as written', () => {
    expect(dsGridFits('1e999', 'number')).toBe(false)
    expect(dsGridCoerce('-1e999', 'number')).toBe('-1e999')
    expect(dsGridCoerce('1e300', 'number')).toBe(1e300)
  })

  test('zero-padded and unsafe integers are not numbers, so they stay as written', () => {
    for (const bad of ['02134', '00501', '-007', '12345678901234567891', '9007199254740993'])
      expect(dsGridFits(bad, 'number')).toBe(false)
    for (const ok of ['0', '0.5', '-0.25', '9007199254740991', '1e20', '10,000'])
      expect(dsGridFits(ok, 'number')).toBe(true)
    expect(dsGridCoerce('02134', 'number')).toBe('02134')
    expect(dsGridCoerce('12345678901234567891', 'number')).toBe('12345678901234567891')
    expect(dsGridInferType(['02134', '90210', '00501'])).toBe('text')
  })
})

describe('dsGridCoerce, a date with surrounding whitespace', () => {
  test('a date that fits is trimmed, so it sorts with the rest', () => {
    expect(dsGridCoerce(' 2026-03-01', 'date')).toBe('2026-03-01')
    const columns: DsGridColumn[] = [{ id: 'when', label: 'When', type: 'date' }]
    const rows: DsGridRow[] = [' 2026-03-01', '2026-01-01', ' 2025-12-01'].map((raw, i) => ({
      key: String(i),
      cells: { when: dsGridCoerce(raw, 'date') },
    }))
    const sorted = dsGridSortRows(rows, columns, { column: 'when', dir: 'asc' }).map(
      (r) => r.cells.when,
    )
    expect(sorted).toEqual(['2025-12-01', '2026-01-01', '2026-03-01'])
  })
})

describe('dsGridCheckboxText', () => {
  test('a word swaps within its pair and keeps its case', () => {
    expect(dsGridCheckboxText('true', false)).toBe('false')
    expect(dsGridCheckboxText('false', true)).toBe('true')
    expect(dsGridCheckboxText('TRUE', false)).toBe('FALSE')
    expect(dsGridCheckboxText('Yes', false)).toBe('No')
    expect(dsGridCheckboxText('no', true)).toBe('yes')
    expect(dsGridCheckboxText('Y', false)).toBe('N')
    expect(dsGridCheckboxText(' n ', true)).toBe('y')
  })

  test('x and ✓ pair with an empty cell', () => {
    expect(dsGridCheckboxText('x', false)).toBe('')
    expect(dsGridCheckboxText('✓', false)).toBe('')
    expect(dsGridCheckboxText('', true, ['x', '', 'x'])).toBe('x')
    expect(dsGridCheckboxText('', true, ['X'])).toBe('X')
    expect(dsGridCheckboxText('', true, ['✓'])).toBe('✓')
  })

  test('an empty or unrecognised cell takes the column majority words', () => {
    expect(dsGridCheckboxText('', true, ['Yes', 'No', 'true'])).toBe('Yes')
    expect(dsGridCheckboxText('', false, ['y', 'n', 'n'])).toBe('n')
    expect(dsGridCheckboxText('maybe', false, ['TRUE', 'FALSE'])).toBe('FALSE')
  })

  test('with nothing to go by, true and false', () => {
    expect(dsGridCheckboxText('', true)).toBe('true')
    expect(dsGridCheckboxText('', false, ['', 'maybe'])).toBe('false')
  })
})
