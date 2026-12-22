import { describe, expect, test } from 'vitest'
import {
  fillDeepLinkTemplate,
  matchDeepLinkPattern,
  stripDeepLinkPrefix,
} from '../app/utils/deepLinks'

describe('stripDeepLinkPrefix', () => {
  test('strips the host-supplied scheme form', () => {
    expect(stripDeepLinkPrefix('myapp://notes/note/abc', 'myapp://')).toBe(
      'notes/note/abc',
    )
  })

  test('leaves a scheme unstripped when no scheme is configured', () => {
    expect(stripDeepLinkPrefix('myapp://notes/note/abc')).toBe('myapp://notes/note/abc')
  })

  test('strips the /deeplink/ web-path form', () => {
    expect(stripDeepLinkPrefix('/deeplink/notes/note/abc')).toBe('notes/note/abc')
  })

  test('passes an already-bare path through unchanged', () => {
    expect(stripDeepLinkPrefix('notes/note/abc')).toBe('notes/note/abc')
  })

  test('strips a trailing query string', () => {
    expect(stripDeepLinkPrefix('/deeplink/notes/note/abc?x=1')).toBe('notes/note/abc')
  })

  test('strips a trailing hash', () => {
    expect(stripDeepLinkPrefix('myapp://notes/note/abc#section', 'myapp://')).toBe(
      'notes/note/abc',
    )
  })
})

describe('matchDeepLinkPattern', () => {
  test('matches a literal-only pattern', () => {
    expect(matchDeepLinkPattern('notes', 'notes')).toEqual({})
  })

  test('mismatches a literal-only pattern against a different path', () => {
    expect(matchDeepLinkPattern('notes', 'todo')).toBeNull()
  })

  test('captures a single :param', () => {
    expect(matchDeepLinkPattern('notes/note/:path', 'notes/note/abc')).toEqual({ path: 'abc' })
  })

  test('captures a multi-segment mixed literal+param pattern', () => {
    expect(matchDeepLinkPattern('notes/note/:id/edit', 'notes/note/42/edit')).toEqual({
      id: '42',
    })
  })

  // Most likely to regress: segment-count mismatch in either direction
  // must fail closed, not partially match.
  test('returns null when the pattern has more segments than the path', () => {
    expect(matchDeepLinkPattern('notes/note/:path', 'notes/note')).toBeNull()
  })

  test('returns null when the pattern has fewer segments than the path', () => {
    expect(matchDeepLinkPattern('notes/note', 'notes/note/abc')).toBeNull()
  })

  // The function is documented total over its inputs, and every caller reads
  // it that way (`useDeepLinks.resolve` does `if (!params) continue`). A bare
  // `%` in a captured segment is a malformed escape, so `decodeURIComponent`
  // throws — which would take out the whole registry walk rather than skipping
  // one pattern.
  test('returns null (does not throw) on a malformed percent-escape in a captured segment', () => {
    expect(() => matchDeepLinkPattern('notes/note/:path', 'notes/note/100%')).not.toThrow()
    expect(matchDeepLinkPattern('notes/note/:path', 'notes/note/100%')).toBeNull()
  })

  test('a malformed escape in a LITERAL segment still compares raw, and mismatches', () => {
    expect(matchDeepLinkPattern('notes/100%', 'notes/100%')).toEqual({})
  })
})

describe('fillDeepLinkTemplate', () => {
  test('fills a query-template token', () => {
    expect(fillDeepLinkTemplate('/apps/notes?path=:path', { path: 'a/b' })).toBe(
      '/apps/notes?path=a%2Fb',
    )
  })

  test('leaves an unmatched token alone', () => {
    expect(fillDeepLinkTemplate('/apps/notes?path=:path', {})).toBe('/apps/notes?path=:path')
  })
})
