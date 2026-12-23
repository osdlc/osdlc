import { describe, expect, test, vi } from 'vitest'

import { createClaimRegistry, createRecents, type RecentsStorage } from '../src/index.ts'

describe('createClaimRegistry', () => {
  test('the newest claim shows, and releasing it brings back the one below', () => {
    const registry = createClaimRegistry<string>()
    const first = registry.claim('main', 'first')
    const second = registry.claim('main', 'second')
    expect(registry.current('main')).toBe('second')
    second.release()
    expect(registry.current('main')).toBe('first')
    first.release()
    expect(registry.current('main')).toBeNull()
  })

  test('a null claim is passed over but keeps its place', () => {
    const registry = createClaimRegistry<string>()
    const lower = registry.claim('main', null)
    registry.claim('main', 'upper')
    lower.set('lower')
    expect(registry.current('main')).toBe('upper')
    registry.claim('main', null)
    expect(registry.current('main')).toBe('upper')
  })

  test('keys do not see each other', () => {
    const registry = createClaimRegistry<string>()
    registry.claim('a', 'x')
    expect(registry.current('b')).toBeNull()
  })

  test('a released claim cannot come back, also once its key is claimed again', () => {
    const registry = createClaimRegistry<string>()
    const old = registry.claim('main', 'old')
    old.release()
    registry.claim('main', 'new')
    const listener = vi.fn()
    registry.subscribe(listener)
    old.set('ghost')
    old.release()
    expect(registry.current('main')).toBe('new')
    expect(listener).not.toHaveBeenCalled()
  })

  test('clear releases every claim for good, and listeners hear it', () => {
    const registry = createClaimRegistry<string>()
    const claims = [registry.claim('a', 'x'), registry.claim('b', 'y')]
    const listener = vi.fn()
    registry.subscribe(listener)
    registry.clear()
    for (const claim of claims) claim.set('ghost')
    expect([registry.current('a'), registry.current('b')]).toEqual([null, null])
    expect(listener).toHaveBeenCalledTimes(1)
    registry.claim('a', 'z')
    expect(registry.current('a')).toBe('z')
  })

  test('listeners hear each change until they stop', () => {
    const registry = createClaimRegistry<string>()
    const listener = vi.fn()
    const stop = registry.subscribe(listener)
    const claim = registry.claim('main', 'a')
    claim.set('a')
    claim.set('b')
    claim.release()
    expect(listener).toHaveBeenCalledTimes(3)
    stop()
    registry.claim('main', 'c')
    expect(listener).toHaveBeenCalledTimes(3)
  })
})

describe('createRecents', () => {
  function memory(initial?: string) {
    const data = new Map(initial === undefined ? [] : [['recents', initial]])
    const storage: RecentsStorage = {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => void data.set(key, value),
    }
    return { data, recents: createRecents({ storage, storageKey: 'recents', max: 3 }) }
  }

  test('newest first, each id once, at most max', () => {
    const { recents } = memory()
    for (const id of ['a', 'b', 'a', 'c', 'd']) recents.remember(id)
    expect(recents.list()).toEqual(['d', 'c', 'a'])
  })

  test('a longer stored list is cut to max', () => {
    expect(memory('["a","b","c","d"]').recents.list()).toEqual(['a', 'b', 'c'])
  })

  test('prune drops the ids that no longer hold', () => {
    const { recents, data } = memory('["a","b"]')
    recents.prune((id) => id !== 'a')
    expect(data.get('recents')).toBe('["b"]')
  })

  test('stored data of another shape is ignored', () => {
    expect(memory('{').recents.list()).toEqual([])
    expect(memory('{"a":1}').recents.list()).toEqual([])
    expect(memory('["a",1,null]').recents.list()).toEqual(['a'])
  })

  test('blocked storage never throws', () => {
    const blocked = () => {
      throw new Error('blocked')
    }
    const recents = createRecents({
      storage: { getItem: blocked, setItem: blocked },
      storageKey: 'recents',
    })
    recents.remember('a')
    expect(recents.list()).toEqual([])
  })
})
