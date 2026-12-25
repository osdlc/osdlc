/**
 * API behaviour the conformance suite cannot state: the `Matcher` surface, and
 * errors for arguments the type system would block. (The Rust peer crate is
 * typed, so these cases are TypeScript-only.)
 */
import { describe, expect, test } from 'vitest'

import { compile, index, intersects, matches, overlapping, witness } from '../src/index.ts'
import * as root from '../src/index.ts'
import * as segments from '../src/segments/index.ts'
import { IntersectError } from '../src/index.ts'

/** An array of length 1 with nothing in it, which `every` alone calls valid. */
const hole = Object.assign([], { length: 1 })

/** Run `body` and return the `IntersectError` it throws, failing if it throws anything else. */
function thrown(body: () => unknown): IntersectError {
  try {
    body()
  } catch (e) {
    expect(e).toBeInstanceOf(IntersectError)
    return e as IntersectError
  }
  throw new Error('expected the call to throw')
}

describe('Matcher.overlapping and the free overlapping filter opposite sides', () => {
  const taskA = ['src/api/**', 'src/db/schema.ts']
  const taskB = ['src/api/routes/*.ts', 'docs/**']

  test('the free function returns a subset of its first argument', () => {
    expect(overlapping(taskA, taskB)).toEqual(['src/api/**'])
  })

  test('the method returns a subset of its argument, in the order given', () => {
    expect(compile(taskA).overlapping(taskB)).toEqual(['src/api/routes/*.ts'])
    expect(compile(taskA).overlapping(['docs/**', 'src/db/schema.ts', 'src/api/x.ts'])).toEqual([
      'src/db/schema.ts',
      'src/api/x.ts',
    ])
  })

  test('both take Patterns: a single string is a one-element set', () => {
    expect(compile('src/**').overlapping('src/a.ts')).toEqual(['src/a.ts'])
    expect(overlapping('src/**', 'src/a.ts')).toEqual(['src/**'])
    expect(overlapping('src/**', 'docs/a.ts')).toEqual([])
  })
})

describe('a Matcher argument', () => {
  test('intersects and witness accept a Matcher', () => {
    const scope = compile(['src/api/**'])
    expect(compile('src/**').intersects(scope)).toBe(true)
    expect(compile('src/**').witness(scope)).toBe('src/api')
    expect(compile('docs/**').intersects(scope)).toBe(false)
  })

  test("the receiver's options apply; the argument's own options are ignored", () => {
    const insensitive = compile('a', { caseInsensitive: true })
    const sensitive = compile('A')
    // The receiver decides, in both directions.
    expect(sensitive.intersects(insensitive)).toBe(false)
    expect(insensitive.intersects(sensitive)).toBe(true)
  })
})

describe('IntersectError', () => {
  test('carries a code and a name, and is an Error', () => {
    const e = thrown(() =>
      index([
        { id: 'a', patterns: 'x' },
        { id: 'a', patterns: 'y' },
      ]),
    )
    expect(e).toBeInstanceOf(Error)
    expect(e.name).toBe('IntersectError')
    expect(e.code).toBe('DUPLICATE_REGISTRY_ID')
    expect(e.message).toBe("duplicate registry id 'a'")
  })

  test('the ./segments entry exports the same class', () => {
    expect(segments.IntersectError).toBe(IntersectError)
  })

  test('nesting 10,000 deep throws PATTERN_TOO_DEEP, not a RangeError', () => {
    const deep = '{'.repeat(10_000) + 'a' + '}'.repeat(10_000)
    expect(thrown(() => intersects(deep, 'a')).code).toBe('PATTERN_TOO_DEEP')
    expect(thrown(() => segments.intersects([deep], ['a'])).code).toBe('PATTERN_TOO_DEEP')
  })

  test('unsupported syntax throws when the pattern is compiled, not at the first query', () => {
    expect(thrown(() => compile('a{1..3}')).code).toBe('UNSUPPORTED_SYNTAX')
    expect(thrown(() => compile(['ok', '+(a|b)'])).code).toBe('UNSUPPORTED_SYNTAX')
  })

  test('an unsupported syntax message names the whole pattern', () => {
    for (const p of ['src/{1..3}/x', 'src/+(a|b)/x', 'src/+(a/b)', 'src/{a/b}', 'src/[a/b]']) {
      expect(thrown(() => compile(['ok/**', p])).message).toContain(`unsupported syntax in '${p}':`)
    }
  })

  test('a wrong argument type throws INVALID_ARGUMENT, not a TypeError', () => {
    const bad: unknown[] = [undefined, null, 123, {}, [1], ['a', 2], hole]
    for (const value of bad) {
      const v = value as string
      expect(thrown(() => intersects(v, 'a')).code, `intersects(${String(value)})`).toBe(
        'INVALID_ARGUMENT',
      )
      expect(thrown(() => intersects('a', v)).code).toBe('INVALID_ARGUMENT')
      expect(thrown(() => witness('a', v)).code).toBe('INVALID_ARGUMENT')
      expect(thrown(() => overlapping('a', v)).code).toBe('INVALID_ARGUMENT')
      expect(thrown(() => compile('a').overlapping(v)).code).toBe('INVALID_ARGUMENT')
      expect(thrown(() => compile('a').intersects(v)).code).toBe('INVALID_ARGUMENT')
    }
    for (const value of [undefined, null, 123, {}, ['a']]) {
      const v = value as string
      expect(thrown(() => matches(v, 'a')).code).toBe('INVALID_ARGUMENT')
      expect(thrown(() => root.whichMatch(v, 'a')).code).toBe('INVALID_ARGUMENT')
      expect(thrown(() => index([{ id: 'x', patterns: 'a' }]).matching(v)).code).toBe(
        'INVALID_ARGUMENT',
      )
      expect(thrown(() => root.parse(v)).code).toBe('INVALID_ARGUMENT')
    }
  })

  test('index() given something other than entries throws INVALID_ARGUMENT, not a TypeError', () => {
    for (const value of [undefined, null, 123, {}, [null], ['a'], [{ id: 'a' }]]) {
      expect(thrown(() => index(value as never)).code, `index(${JSON.stringify(value)})`).toBe(
        'INVALID_ARGUMENT',
      )
    }
    // Any iterable of entries still works.
    expect(index(new Set([{ id: 'x', patterns: 'a' }])).matching('a')).toEqual(['x'])
  })

  test('the ./segments functions throw INVALID_ARGUMENT, not a TypeError', () => {
    // A glob string is what the root functions of the same names take.
    for (const value of ['src/**', undefined, null, 123, [1], ['a', 2], hole]) {
      const v = value as never
      for (const call of [segments.intersects, segments.matches, segments.witness]) {
        const what = `${call.name}(${JSON.stringify(value)})`
        expect(thrown(() => call(v, ['a'])).code, what).toBe('INVALID_ARGUMENT')
        expect(thrown(() => call(['a'], v)).code, what).toBe('INVALID_ARGUMENT')
      }
    }
  })

  test('the message for an array of strings does not blame a non-string element', () => {
    expect(thrown(() => matches(['a'] as never, 'a')).message).toBe(
      'expected a path string, got an array of strings',
    )
    expect(thrown(() => intersects(['a', 2] as never, 'a')).message).toBe(
      'expected a pattern string or an array of pattern strings, got an array with a non-string element',
    )
  })
})

describe('./fs compiles the patterns before it walks', () => {
  test('a bad pattern with a missing cwd reports the pattern, not IO_ERROR', async () => {
    const { filesInScope, resolveIntersection } = await import('../src/fs.ts')
    const cwd = '/definitely/not/a/directory'
    await expect(filesInScope('a{1..3}', { cwd })).rejects.toMatchObject({
      code: 'UNSUPPORTED_SYNTAX',
    })
    await expect(filesInScope(undefined as never, { cwd })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    })
    await expect(filesInScope('a', { cwd, ignore: ['+(a|b)'] })).rejects.toMatchObject({
      code: 'UNSUPPORTED_SYNTAX',
    })
    await expect(resolveIntersection('a', '[a/b]', { cwd })).rejects.toMatchObject({
      code: 'UNSUPPORTED_SYNTAX',
    })
    await expect(filesInScope('a{1..3}', { cwd: 123 as never })).rejects.toMatchObject({
      code: 'UNSUPPORTED_SYNTAX',
    })
    await expect(filesInScope('a', { cwd: 123 as never })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    })
    // An `ignore` that is no pattern list must not be dropped without a word.
    for (const ignore of [new Set(['*']), 5]) {
      await expect(filesInScope('a', { cwd, ignore: ignore as never })).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      })
    }
    // A good pattern still reaches the walk and reports the bad cwd.
    await expect(filesInScope('a', { cwd })).rejects.toMatchObject({ code: 'IO_ERROR' })
  })
})
