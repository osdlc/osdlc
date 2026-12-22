import { describe, expect, test } from 'vitest'
import {
  mdDateParts,
  mdFrontmatterRows,
  mdInferKind,
  mdParseFrontmatter,
} from '../app/utils/mdFrontmatter'

describe('mdInferKind', () => {
  test('primitives', () => {
    expect(mdInferKind(true)).toBe('checkbox')
    expect(mdInferKind(3.5)).toBe('number')
    expect(mdInferKind('plain words')).toBe('text')
    expect(mdInferKind(null)).toBe('text')
    expect(mdInferKind(undefined)).toBe('text')
  })

  test('dates: day alone, T-time, space-time, with seconds', () => {
    expect(mdInferKind('2026-08-02')).toBe('date')
    expect(mdInferKind('2026-08-02T09:30')).toBe('date')
    expect(mdInferKind('2026-08-02 09:30:15')).toBe('date')
    expect(mdInferKind('2026-8-2')).toBe('text')
    expect(mdInferKind('2026-08-02 late')).toBe('text')
  })

  test('lists: all-string is list, anything mixed is json', () => {
    expect(mdInferKind(['a', 'b'])).toBe('list')
    expect(mdInferKind([])).toBe('list')
    expect(mdInferKind(['a', 1])).toBe('json')
  })

  test('nested mapping is json', () => {
    expect(mdInferKind({ a: 1 })).toBe('json')
  })
})

describe('mdDateParts', () => {
  test('splits day from time suffix so the round trip stays lossless', () => {
    expect(mdDateParts('2026-08-02T09:30')).toEqual({ day: '2026-08-02', suffix: 'T09:30' })
    expect(mdDateParts('2026-08-02')).toEqual({ day: '2026-08-02', suffix: '' })
    expect(mdDateParts(null)).toEqual({ day: '', suffix: '' })
  })
})

describe('mdParseFrontmatter', () => {
  test('parses a mapping', () => {
    expect(mdParseFrontmatter('title: Hi\ntags:\n  - a\n')).toEqual({
      title: 'Hi',
      tags: ['a'],
    })
  })

  test('empty, malformed, and non-mapping documents all degrade to {}', () => {
    expect(mdParseFrontmatter('')).toEqual({})
    expect(mdParseFrontmatter('title: [unclosed')).toEqual({})
    expect(mdParseFrontmatter('- just\n- a list\n')).toEqual({})
    expect(mdParseFrontmatter('just a scalar')).toEqual({})
  })
})

describe('mdFrontmatterRows', () => {
  test('one ordered row per key, kind and date parts attached', () => {
    const rows = mdFrontmatterRows('title: Hi\ndate: 2026-08-02T09:30\ndone: true\n')
    expect(rows.map((r) => r.key)).toEqual(['title', 'date', 'done'])
    expect(rows[1]).toEqual({
      key: 'date',
      value: '2026-08-02T09:30',
      kind: 'date',
      day: '2026-08-02',
      suffix: 'T09:30',
    })
    expect(rows[2]?.kind).toBe('checkbox')
  })
})

describe('mdFrontmatterRows key order', () => {
  test('integer-like keys keep their YAML position', () => {
    const rows = mdFrontmatterRows('title: x\n2024: y\ndate: 2026-08-02\n1: z\n')
    expect(rows.map((r) => r.key)).toEqual(['title', '2024', 'date', '1'])
    expect(rows[1]?.value).toBe('y')
    expect(rows[3]?.value).toBe('z')
  })

  test('a null key keeps its YAML position, under the name the mapping gives it', () => {
    // `toJS` names a null key `''`; the row must match that, not `'null'`.
    const rows = mdFrontmatterRows('a: 1\n~: x\nb: 2\n')
    expect(rows.map((r) => r.key)).toEqual(['a', '', 'b'])
    expect(rows[1]?.value).toBe('x')
  })
})

describe('mdInferKind date-times', () => {
  test.each(['2026-08-02T09:30:00Z', '2026-08-02T09:30:00+02:00', '2026-08-02 09:30:00.5Z'])(
    '%s reads as a date',
    async (value) => {
      const { mdInferKind } = await import('../app/utils/mdFrontmatter')
      expect(mdInferKind(value)).toBe('date')
    },
  )
})
