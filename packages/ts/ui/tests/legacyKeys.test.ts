// A stored preference under the old key prefix is read once and copied to the new one, so nobody's
// saved theme resets in the release that renames the keys.
import { beforeEach, describe, expect, test } from 'vitest'

import { createLocalStorageAppearanceStore } from '../app/composables/useAppearance'
import {
  LEGACY_STORAGE_PREFIX,
  readWithLegacy,
  STORAGE_PREFIX,
} from '../app/utils/storage/legacyKeys'

beforeEach(() => window.localStorage.clear())

describe('readWithLegacy', () => {
  test('returns the current key when it is set, and leaves the old one alone', () => {
    window.localStorage.setItem(`${STORAGE_PREFIX}x`, 'new')
    window.localStorage.setItem(`${LEGACY_STORAGE_PREFIX}x`, 'old')
    expect(readWithLegacy(window.localStorage, STORAGE_PREFIX, 'x')).toBe('new')
  })

  test('copies the old value to the current key and keeps the old key', () => {
    window.localStorage.setItem(`${LEGACY_STORAGE_PREFIX}x`, 'old')
    expect(readWithLegacy(window.localStorage, STORAGE_PREFIX, 'x')).toBe('old')
    expect(window.localStorage.getItem(`${STORAGE_PREFIX}x`)).toBe('old')
    expect(window.localStorage.getItem(`${LEGACY_STORAGE_PREFIX}x`)).toBe('old')
  })

  test('reads nothing from the old key for a custom prefix', () => {
    window.localStorage.setItem(`${LEGACY_STORAGE_PREFIX}x`, 'old')
    expect(readWithLegacy(window.localStorage, 'host.', 'x')).toBeNull()
  })
})

describe('the default appearance store', () => {
  test('migrates a saved theme from the old key', () => {
    window.localStorage.setItem(
      `${LEGACY_STORAGE_PREFIX}appearance`,
      JSON.stringify({ theme: 'graphite' }),
    )
    const store = createLocalStorageAppearanceStore()
    expect(store.get('appearance')).toEqual({ theme: 'graphite' })
    expect(window.localStorage.getItem(`${STORAGE_PREFIX}appearance`)).toBe(
      JSON.stringify({ theme: 'graphite' }),
    )
  })

  test('writes to the current key', () => {
    createLocalStorageAppearanceStore().set('appearance', { density: 'compact' })
    expect(window.localStorage.getItem(`${STORAGE_PREFIX}appearance`)).toBe(
      JSON.stringify({ density: 'compact' }),
    )
  })
})
