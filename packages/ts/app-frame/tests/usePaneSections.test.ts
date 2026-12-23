import { describe, expect, test } from 'vitest'
import { h, ref, watchEffect, type VNode } from 'vue'
import {
  claimPaneRegion,
  createPaneRegistry,
  createPaneTitleRegistry,
  createPaneToken,
} from '../app/composables/usePaneRegistry'
import {
  bindPaneSectionStore,
  claimPaneSection,
  createPaneSectionCollapse,
  createPaneSectionRegistry,
  createPaneSectionToken,
  isSectionCollapsed,
  releasePaneSection,
  sectionsOf,
  toggleSectionCollapsed,
  type PaneSectionCollapse,
  type PaneSectionEntry,
  type PaneSectionStore,
} from '../app/composables/usePaneSections'

/**
 * These exercise the section registry directly with real Vue reactivity (no
 * DOM / no @vue/test-utils, which this package does not depend on), modelling
 * the two components exactly:
 *
 *   - <PaneSection> mounting   → `claimPaneSection(...)`
 *   - <PaneSection> unmounting → `releasePaneSection(...)`
 *   - <PaneSectionStack>       → read `sectionsOf(...)` and invoke each render
 *
 * A `watchEffect` stands in for the stack's render effect.
 */

/** A section entry with the boilerplate filled in. */
function entry(id: string, order: number, body: string): PaneSectionEntry {
  return { id, title: id, order, render: () => h('div', body) }
}

/** What the stack would draw for `region`: `id:body` per expanded section. */
function drawn(
  registry: ReturnType<typeof createPaneSectionRegistry>,
  region: string,
  collapse?: PaneSectionCollapse,
): string[] {
  return sectionsOf(registry, region)
    .filter((section) => !collapse || !isSectionCollapsed(collapse, region, section.id))
    .map((section) => `${section.id}:${(section.render() as VNode).children as string}`)
}

describe('a region that stacks', () => {
  test('sections from two independent registrants are both present, in declared order', () => {
    const registry = createPaneSectionRegistry()
    const seen: string[][] = []
    const stop = watchEffect(() => seen.push(drawn(registry, 'secondary')), { flush: 'sync' })
    expect(seen.at(-1)).toEqual([])

    // The host's browse column registers late and sorts first anyway: order is
    // declared, not arrival.
    claimPaneSection(registry, 'secondary', createPaneSectionToken(), entry('tree', 10, 'rows'))
    claimPaneSection(registry, 'secondary', createPaneSectionToken(), entry('browse', 5, 'files'))

    expect(seen.at(-1)).toEqual(['browse:files', 'tree:rows'])
    stop()
  })

  test('a section stays reactive to the registrant’s own local state', () => {
    const registry = createPaneSectionRegistry()
    const selected = ref('a')
    claimPaneSection(registry, 'secondary', createPaneSectionToken(), {
      id: 'tree',
      title: 'Tree',
      order: 0,
      render: () => h('div', `showing ${selected.value}`),
    })

    const seen: string[][] = []
    const stop = watchEffect(() => seen.push(drawn(registry, 'secondary')), { flush: 'sync' })
    expect(seen.at(-1)).toEqual(['tree:showing a'])

    selected.value = 'b'
    expect(seen.at(-1)).toEqual(['tree:showing b'])
    stop()
  })

  test('the last section out clears the region', () => {
    const registry = createPaneSectionRegistry()
    const token = createPaneSectionToken()
    claimPaneSection(registry, 'secondary', token, entry('tree', 0, 'rows'))
    releasePaneSection(registry, 'secondary', 'tree', token)

    expect(sectionsOf(registry, 'secondary')).toEqual([])
    expect(registry.secondary).toBeUndefined()
  })

  test('releasing a section another registrant owns does nothing', () => {
    const registry = createPaneSectionRegistry()
    const mine = createPaneSectionToken()
    claimPaneSection(registry, 'secondary', createPaneSectionToken(), entry('tree', 0, 'rows'))
    releasePaneSection(registry, 'secondary', 'tree', mine)

    expect(drawn(registry, 'secondary')).toEqual(['tree:rows'])
  })
})

/**
 * The ownership half, driven the way `<PaneSection>` drives it. Vue mounts the
 * incoming page before unmounting the outgoing one, so every navigation is
 * A-mount → B-mount → A-unmount. Two agent-manager pages register the SAME
 * section id, which is exactly the case a value comparison cannot tell apart.
 */
describe('section ownership across a navigation', () => {
  test('a successor keeps the section when the outgoing instance unmounts', () => {
    const registry = createPaneSectionRegistry()
    const [a, b] = [createPaneSectionToken(), createPaneSectionToken()]

    claimPaneSection(registry, 'secondary', a, entry('rail', 0, 'A'))
    claimPaneSection(registry, 'secondary', b, entry('rail', 0, 'B'))
    releasePaneSection(registry, 'secondary', 'rail', a)

    expect(drawn(registry, 'secondary')).toEqual(['rail:B'])
  })

  test('re-registering one id replaces its entry rather than doubling it', () => {
    const registry = createPaneSectionRegistry()
    const token = createPaneSectionToken()

    claimPaneSection(registry, 'secondary', token, entry('rail', 0, 'first'))
    claimPaneSection(registry, 'secondary', token, entry('rail', 0, 'second'))

    expect(drawn(registry, 'secondary')).toEqual(['rail:second'])
  })
})

describe('per-section collapse', () => {
  test('collapsing one section leaves the other’s state untouched', () => {
    const registry = createPaneSectionRegistry()
    const collapse = createPaneSectionCollapse()
    claimPaneSection(registry, 'secondary', createPaneSectionToken(), entry('tree', 10, 'rows'))
    claimPaneSection(registry, 'secondary', createPaneSectionToken(), entry('browse', 20, 'files'))

    const seen: string[][] = []
    const stop = watchEffect(() => seen.push(drawn(registry, 'secondary', collapse)), {
      flush: 'sync',
    })
    expect(seen.at(-1)).toEqual(['tree:rows', 'browse:files'])

    toggleSectionCollapsed(collapse, 'secondary', 'browse')
    expect(seen.at(-1)).toEqual(['tree:rows'])
    expect(isSectionCollapsed(collapse, 'secondary', 'tree')).toBe(false)

    toggleSectionCollapsed(collapse, 'secondary', 'browse')
    expect(seen.at(-1)).toEqual(['tree:rows', 'browse:files'])
    stop()
  })

  test('a section id in one region says nothing about the same id in another', () => {
    const collapse = createPaneSectionCollapse()
    toggleSectionCollapsed(collapse, 'secondary', 'tree')

    expect(isSectionCollapsed(collapse, 'secondary', 'tree')).toBe(true)
    expect(isSectionCollapsed(collapse, 'aux', 'tree')).toBe(false)
  })

  test('collapsed state survives a reload through the store', () => {
    // One store, two sessions: the second reads what the first wrote.
    let saved: PaneSectionCollapse | null = null
    const store: PaneSectionStore = {
      get: () => saved,
      set: (value) => {
        saved = value
      },
    }

    const first = createPaneSectionCollapse(store.get())
    const stop = bindPaneSectionStore(first, store)
    toggleSectionCollapsed(first, 'secondary', 'browse')
    stop()

    const second = createPaneSectionCollapse(store.get())
    expect(isSectionCollapsed(second, 'secondary', 'browse')).toBe(true)
    expect(isSectionCollapsed(second, 'secondary', 'tree')).toBe(false)
  })

  test('the store is handed a snapshot, not the live map', () => {
    let saved: PaneSectionCollapse | null = null
    const store: PaneSectionStore = {
      get: () => null,
      set: (value) => {
        saved = value
      },
    }
    const collapse = createPaneSectionCollapse()
    const stop = bindPaneSectionStore(collapse, store)

    toggleSectionCollapsed(collapse, 'secondary', 'browse')
    const written = saved
    toggleSectionCollapsed(collapse, 'secondary', 'browse')

    // The first write still reads as it did when it was made.
    expect(written!.secondary!.browse).toBe(true)
    stop()
  })
})

/**
 * The two registries are independent mechanisms over the same region
 * names. Stacking `secondary` must not disturb `usePaneRegistry`'s
 * one-filler-per-region contract, which is what `main` and `aux` still run on.
 */
describe('the single-filler contract is untouched', () => {
  test('registering sections leaves the content registry empty', () => {
    const content = createPaneRegistry()
    const titles = createPaneTitleRegistry()
    const sections = createPaneSectionRegistry()

    claimPaneSection(sections, 'secondary', createPaneSectionToken(), entry('tree', 0, 'rows'))
    claimPaneSection(sections, 'secondary', createPaneSectionToken(), entry('browse', 1, 'files'))

    expect(content.secondary).toBeUndefined()
    expect(content.main).toBeUndefined()
    expect(content.aux).toBeUndefined()
    expect(titles.secondary).toBeUndefined()
  })

  test('a region still holds exactly one content filler while it stacks sections', () => {
    const content = createPaneRegistry()
    const titles = createPaneTitleRegistry()
    const sections = createPaneSectionRegistry()

    claimPaneRegion(content, titles, 'aux', createPaneToken(), () => h('div', 'first'), 'Details')
    claimPaneRegion(content, titles, 'aux', createPaneToken(), () => h('div', 'second'), 'Details')
    claimPaneSection(sections, 'aux', createPaneSectionToken(), entry('a', 0, 'A'))
    claimPaneSection(sections, 'aux', createPaneSectionToken(), entry('b', 1, 'B'))

    // One filler, the newest — a second claim REPLACED the first, it did not
    // stack beside it.
    expect((content.aux!() as VNode).children).toBe('second')
    expect(sectionsOf(sections, 'aux')).toHaveLength(2)
  })

  test('clearing every section leaves the content filler alone', () => {
    const content = createPaneRegistry()
    const titles = createPaneTitleRegistry()
    const sections = createPaneSectionRegistry()
    const token = createPaneSectionToken()

    claimPaneRegion(content, titles, 'secondary', createPaneToken(), () => h('div', 'page'))
    claimPaneSection(sections, 'secondary', token, entry('tree', 0, 'rows'))
    releasePaneSection(sections, 'secondary', 'tree', token)

    expect((content.secondary!() as VNode).children).toBe('page')
  })
})
