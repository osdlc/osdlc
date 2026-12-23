import { describe, expect, test } from 'vitest'

import { withQuery } from '../app/utils/withQuery'

describe('withQuery', () => {
  test('appends the params to a path with no query', () => {
    expect(withQuery('/view/log', { a: '1', b: 'two' })).toBe('/view/log?a=1&b=two')
  })

  test('joins to an existing query with an ampersand', () => {
    expect(withQuery('/view/log?mode=x', { a: '1' })).toBe('/view/log?mode=x&a=1')
  })

  test('returns the path unchanged when there are no params', () => {
    expect(withQuery('/view/log', {})).toBe('/view/log')
    expect(withQuery('/view/log?mode=x', {})).toBe('/view/log?mode=x')
  })

  test('encodes values', () => {
    expect(withQuery('/p', { q: 'a b&c' })).toBe('/p?q=a+b%26c')
  })
})
