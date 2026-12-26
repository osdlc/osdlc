import { describe, expect, test } from 'vitest'

import { compile, contains, matches } from '../src/index.ts'
import type { Options } from '../src/index.ts'
import { IntersectError } from '../src/errors.ts'

/**
 * Checks `contains` against `matches`, which it must agree with: it holds when no
 * path matches the inner set and not the outer one. The shared cases are in the
 * conformance suite.
 */

/** Every string of up to `length` characters from `alphabet`. */
function strings(alphabet: string, length: number): string[] {
  let last = ['']
  const all = ['']
  for (let i = 0; i < length; i++) {
    last = last.flatMap((s) => [...alphabet].map((c) => s + c))
    all.push(...last)
  }
  return all
}

/** A fixed-seed generator (mulberry32), so every run checks the same patterns. */
function random(seed: number): (n: number) => number {
  let a = seed
  return (n) => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) % n
  }
}

const TOKENS = [
  'a',
  'b',
  'A',
  '.',
  '*',
  '*',
  '?',
  '[ab]',
  '[!a]',
  '[!.]',
  '{a,b}',
  '{,.a}',
  '{*b,?}',
]

function pattern(below: (n: number) => number): string {
  const segment = (): string => {
    if (below(4) === 0) return '**'
    return Array.from({ length: below(4) }, () => TOKENS[below(TOKENS.length)]).join('')
  }
  return Array.from({ length: 1 + below(3) }, segment).join('/')
}

describe('contains', () => {
  test('agrees with matches on every short path', () => {
    // `c` stands for every character no pattern names.
    const paths = strings('abA.c/', 4)
    const below = random(1251)
    const answers = { held: 0, missed: 0 }
    for (let i = 0; i < 400; i++) {
      const outer = Array.from({ length: 1 + below(3) }, () => pattern(below))
      const inner = pattern(below)
      const opts: Options = {
        dot: below(3) === 0,
        caseInsensitive: below(3) === 0,
        globstarMatchesZero: below(4) !== 0,
      }
      const label = JSON.stringify({ outer, inner, opts })
      const wide = compile(outer, opts)
      const narrow = compile(inner, opts)
      const got = wide.contains(narrow)
      if (got.holds) {
        answers.held++
        const missed = paths.find((p) => narrow.matches(p) && !wide.matches(p))
        expect(missed, label).toBeUndefined()
      } else {
        answers.missed++
        expect(narrow.matches(got.witness), `${label} ${got.witness}`).toBe(true)
        expect(wide.matches(got.witness), `${label} ${got.witness}`).toBe(false)
      }
    }
    // Both answers come up often enough to mean something.
    expect(answers.held).toBeGreaterThan(40)
    expect(answers.missed).toBeGreaterThan(40)
  })

  test('the matcher and the free function agree, and the matcher options apply', () => {
    const scope = compile('SRC/**', { caseInsensitive: true })
    expect(scope.contains(compile('src/*.ts'))).toEqual({ holds: true })
    expect(contains('SRC/**', 'src/*.ts')).toEqual({ holds: false, witness: 'src/a.ts' })
  })

  test('a witness reads back as a path, whatever its characters', () => {
    const got = contains('[!^]', '?')
    expect(got).toEqual({ holds: false, witness: '^' })
  })

  test('half of a surrogate pair is not a character, so no witness has one', () => {
    expect(matches('\ud800', '?')).toBe(true)
    expect(contains('[!\ud800]', '?')).toEqual({ holds: true })
    expect(contains('a', '[\ud83d][\ude00]')).toEqual({ holds: true })
    expect(contains('?', '[\ud800-\udbff][\udc00-\udfff]')).toEqual({ holds: true })
    expect(contains('[\ud800-\uffff]', '?')).toEqual({ holds: false, witness: 'a' })
  })

  test('a pattern with an exponential answer is refused, not run without end', () => {
    const run = (): unknown => contains(`*a${'?'.repeat(18)}`, `*b${'?'.repeat(18)}`)
    expect(run).toThrow(IntersectError)
    expect(run).toThrow(expect.objectContaining({ code: 'PATTERN_TOO_COMPLEX' }))
  })

  test('large ordinary sets are within the limit', () => {
    const files = Array.from({ length: 500 }, (_, i) => `packages/p${i}/src/**/*.{ts,tsx}`)
    expect(contains(files, files.slice(0, 20))).toEqual({ holds: true })
    expect(contains('packages/*/src/**', files)).toEqual({ holds: true })
    expect(contains(files, 'packages/*/src/index.ts').holds).toBe(false)
  })

  test('a bad argument is refused', () => {
    expect(() => contains('a', 7 as never)).toThrow(
      expect.objectContaining({ code: 'INVALID_ARGUMENT' }),
    )
  })
})
