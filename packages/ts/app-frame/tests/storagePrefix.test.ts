import { afterEach, describe, expect, test } from 'vitest'

import { createLocalStoragePaneStore } from '../app/composables/usePanePersistence'
import { panelLocationStoreKey } from '../app/composables/usePanelLocations'
import { DEFAULT_STORAGE_PREFIX, setStoragePrefix, storageKey } from '../app/utils/storagePrefix'

afterEach(() => {
  setStoragePrefix(null)
  localStorage.clear()
})

describe('the storage prefix', () => {
  test('is neutral by default', () => {
    expect(DEFAULT_STORAGE_PREFIX).toBe('frame')
    expect(storageKey('panes.')).toBe('frame.panes.')
    expect(panelLocationStoreKey()).toBe('frame.panel-locations')
  })

  test('a host prefix moves every key', () => {
    setStoragePrefix('myapp')
    expect(storageKey('shell.strip.main')).toBe('myapp.shell.strip.main')
    expect(panelLocationStoreKey()).toBe('myapp.panel-locations')
  })

  test('an empty prefix restores the default', () => {
    setStoragePrefix('myapp')
    setStoragePrefix('')
    expect(storageKey('x')).toBe('frame.x')
  })

  test('the pane store writes under the host prefix', () => {
    setStoragePrefix('myapp')
    const store = createLocalStoragePaneStore()
    store.set('notes', { widths: [1] } as never)
    expect(localStorage.getItem('myapp.panes.notes')).not.toBeNull()
    expect(localStorage.getItem('frame.panes.notes')).toBeNull()
  })
})
