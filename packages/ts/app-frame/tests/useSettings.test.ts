import { describe, expect, test } from 'vitest'
import { registerSettings, useSettings, useSettingsSections } from '../app/composables/useSettings'

// useSettings.ts is a module-scope reactive singleton (SPA-only, one store
// per app instance) — there's no reset hook, so tests
// share one accumulating registry across the whole file. Each test below
// uses ids unique to it (and asserts via `.find()`/subset checks rather than
// exact array length) to stay independent of registration order/count from
// other tests in this file.

describe('useSettings registry', () => {
  test('registerSettings adds a section, retrievable via useSettings()', () => {
    registerSettings({ id: 'alpha-section', title: 'Alpha' })
    const state = useSettings()
    expect(state.sections.some((s) => s.id === 'alpha-section')).toBe(true)
  })

  test('duplicate id is ignored (dedupe keeps the first) and does not throw', () => {
    registerSettings({ id: 'dup-section', title: 'First' })
    expect(() => registerSettings({ id: 'dup-section', title: 'Second' })).not.toThrow()
    const state = useSettings()
    const matches = state.sections.filter((s) => s.id === 'dup-section')
    expect(matches).toHaveLength(1)
    expect(matches[0]!.title).toBe('First')
  })

  test('accepts component-mode sections without error', () => {
    const FakeComponent = { render: () => null }
    expect(() =>
      registerSettings({ id: 'component-mode-section', title: 'Widget', component: FakeComponent }),
    ).not.toThrow()
    const state = useSettings()
    expect(state.sections.find((s) => s.id === 'component-mode-section')?.component).toBeDefined()
  })

  test('accepts namespace/schema-mode sections without error', () => {
    expect(() =>
      registerSettings({
        id: 'zod-mode-section',
        title: 'Preferences',
        namespace: 'prefs',
        schema: { shape: {} },
      }),
    ).not.toThrow()
    const state = useSettings()
    const section = state.sections.find((s) => s.id === 'zod-mode-section')
    expect(section?.namespace).toBe('prefs')
  })

  test('useSettingsSections() sorts by order (ascending), undefined order treated as 0', () => {
    registerSettings({ id: 'order-late', title: 'Late', order: 10 })
    registerSettings({ id: 'order-early', title: 'Early', order: -5 })
    registerSettings({ id: 'order-unset', title: 'Unset' })

    const sorted = useSettingsSections().value
    const early = sorted.findIndex((s) => s.id === 'order-early')
    const unset = sorted.findIndex((s) => s.id === 'order-unset')
    const late = sorted.findIndex((s) => s.id === 'order-late')

    expect(early).toBeGreaterThanOrEqual(0)
    expect(unset).toBeGreaterThanOrEqual(0)
    expect(late).toBeGreaterThanOrEqual(0)
    expect(early).toBeLessThan(unset)
    expect(unset).toBeLessThan(late)
  })

  test("useSettingsSections(hidden) leaves out a product's excluded ids and keeps the rest", () => {
    registerSettings({ id: 'hide-me', title: 'Hidden', order: 1 })
    registerSettings({ id: 'keep-me', title: 'Kept', order: 2 })

    const all = useSettingsSections().value.map((s) => s.id)
    expect(all).toContain('hide-me')

    const shown = useSettingsSections(() => ['hide-me', 'names-nothing']).value.map((s) => s.id)
    expect(shown).not.toContain('hide-me')
    expect(shown).toContain('keep-me')
    // The section is still registered; only the page's list drops it.
    expect(useSettings().sections.some((s) => s.id === 'hide-me')).toBe(true)
  })

  // Why the disposer matters: see registerSettings in
  // ../app/composables/useSettings.ts. the host's `/scope-lab` page calls it.
  test('registerSettings returns a disposer that removes the section', () => {
    const dispose = registerSettings({ id: 'disposable-section', title: 'Disposable' })
    expect(useSettings().sections.some((s) => s.id === 'disposable-section')).toBe(true)

    dispose()
    expect(useSettings().sections.some((s) => s.id === 'disposable-section')).toBe(false)

    // Idempotent: calling it twice must not remove somebody else's section.
    registerSettings({ id: 'bystander-section', title: 'Bystander' })
    dispose()
    expect(useSettings().sections.some((s) => s.id === 'bystander-section')).toBe(true)
  })

  test('a disposer never removes a LATER registration that reuses the id', () => {
    const dispose = registerSettings({ id: 'recycled-id', title: 'First tenant' })
    dispose()
    registerSettings({ id: 'recycled-id', title: 'Second tenant' })
    // A disposer that removed by id would take the second tenant out here.
    dispose()
    const matches = useSettings().sections.filter((s) => s.id === 'recycled-id')
    expect(matches).toHaveLength(1)
    expect(matches[0]!.title).toBe('Second tenant')
  })

  test('a refused duplicate returns an inert disposer, not one that removes the incumbent', () => {
    registerSettings({ id: 'incumbent-section', title: 'Incumbent' })
    const dispose = registerSettings({ id: 'incumbent-section', title: 'Impostor' })
    dispose()
    const matches = useSettings().sections.filter((s) => s.id === 'incumbent-section')
    expect(matches).toHaveLength(1)
    expect(matches[0]!.title).toBe('Incumbent')
  })

  // The ordering the Settings nav shows, and the one the extensibility proof
  // turns on: a section registered from outside the frame at order 25 lands
  // BETWEEN the frame's own Icons (20) and Effects (30). Asserted as a
  // sequence, not as a count — a count passes on a concatenation.
  test('a third-party order interleaves between two frame sections', () => {
    registerSettings({ id: 'frame-icons', title: 'Icons', order: 20 })
    registerSettings({ id: 'frame-effects', title: 'Effects', order: 30 })
    registerSettings({ id: 'app-lab', title: 'Lab section', order: 25 })

    const ids = useSettingsSections()
      .value.map((s) => s.id)
      .filter((id) => ['frame-icons', 'app-lab', 'frame-effects'].includes(id))
    expect(ids).toEqual(['frame-icons', 'app-lab', 'frame-effects'])
  })
})
