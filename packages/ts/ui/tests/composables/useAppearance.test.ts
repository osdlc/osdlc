/**
 * `useAppearance` against stubbed Nuxt auto-imports (`useState`,
 * `useColorMode`), installed as globals: the composables import them from
 * `#imports`, which vitest aliases to tests/setup/nuxtImports.ts, a stand-in that reads these globals.
 * `useState` is the seam that matters here: its initializer runs ONCE per key,
 * which is why hydration and a late `setAppearanceStore` have to be wired to
 * each other explicitly.
 */
import { beforeEach, describe, expect, test } from 'vitest'
import { ref, type Ref } from 'vue'
import type { DsAppearanceState, DsAppearanceStore } from '../../app/composables/useAppearance'

const g = globalThis as Record<string, unknown>

/** The per-key ref registry `useState` hands out; replaced before each test. */
let states = new Map<string, Ref<unknown>>()

g.useState = <T>(key: string, init: () => T): Ref<T> => {
  if (!states.has(key)) states.set(key, ref(init()) as Ref<unknown>)
  return states.get(key) as Ref<T>
}
g.useColorMode = () => ({ preference: 'system', value: 'light' })

const {
  DS_APPEARANCE_DEFAULTS,
  appearanceAttributes,
  appearanceDefaults,
  setAppearanceDefaults,
  setAppearanceStore,
  useAppearance,
} = await import('../../app/composables/useAppearance')

/** A read-only store that always hands back `state`. */
function storeOf(state: Partial<DsAppearanceState> | null): DsAppearanceStore {
  return { get: () => state, set: () => {} }
}

beforeEach(() => {
  states = new Map()
  // Both seams are module-scope, so both have to be put back between tests.
  setAppearanceDefaults(null)
  setAppearanceStore(storeOf(null))
})

describe('setAppearanceStore', () => {
  test('a store installed before first use hydrates from it', () => {
    setAppearanceStore(storeOf({ theme: 'mono', density: 'compact' }))

    expect(useAppearance().state.value.theme).toBe('mono')
    expect(useAppearance().state.value.density).toBe('compact')
  })

  test('a store installed AFTER first use re-hydrates the live state', () => {
    setAppearanceStore(storeOf({ theme: 'mono' }))
    expect(useAppearance().state.value.theme).toBe('mono')

    // The documented late-install case: a client plugin installs the host's
    // store after something already touched useAppearance().
    setAppearanceStore(storeOf({ theme: 'mono', radius: 'round' }))

    const appearance = useAppearance()
    expect(appearance.state.value.theme).toBe('mono')
    expect(appearance.state.value.radius).toBe('round')
  })

  test('a late store holding nothing re-hydrates back to the defaults', () => {
    setAppearanceStore(storeOf({ theme: 'mono' }))
    expect(useAppearance().state.value.theme).toBe('mono')

    setAppearanceStore(storeOf(null))
    expect(useAppearance().state.value.theme).toBe(DS_APPEARANCE_DEFAULTS.theme)
  })

  test('installing a store before anything hydrated does not fabricate state', () => {
    setAppearanceStore(storeOf({ theme: 'graphite' }))

    // Nothing has called useAppearance() yet, so the first call is still the
    // one that hydrates — from the store installed above.
    expect(useAppearance().state.value.theme).toBe('graphite')
  })
})

describe('setAppearanceDefaults', () => {
  test('a product default stands where nothing is stored', () => {
    setAppearanceDefaults({ theme: 'graphite', density: 'trim', radius: 'crisp' })

    const state = useAppearance().state.value
    expect(state.theme).toBe('graphite')
    expect(state.density).toBe('trim')
    expect(state.radius).toBe('crisp')
    // Untouched axes stay on the package constants.
    expect(state.shadow).toBe(DS_APPEARANCE_DEFAULTS.shadow)
  })

  test("a person's stored choice wins over the product default", () => {
    setAppearanceDefaults({ theme: 'graphite', density: 'trim', radius: 'crisp' })
    setAppearanceStore(storeOf({ density: 'compact' }))

    const state = useAppearance().state.value
    expect(state.density).toBe('compact')
    // The axes the store says nothing about still land on the product's.
    expect(state.theme).toBe('graphite')
    expect(state.radius).toBe('crisp')
  })

  test('a stored choice that IS the package constant still wins', () => {
    setAppearanceDefaults({ density: 'trim' })
    setAppearanceStore(storeOf({ density: 'cozy' }))

    expect(useAppearance().state.value.density).toBe('cozy')
  })

  test('an unknown product value coerces to the package constant', () => {
    setAppearanceDefaults({ density: 'snug' as never, radius: 'blunt' as never })

    expect(appearanceDefaults().density).toBe(DS_APPEARANCE_DEFAULTS.density)
    expect(appearanceDefaults().radius).toBe(DS_APPEARANCE_DEFAULTS.radius)
    expect(useAppearance().state.value.density).toBe(DS_APPEARANCE_DEFAULTS.density)
  })

  test('defaults installed AFTER first use re-hydrate the live state', () => {
    expect(useAppearance().state.value.radius).toBe(DS_APPEARANCE_DEFAULTS.radius)

    setAppearanceDefaults({ radius: 'crisp' })

    expect(useAppearance().state.value.radius).toBe('crisp')
  })

  test('reset() lands on the product default, not the package constant', () => {
    setAppearanceDefaults({ theme: 'graphite', density: 'trim' })
    const appearance = useAppearance()
    appearance.setDensity('compact')
    expect(appearance.state.value.density).toBe('compact')

    appearance.reset()

    expect(appearance.state.value.density).toBe('trim')
    expect(appearance.state.value.theme).toBe('graphite')
  })

  test('a product default is STAMPED — absence means the package constant', () => {
    setAppearanceDefaults({ density: 'trim', radius: 'crisp' })

    const attributes = appearanceAttributes(useAppearance().state.value)

    // The CSS blocks are `[data-density='trim']` / `[data-radius='crisp']`:
    // remove the attribute and the product renders at Cozy and Soft instead.
    expect(attributes['data-density']).toBe('trim')
    expect(attributes['data-radius']).toBe('crisp')
  })

  test('a person choosing the package constant un-stamps the attribute', () => {
    setAppearanceDefaults({ density: 'trim' })
    const appearance = useAppearance()

    appearance.setDensity('cozy')

    expect(appearanceAttributes(appearance.state.value)['data-density']).toBeNull()
  })
})

describe('set', () => {
  test('an out-of-enum value keeps the current choice, not the default', () => {
    const appearance = useAppearance()
    appearance.setDensity('compact')

    appearance.set({ density: 'bogus' as DsAppearanceState['density'] })

    expect(appearance.state.value.density).toBe('compact')
  })

  test('a key present but undefined keeps the current choice', () => {
    const appearance = useAppearance()
    appearance.setRadius('sharp')

    appearance.set({ paneRadius: 'round', radius: undefined })

    expect(appearance.state.value.radius).toBe('sharp')
    expect(appearance.state.value.paneRadius).toBe('round')
  })
})

describe('icons', () => {
  test('no way of setting it takes an unavailable or unknown rendering', () => {
    const appearance = useAppearance()

    expect(appearance.setIcons('solid')).toBe(false)
    appearance.icons.value = 'solid'
    appearance.set({ icons: 'duotone', radius: 'round' })
    appearance.icons.value = 'nowhere'

    expect(appearance.state.value.icons).toBe('outline')
    expect(appearance.state.value.radius).toBe('round')
  })

  test('a rendering a host registers as available can be set each way', () => {
    const appearance = useAppearance()
    appearance.registerIconRendering({ id: 'solid', label: 'Solid', available: true })

    appearance.set({ icons: 'solid' })
    expect(appearance.state.value.icons).toBe('solid')
    appearance.icons.value = 'outline'
    expect(appearance.state.value.icons).toBe('outline')
    expect(appearance.setIcons('solid')).toBe(true)
    expect(appearance.icons.value).toBe('solid')
  })
})

describe('contrast', () => {
  test('AA is the default, and the default stamps no attribute', () => {
    expect(DS_APPEARANCE_DEFAULTS.contrast).toBe('aa')

    const state = useAppearance().state.value

    expect(state.contrast).toBe('aa')
    expect(appearanceAttributes(state)['data-contrast']).toBeNull()
  })

  test('standard is stamped, since tokens.css keys the mock values on it', () => {
    const appearance = useAppearance()

    appearance.setContrast('standard')

    expect(appearanceAttributes(appearance.state.value)['data-contrast']).toBe('standard')
  })

  test('choosing AA again un-stamps the attribute', () => {
    const appearance = useAppearance()
    appearance.setContrast('standard')

    appearance.setContrast('aa')

    expect(appearanceAttributes(appearance.state.value)['data-contrast']).toBeNull()
  })
})
