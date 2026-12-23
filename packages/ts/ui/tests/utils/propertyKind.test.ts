import { describe, expect, test } from 'vitest'

import { propertyDraftOf, propertyValueOf } from '../../app/utils/propertyDraft'
import {
  inferPropertyKind,
  inferPropertyKindFromText,
  propertyFenceLine,
} from '../../app/utils/propertyKind'

describe('inferPropertyKind', () => {
  test.each([
    [true, 'checkbox'],
    [3, 'number'],
    ['meeting', 'text'],
    ['2026-09-22', 'date'],
    ['2026-09-22T09:30', 'datetime'],
    ['2026-09-22 09:30:00Z', 'datetime'],
    [['a', 'b'], 'list'],
    [['a', 2, true], 'list'],
    [[{ a: 1 }], 'yaml'],
    [{ a: 1 }, 'yaml'],
    ['line one\nline two', 'yaml'],
    [null, 'text'],
    [undefined, 'text'],
  ])('%p reads as %s', (value, kind) => {
    expect(inferPropertyKind(value)).toBe(kind as ReturnType<typeof inferPropertyKind>)
  })

  test('a Date at midnight UTC is a date, otherwise a date and time', () => {
    expect(inferPropertyKind(new Date('2026-09-22T00:00:00Z'))).toBe('date')
    expect(inferPropertyKind(new Date('2026-09-22T09:30:00Z'))).toBe('datetime')
  })
})

describe('inferPropertyKindFromText', () => {
  test.each([
    ['3', 'number'],
    ['true', 'checkbox'],
    ['2026-10-01', 'date'],
    ['a, b', 'list'],
    ['hello', 'text'],
    ['', 'text'],
    ['Infinity', 'text'],
    ['0x10', 'text'],
    ['-4.5', 'number'],
    ['1e3', 'number'],
  ])('%p reads as %s', (text, kind) => {
    expect(inferPropertyKindFromText(text)).toBe(kind as ReturnType<typeof inferPropertyKind>)
  })
})

describe('propertyFenceLine', () => {
  test('finds a --- or ... line and ignores one inside a value', () => {
    expect(propertyFenceLine('a: 1\n---\nb: 2')).toBe(2)
    expect(propertyFenceLine('a: 1\n...')).toBe(2)
    expect(propertyFenceLine('a: "---"\nb: ----')).toBeNull()
  })
})

describe('drafts', () => {
  test('a number stays text until the save parses it', () => {
    expect(propertyDraftOf('number', 3)).toBe('3')
    expect(propertyValueOf('number', '4.5')).toEqual({ ok: true, value: 4.5 })
    expect(propertyValueOf('number', 'three').ok).toBe(false)
    expect(propertyValueOf('number', 'Infinity').ok).toBe(false)
    expect(propertyValueOf('number', '0x10').ok).toBe(false)
  })

  test('number text that overflows to Infinity is not a number', () => {
    expect(propertyValueOf('number', '1e999').ok).toBe(false)
    expect(propertyValueOf('number', '-1e999').ok).toBe(false)
    expect(propertyValueOf('number', '1e308')).toEqual({ ok: true, value: 1e308 })
  })

  test('a yaml value travels as its source', () => {
    expect(propertyDraftOf('yaml', { a: 1 }, 'a: 1 # kept')).toBe('a: 1 # kept')
    expect(propertyValueOf('yaml', 'a: 2')).toEqual({ ok: true, value: 'a: 2' })
  })

  test('no draft flattens a mapping', () => {
    expect(propertyDraftOf('text', { a: 1 })).toBe('{"a":1}')
    expect(propertyDraftOf('list', [{ a: 1 }, 'b'])).toEqual(['{"a":1}', 'b'])
    expect(propertyDraftOf('yaml', { a: 1 })).toBe('{\n  "a": 1\n}')
  })

  test('a date draft is a day or empty', () => {
    expect(propertyDraftOf('date', '2026-09-07T10:00')).toBe('2026-09-07')
    expect(propertyDraftOf('date', 'sometime in May')).toBe('')
    expect(propertyDraftOf('date', new Date('2026-09-07T00:00:00Z'))).toBe('2026-09-07')
  })

  test("a list's pill saves as the original item it reads as, each used once", () => {
    const value = (draft: unknown, original?: unknown) =>
      (propertyValueOf('list', draft, original) as { value: unknown }).value
    expect(value(['2024', 'true', 'x'], [true, 2024])).toEqual([2024, true, 'x'])
    expect(value(['1', '1', '1'], [1, '1'])).toEqual([1, '1', '1'])
    expect(value(['3', '4'], 3)).toEqual([3, '4'])
    expect(value(['3'])).toEqual(['3'])
  })
})
