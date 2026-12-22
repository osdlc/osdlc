// A host that renamed its storage keys sets the old prefix once. Without one, nothing migrates.
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { createLocalStorageAppearanceStore } from '../app/composables/useAppearance'
import { readWithLegacy, setLegacyStoragePrefix, STORAGE_PREFIX } from '../app/utils/legacyStorage'

const OLD = 'old-app.'

beforeEach(() => window.localStorage.clear())
afterEach(() => setLegacyStoragePrefix(null))

describe('with no legacy prefix', () => {
  test('reads only the current key and copies nothing', () => {
    window.localStorage.setItem(`${OLD}x`, 'old')
    expect(readWithLegacy(window.localStorage, STORAGE_PREFIX, 'x')).toBeNull()
    expect(window.localStorage.getItem(`${STORAGE_PREFIX}x`)).toBeNull()
  })

  test('the default appearance store ignores an old key', () => {
    window.localStorage.setItem(`${OLD}appearance`, JSON.stringify({ theme: 'graphite' }))
    expect(createLocalStorageAppearanceStore().get('appearance')).toBeNull()
  })
})

describe('with a legacy prefix', () => {
  beforeEach(() => setLegacyStoragePrefix(OLD))

  test('returns the current key when it is set, and leaves the old one alone', () => {
    window.localStorage.setItem(`${STORAGE_PREFIX}x`, 'new')
    window.localStorage.setItem(`${OLD}x`, 'old')
    expect(readWithLegacy(window.localStorage, STORAGE_PREFIX, 'x')).toBe('new')
  })

  test('copies the old value to the current key and keeps the old key', () => {
    window.localStorage.setItem(`${OLD}x`, 'old')
    expect(readWithLegacy(window.localStorage, STORAGE_PREFIX, 'x')).toBe('old')
    expect(window.localStorage.getItem(`${STORAGE_PREFIX}x`)).toBe('old')
    expect(window.localStorage.getItem(`${OLD}x`)).toBe('old')
  })

  test('reads nothing from the old key for a custom prefix', () => {
    window.localStorage.setItem(`${OLD}x`, 'old')
    expect(readWithLegacy(window.localStorage, 'host.', 'x')).toBeNull()
  })

  test('the default appearance store migrates a saved theme', () => {
    window.localStorage.setItem(`${OLD}appearance`, JSON.stringify({ theme: 'graphite' }))
    expect(createLocalStorageAppearanceStore().get('appearance')).toEqual({ theme: 'graphite' })
    expect(window.localStorage.getItem(`${STORAGE_PREFIX}appearance`)).toBe(
      JSON.stringify({ theme: 'graphite' }),
    )
  })

  test('the default appearance store writes to the current key', () => {
    createLocalStorageAppearanceStore().set('appearance', { density: 'compact' })
    expect(window.localStorage.getItem(`${STORAGE_PREFIX}appearance`)).toBe(
      JSON.stringify({ density: 'compact' }),
    )
  })
})
