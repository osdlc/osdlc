import { afterEach, describe, expect, test } from 'vitest'
import type { PaneConfig, PaneRuntime } from '@osdlc/panes-vue'
import {
  createLocalStoragePaneStore,
  experienceKeyFromPath,
  hydratePaneConfigs,
  snapshotFromState,
  type PanePersistenceStore,
  type PaneSnapshot,
} from '../app/composables/usePanePersistence'

/**
 * These tests cover the pure, Vue-free persistence logic (the store adapter,
 * snapshot merge, snapshot extraction, and key derivation). The reactive wiring
 * (`usePanePersistence`'s experience-switch watcher) is tested in
 * `usePanePersistenceSwitch.test.ts`.
 */

const basePanes: PaneConfig[] = [
  { id: 'secondary', mode: 'resizable', width: 250, minWidth: 200, collapsible: true },
  { id: 'main', mode: 'flex', minWidth: 360 },
  { id: 'aux', mode: 'resizable', width: 300, minWidth: 200, collapsible: true, side: 'end' },
]

function runtime(over: Partial<PaneRuntime>): PaneRuntime {
  return { collapsed: false, width: 0, preferredWidth: 0, focused: false, ...over }
}

describe('createLocalStoragePaneStore', () => {
  // A minimal in-memory Storage stand-in, installed as window.localStorage.
  function installFakeStorage(): Map<string, string> {
    const map = new Map<string, string>()
    const storage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: (k) => (map.has(k) ? map.get(k)! : null),
      setItem: (k, v) => void map.set(k, v),
    }
    ;(globalThis as { window?: unknown }).window = { localStorage: storage }
    return map
  }

  afterEach(() => {
    delete (globalThis as { window?: unknown }).window
  })

  test('set -> get round-trips a snapshot through the default localStorage store', () => {
    installFakeStorage()
    const store = createLocalStoragePaneStore()
    const snap: PaneSnapshot = { secondary: { width: 280, collapsed: true } }

    store.set('notes', snap)
    expect(store.get('notes')).toEqual(snap)
  })

  test('scopes writes per key and namespaces the storage key with the prefix', () => {
    const map = installFakeStorage()
    const store = createLocalStoragePaneStore()

    store.set('notes', { secondary: { width: 280 } })
    store.set('todo', { secondary: { width: 200 } })

    // Per-key scoping: each experience reads back only its own snapshot.
    expect(store.get('notes')).toEqual({ secondary: { width: 280 } })
    expect(store.get('todo')).toEqual({ secondary: { width: 200 } })
    // Namespaced under the default prefix, so it never collides with other keys.
    expect(map.has('frame.panes.notes')).toBe(true)
    expect(map.has('frame.panes.todo')).toBe(true)
  })

  test('returns null for an absent key and for malformed JSON', () => {
    const map = installFakeStorage()
    const store = createLocalStoragePaneStore()

    expect(store.get('never-written')).toBeNull()

    map.set('frame.panes.corrupt', '{ not json')
    expect(store.get('corrupt')).toBeNull()
  })

  test('degrades to null / no-op when no window is present (SSR-safe)', () => {
    // No fake storage installed -> `typeof window === 'undefined'`.
    const store = createLocalStoragePaneStore()
    expect(store.get('anything')).toBeNull()
    expect(() => store.set('anything', { main: {} })).not.toThrow()
  })
})

describe('hydratePaneConfigs', () => {
  test('merges saved width + collapsed onto the base configs', () => {
    const snap: PaneSnapshot = {
      secondary: { width: 280, collapsed: true },
      aux: { collapsed: true },
    }
    const hydrated = hydratePaneConfigs(basePanes, snap)

    expect(hydrated[0]).toMatchObject({ id: 'secondary', width: 280, collapsed: true })
    // aux width unchanged (not in snapshot), collapsed applied.
    expect(hydrated[2]).toMatchObject({ id: 'aux', width: 300, collapsed: true })
  })

  test('a null snapshot returns clones of the base configs, unmutated', () => {
    const hydrated = hydratePaneConfigs(basePanes, null)
    expect(hydrated).toEqual(basePanes)
    expect(hydrated[0]).not.toBe(basePanes[0]) // cloned, not aliased
  })

  test('ignores a saved width for a non-resizable pane and collapsed for a non-collapsible one', () => {
    const snap: PaneSnapshot = {
      main: { width: 999, collapsed: true }, // main is flex + non-collapsible
    }
    const hydrated = hydratePaneConfigs(basePanes, snap)
    const main = hydrated.find((p) => p.id === 'main')!
    expect(main.width).toBeUndefined()
    expect(main.collapsed).toBeUndefined()
  })
})

describe('snapshotFromState', () => {
  const configs: Record<string, PaneConfig> = Object.fromEntries(basePanes.map((p) => [p.id, p]))

  test('extracts width (from preferredWidth) for resizable and collapsed for collapsible panes', () => {
    const order = ['secondary', 'main', 'aux']
    const state: Record<string, PaneRuntime> = {
      // width diverges from preferredWidth (transient clamp) — persist preferredWidth.
      secondary: runtime({ width: 210, preferredWidth: 280, collapsed: false }),
      main: runtime({ width: 500, preferredWidth: 500 }),
      aux: runtime({ width: 300, preferredWidth: 300, collapsed: true }),
    }

    const snap = snapshotFromState(order, configs, state)

    expect(snap).toEqual({
      secondary: { width: 280, collapsed: false },
      aux: { width: 300, collapsed: true },
    })
    // `main` is flex + non-collapsible -> contributes nothing persistable.
    expect(snap.main).toBeUndefined()
  })

  test('round-trips through hydrate: snapshot(state) merged onto base restores it', () => {
    const order = ['secondary', 'main', 'aux']
    const state: Record<string, PaneRuntime> = {
      secondary: runtime({ preferredWidth: 320, collapsed: true }),
      main: runtime({}),
      aux: runtime({ preferredWidth: 260, collapsed: false }),
    }
    const snap = snapshotFromState(order, configs, state)
    const hydrated = hydratePaneConfigs(basePanes, snap)

    expect(hydrated.find((p) => p.id === 'secondary')).toMatchObject({
      width: 320,
      collapsed: true,
    })
    expect(hydrated.find((p) => p.id === 'aux')).toMatchObject({
      width: 260,
      collapsed: false,
    })
  })
})

describe('experienceKeyFromPath', () => {
  test('keys an experience by its /apps/<id> prefix', () => {
    expect(experienceKeyFromPath('/apps/notes')).toBe('notes')
    expect(experienceKeyFromPath('/apps/notes/some/deep/route')).toBe('notes')
    // Two different experiences get two different keys (scoping).
    expect(experienceKeyFromPath('/apps/todo')).toBe('todo')
  })

  test('falls back to the top-level segment for shell routes, and home for root', () => {
    expect(experienceKeyFromPath('/settings')).toBe('settings')
    expect(experienceKeyFromPath('/')).toBe('home')
    expect(experienceKeyFromPath('')).toBe('home')
  })
})

describe('swappable adapter', () => {
  test('a custom in-memory store satisfies the interface with no localStorage', () => {
    const backing = new Map<string, PaneSnapshot>()
    const custom: PanePersistenceStore = {
      get: (k) => backing.get(k) ?? null,
      set: (k, v) => void backing.set(k, v),
    }

    custom.set('notes', { aux: { width: 275 } })
    expect(custom.get('notes')).toEqual({ aux: { width: 275 } })
    expect(custom.get('absent')).toBeNull()
  })
})
