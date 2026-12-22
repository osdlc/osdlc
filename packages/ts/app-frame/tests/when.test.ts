/** The `when` expression language: grammar, precedence of operators, and rejection at parse time. */
import { describe, expect, test } from 'vitest'

import { parseWhen, WhenSyntaxError, type ContextValue } from '../app/utils/when'

const run = (src: string, keys: Record<string, ContextValue> = {}) =>
  parseWhen(src).evaluate((k) => keys[k])

describe('operators', () => {
  test('a bare key is its truthiness; an unset key is false', () => {
    expect(run('a', { a: true })).toBe(true)
    expect(run('a', { a: false })).toBe(false)
    expect(run('a')).toBe(false)
    expect(run('a', { a: 'x' })).toBe(true)
  })

  test('!', () => {
    expect(run('!a', { a: true })).toBe(false)
    expect(run('!a')).toBe(true)
    expect(run('!!a', { a: true })).toBe(true)
  })

  test('&&', () => {
    expect(run('a && b', { a: true, b: true })).toBe(true)
    expect(run('a && b', { a: true })).toBe(false)
  })

  test('||', () => {
    expect(run('a || b', { b: true })).toBe(true)
    expect(run('a || b')).toBe(false)
  })

  test('== and != on strings; an unset key equals no string', () => {
    expect(run("m == 'x'", { m: 'x' })).toBe(true)
    expect(run("m == 'x'", { m: 'y' })).toBe(false)
    expect(run("m == 'x'")).toBe(false)
    expect(run("m != 'x'", { m: 'y' })).toBe(true)
    expect(run("m != 'x'")).toBe(true)
    expect(run('m == "x"', { m: 'x' })).toBe(true)
    expect(run("'x' == m", { m: 'x' })).toBe(true)
  })

  test('== and != against true/false compare truthiness, so an unset key is == false', () => {
    expect(run('a == false')).toBe(true)
    expect(run('a == true')).toBe(false)
    expect(run('a != false', { a: true })).toBe(true)
    expect(run('a == true', { a: true })).toBe(true)
  })

  test('the clause holds only when both halves do', () => {
    const src = "inputFocus == false && activeModule == 'x'"
    expect(run(src, { inputFocus: false, activeModule: 'x' })).toBe(true)
    expect(run(src, { inputFocus: true, activeModule: 'x' })).toBe(false)
    expect(run(src, { inputFocus: false, activeModule: 'y' })).toBe(false)
  })

  test('dotted keys are one key', () => {
    expect(run('panelFocus.terminal', { 'panelFocus.terminal': true })).toBe(true)
  })
})

describe('precedence', () => {
  test('&& binds tighter than ||', () => {
    expect(run('a || b && c', { a: true })).toBe(true)
    expect(run('a || b && c', { b: true })).toBe(false)
    expect(run('(a || b) && c', { a: true })).toBe(false)
  })

  test('! binds tighter than &&, == binds tighter than &&', () => {
    expect(run('!a && b', { b: true })).toBe(true)
    expect(run('!(a && b)', { a: true })).toBe(true)
    expect(run("a || m == 'x'", { m: 'x' })).toBe(true)
    expect(run("a && m == 'x'", { a: true, m: 'y' })).toBe(false)
  })
})

describe('keys', () => {
  test('keys lists every key the clause reads, and not the literals', () => {
    expect([...parseWhen("a && (b || m == 'c') && !d").keys].sort()).toEqual(['a', 'b', 'd', 'm'])
  })
})

describe('rejection at parse time', () => {
  test.each([
    ['empty', ''],
    ['dangling operator', 'a &&'],
    ['single & ', 'a & b'],
    ['unknown operator', 'a < b'],
    ['number literal', 'a == 1'],
    ['key to key', 'a == b'],
    ['literal to literal', "'x' == 'y'"],
    ['chained comparison', "a == 'x' == 'y'"],
    ['comparison of an expression', "!a == 'x'"],
    ['unterminated string', "a == 'x"],
    ['unbalanced parenthesis', '(a && b'],
    ['stray close', 'a )'],
    ['two operands', 'a b'],
  ])('%s', (_name, src) => {
    expect(() => parseWhen(src)).toThrow(WhenSyntaxError)
  })

  test('the error names the clause', () => {
    expect(() => parseWhen('a <')).toThrow('invalid when clause "a <"')
  })
})

describe('documented interpretations', () => {
  test('a number equals its string form', () => {
    expect(parseWhen("n == '1'").evaluate((k) => (k === 'n' ? 1 : undefined))).toBe(true)
  })
  test('== true is truthiness, so a non-empty string holds', () => {
    expect(parseWhen('s == true').evaluate((k) => (k === 's' ? 'yes' : undefined))).toBe(true)
  })
  test('!a == x is rejected; the parenthesised form works', () => {
    expect(() => parseWhen("!a == 'x'")).toThrow(/not an expression/)
    expect(parseWhen("!(a == 'x')").evaluate(() => 'y')).toBe(true)
  })
})
