/**
 * What `useAppearance` WRITES to the store. A suite of its own because the
 * persist watcher installs once per module and binds to the first state ref it
 * sees, so each test re-imports the module fresh.
 *
 * The order the module promises is package constant < product default < the
 * person's saved choice. That only holds if the store names the axes the
 * person chose and nothing else: an axis written there is a saved choice.
 */
import { beforeEach, expect, test, vi } from 'vitest'
import { ref, type Ref } from 'vue'
import type { DsAppearanceState, DsAppearanceStore } from '../../app/composables/useAppearance'

const g = globalThis as Record<string, unknown>
let states = new Map<string, Ref<unknown>>()

g.useState = <T>(key: string, init: () => T): Ref<T> => {
  if (!states.has(key)) states.set(key, ref(init()) as Ref<unknown>)
  return states.get(key) as Ref<T>
}
g.useColorMode = () => ({ preference: 'system', value: 'light' })

/** An in-memory store that counts its writes. */
function memoryStore() {
  let saved: Partial<DsAppearanceState> | null = null
  let writes = 0
  const store: DsAppearanceStore = {
    get: () => (saved ? { ...saved } : null),
    set: (_key, state) => {
      saved = { ...state }
      writes += 1
    },
  }
  return { store, saved: () => saved, writes: () => writes }
}

/** Poll until `done()` holds, or throw naming `what` never happened. */
async function until(done: () => boolean, what: string) {
  for (let i = 0; i < 200; i += 1) {
    if (done()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`never happened: ${what}`)
}

async function freshModule() {
  vi.resetModules()
  return import('../../app/composables/useAppearance')
}

beforeEach(() => {
  states = new Map()
})

test('one edit persists that axis, not the product defaults around it', async () => {
  const { setAppearanceStore, setAppearanceDefaults, useAppearance } = await freshModule()
  const mem = memoryStore()
  setAppearanceStore(mem.store)
  setAppearanceDefaults({ theme: 'graphite' })

  useAppearance().setDensity('compact')
  await until(() => mem.saved()?.density === 'compact', 'the density edit was persisted')

  expect(mem.saved()).toEqual({ density: 'compact' })

  // Next boot, the product ships a new default theme. The person never chose
  // one, so they get it.
  setAppearanceDefaults({ theme: 'mono' })
  expect(useAppearance().state.value.theme).toBe('mono')
  expect(useAppearance().state.value.density).toBe('compact')
})

test("reset() clears the person's choices rather than saving the defaults as them", async () => {
  const { setAppearanceStore, setAppearanceDefaults, useAppearance } = await freshModule()
  const mem = memoryStore()
  setAppearanceStore(mem.store)
  setAppearanceDefaults({ theme: 'graphite' })

  const appearance = useAppearance()
  appearance.setDensity('compact')
  await until(() => mem.saved()?.density === 'compact', 'the density edit was persisted')
  const before = mem.writes()

  appearance.reset()
  await until(() => mem.writes() > before, 'reset() was persisted')

  expect(mem.saved()).toEqual({})
  setAppearanceDefaults({ theme: 'mono' })
  expect(useAppearance().state.value.theme).toBe('mono')
})

test('a saved choice survives a product default that happens to match it', async () => {
  const { setAppearanceStore, setAppearanceDefaults, useAppearance } = await freshModule()
  const mem = memoryStore()
  mem.store.set('appearance', { density: 'compact' })
  setAppearanceStore(mem.store)
  // The product later ships the person's choice as its own default.
  setAppearanceDefaults({ density: 'compact' })

  const before = mem.writes()
  useAppearance().setTheme('mono')
  await until(() => mem.writes() > before, 'the theme edit was persisted')

  expect(mem.saved()).toEqual({ density: 'compact', theme: 'mono' })
  // The product moves its default back; the person still chose compact.
  setAppearanceDefaults({ density: 'cozy' })
  expect(useAppearance().state.value.density).toBe('compact')
})

test('set() with a whole state records only the axes it changes', async () => {
  // An axis that was already showing is not an edit, even inside a whole state.
  const { setAppearanceStore, setAppearanceDefaults, useAppearance } = await freshModule()
  const mem = memoryStore()
  setAppearanceStore(mem.store)
  setAppearanceDefaults({ theme: 'graphite' })

  const appearance = useAppearance()
  appearance.set({ ...appearance.state.value, density: 'compact' })
  await until(() => mem.saved()?.density === 'compact', 'the density edit was persisted')

  expect(mem.saved()).toEqual({ density: 'compact' })
})

test('set() with an invalid value keeps the current one, in the state and the store alike', async () => {
  const { setAppearanceStore, useAppearance } = await freshModule()
  const mem = memoryStore()
  setAppearanceStore(mem.store)

  const appearance = useAppearance()
  appearance.setDensity('compact')
  await until(() => mem.saved()?.density === 'compact', 'the density edit was persisted')

  appearance.set({ density: 'bogus' as never, radius: 'round' })
  await until(() => mem.saved()?.radius === 'round', 'the radius edit was persisted')

  expect(appearance.state.value.density).toBe('compact')
  expect(mem.saved()).toEqual({ density: 'compact', radius: 'round' })
})

test('a reset in one window survives the other window adopting it', async () => {
  // Two windows: two module instances, each with its own state, one store.
  const mem = memoryStore()
  const a = await freshModule()
  a.setAppearanceStore(mem.store)
  const winA = a.useAppearance()
  states = new Map()
  const b = await freshModule()
  b.setAppearanceStore(mem.store)
  const winB = b.useAppearance()

  // The shell channel's wiring: the sender's snapshot, adopted by the receiver.
  winA.setDensity('compact')
  winB.adopt(winA.snapshot())
  await until(() => mem.saved()?.density === 'compact', 'the density edit was persisted')

  winA.reset()
  const before = mem.writes()
  winB.adopt(winA.snapshot())
  await until(() => mem.writes() >= before + 1, 'the adopted reset was persisted')
  await new Promise((resolve) => setTimeout(resolve, 20))

  expect(winB.state.value.density).toBe(winA.state.value.density)
  expect(mem.saved()).toEqual({})
})

test('adopting a snapshot with no state changes nothing', async () => {
  const { setAppearanceStore, useAppearance } = await freshModule()
  const mem = memoryStore()
  setAppearanceStore(mem.store)

  const appearance = useAppearance()
  appearance.setDensity('compact')
  await until(() => mem.saved()?.density === 'compact', 'the density edit was persisted')
  const before = mem.writes()
  const shown = appearance.state.value

  // An older build's payload, or a malformed message.
  appearance.adopt({} as never)
  appearance.adopt(undefined as never)
  await new Promise((resolve) => setTimeout(resolve, 20))

  expect(appearance.state.value).toBe(shown)
  expect(mem.writes()).toBe(before)
  expect(mem.saved()).toEqual({ density: 'compact' })
  expect(appearance.snapshot().chosen).toEqual({ density: 'compact' })
})

/** Shared state as Nuxt hands it to the browser after a server render: no initializer runs. */
function serverPayload(state: DsAppearanceState) {
  states.set('ds-appearance', ref({ ...state }))
}

test('after a server render the saved choices and the product defaults still apply', async () => {
  const { DS_APPEARANCE_DEFAULTS, setAppearanceStore, setAppearanceDefaults, useAppearance } =
    await freshModule()
  const mem = memoryStore()
  mem.store.set('appearance', { density: 'compact' })
  serverPayload(DS_APPEARANCE_DEFAULTS)
  setAppearanceStore(mem.store)
  setAppearanceDefaults({ theme: 'graphite' })

  const appearance = useAppearance()

  expect(appearance.state.value.density).toBe('compact')
  expect(appearance.state.value.theme).toBe('graphite')
})

test('an edit after a server render keeps the choices saved before it', async () => {
  const { DS_APPEARANCE_DEFAULTS, setAppearanceStore, useAppearance } = await freshModule()
  const mem = memoryStore()
  mem.store.set('appearance', { density: 'compact' })
  serverPayload(DS_APPEARANCE_DEFAULTS)
  setAppearanceStore(mem.store)

  useAppearance().setRadius('round')
  await until(() => mem.saved()?.radius === 'round', 'the radius edit was persisted')

  expect(mem.saved()).toEqual({ density: 'compact', radius: 'round' })
})

test('a later call does not read the store again', async () => {
  const { DS_APPEARANCE_DEFAULTS, setAppearanceStore, useAppearance } = await freshModule()
  serverPayload(DS_APPEARANCE_DEFAULTS)
  setAppearanceStore({ get: () => null, set: () => {} })
  useAppearance().setDensity('compact')

  expect(useAppearance().state.value.density).toBe('compact')
})
