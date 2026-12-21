/** `BoundedCache`: count and weight bounds, oldest-first eviction. */

import { describe, expect, test } from 'vitest'
import { BoundedCache } from '../../src/plugins/widget-support.ts'

describe('BoundedCache weight bound', () => {
  const make = () => new BoundedCache<string>(100, 10, (_key, value) => value.length)

  test('entries that fit together are all kept, with exact weight and size', () => {
    const cache = make()
    cache.set('a', '1234')
    cache.set('b', '123456')
    expect([...cache.keys()]).toEqual(['a', 'b'])
    expect(cache.size).toBe(2)
    expect(cache.weight).toBe(10)
  })

  test('the insert that overflows the cap evicts oldest-first until it fits', () => {
    const cache = make()
    cache.set('a', '1234')
    cache.set('b', '1234')
    cache.set('c', '1234')
    expect([...cache.keys()]).toEqual(['b', 'c'])
    expect(cache.weight).toBe(8)
    cache.set('d', '123456')
    expect([...cache.keys()]).toEqual(['c', 'd'])
    expect(cache.weight).toBe(10)
    cache.set('e', '1234567')
    expect([...cache.keys()]).toEqual(['e'])
    expect(cache.weight).toBe(7)
  })

  test('the newest entry is kept even when it alone exceeds the cap', () => {
    const cache = make()
    cache.set('a', '12')
    cache.set('big', '1'.repeat(25))
    expect([...cache.keys()]).toEqual(['big'])
    expect(cache.size).toBe(1)
    expect(cache.weight).toBe(25)
  })

  test('replacing a key re-weighs it and clear resets weight', () => {
    const cache = make()
    cache.set('a', '1234')
    cache.set('a', '12')
    expect(cache.size).toBe(1)
    expect(cache.weight).toBe(2)
    cache.clear()
    expect(cache.weight).toBe(0)
    expect(cache.size).toBe(0)
  })
})
