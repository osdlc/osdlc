import { describe, expect, test } from 'vitest'
import { h, ref, watchEffect, type VNode } from 'vue'
import {
  claimPaneRegion,
  createPaneRegistry,
  createPaneToken,
  createPaneTitleRegistry,
  releasePaneRegion,
  setPaneTitle,
} from '../app/composables/usePaneRegistry'

/**
 * These tests exercise the registry mechanism directly with real Vue
 * reactivity (no DOM / no @vue/test-utils, which this package does not
 * depend on). They model how the two components use the registry:
 *
 *   - <PaneContent> mounting  → `registry[region] = () => <slot render fn>`
 *     (via `claimPaneRegion`)
 *   - <PaneContent> unmounting → `delete registry[region]` (via `releasePaneRegion`)
 *   - <PaneOutlet> rendering   → read `registry[region]` and invoke it
 *
 * A `watchEffect` stands in for the outlet's render effect: it reads the
 * reactive registry key AND (by invoking the stored fn) the page's local ref,
 * so it re-runs on either change — proving the same reactive graph the real
 * `<component :is>` outlet relies on.
 */
describe('pane content registry', () => {
  /** Render the current outlet content to a plain string, or a sentinel when empty. */
  function renderOutlet(fn: (() => unknown) | undefined): string {
    if (!fn) return '<empty>'
    return (fn() as VNode).children as string
  }

  test('content registered by a descendant is rendered by the outlet across the boundary', () => {
    const registry = createPaneRegistry()
    const seen: string[] = []

    // Outlet effect: nothing registered yet.
    const stop = watchEffect(
      () => {
        seen.push(renderOutlet(registry.aux))
      },
      { flush: 'sync' },
    )
    expect(seen.at(-1)).toBe('<empty>')

    // PaneContent mounts inside the page and fills the region.
    const label = ref('detail for node-2')
    registry.aux = () => h('div', label.value)

    // The outlet re-rendered and now shows the page's content.
    expect(seen.at(-1)).toBe('detail for node-2')

    stop()
  })

  test('outlet updates reactively from the page local state — no shared store', () => {
    const registry = createPaneRegistry()
    const seen: string[] = []

    // The registered fn closes over the page's own local ref only.
    const selected = ref('a')
    registry.aux = () => h('div', `showing ${selected.value}`)

    const stop = watchEffect(
      () => {
        seen.push(renderOutlet(registry.aux))
      },
      { flush: 'sync' },
    )
    expect(seen.at(-1)).toBe('showing a')

    // Page mutates its local state; the outlet reflects it with no plumbing.
    selected.value = 'b'
    expect(seen.at(-1)).toBe('showing b')

    stop()
  })

  test('unmounting the PaneContent clears the region', () => {
    const registry = createPaneRegistry()
    const seen: string[] = []

    registry.aux = () => h('div', 'live')
    const stop = watchEffect(
      () => {
        seen.push(renderOutlet(registry.aux))
      },
      { flush: 'sync' },
    )
    expect(seen.at(-1)).toBe('live')

    // PaneContent unmounts (navigation away).
    delete registry.aux
    expect(seen.at(-1)).toBe('<empty>')

    stop()
  })
})

/**
 * The ownership half of the same mechanism, exercised the way
 * `<PaneContent>` drives it.
 *
 * Vue mounts the incoming page component before unmounting the outgoing one,
 * so every navigation is A-mount → B-mount → A-unmount, in that order. These
 * model that sequence exactly; each `token` stands for one component instance.
 */
describe('pane region ownership across a navigation', () => {
  test('a successor keeps the region when the outgoing instance unmounts', () => {
    const registry = createPaneRegistry()
    const titles = createPaneTitleRegistry()
    const [a, b] = [createPaneToken(), createPaneToken()]

    claimPaneRegion(registry, titles, 'aux', a, () => h('div', 'A'), 'Notes')
    claimPaneRegion(registry, titles, 'aux', b, () => h('div', 'B'), 'Backlinks')
    releasePaneRegion(registry, titles, 'aux', a)

    expect((registry.aux!() as VNode).children).toBe('B')
    expect(titles.aux).toBe('Backlinks')
  })

  test('two views carrying the SAME title do not race-delete it', () => {
    // The regression: the title was compared by value, so A's unmount deleted
    // B's registration because the two strings matched. Every note is titled
    // by the same rail heading, which made this the common case rather than
    // the exotic one.
    const registry = createPaneRegistry()
    const titles = createPaneTitleRegistry()
    const [a, b] = [createPaneToken(), createPaneToken()]

    claimPaneRegion(registry, titles, 'aux', a, () => h('div', 'A'), 'Notes')
    claimPaneRegion(registry, titles, 'aux', b, () => h('div', 'B'), 'Notes')
    releasePaneRegion(registry, titles, 'aux', a)

    expect(titles.aux).toBe('Notes')
    expect((registry.aux!() as VNode).children).toBe('B')
  })

  test('a successor that declares no title clears its predecessor’s', () => {
    const registry = createPaneRegistry()
    const titles = createPaneTitleRegistry()
    const [a, b] = [createPaneToken(), createPaneToken()]

    claimPaneRegion(registry, titles, 'aux', a, () => h('div', 'A'), 'Notes')
    claimPaneRegion(registry, titles, 'aux', b, () => h('div', 'B'))
    releasePaneRegion(registry, titles, 'aux', a)

    expect(titles.aux).toBeUndefined()
  })

  test('retitling is ignored once the region has moved on', () => {
    // A's `title` prop can still change between B's mount and A's unmount —
    // a watcher firing on state the outgoing page is tearing down.
    const registry = createPaneRegistry()
    const titles = createPaneTitleRegistry()
    const [a, b] = [createPaneToken(), createPaneToken()]

    claimPaneRegion(registry, titles, 'aux', a, () => h('div', 'A'), 'Notes')
    claimPaneRegion(registry, titles, 'aux', b, () => h('div', 'B'), 'Backlinks')
    setPaneTitle(registry, titles, 'aux', a, 'Stale')

    expect(titles.aux).toBe('Backlinks')
  })

  test('the last owner out clears the region', () => {
    const registry = createPaneRegistry()
    const titles = createPaneTitleRegistry()
    const only = createPaneToken()

    claimPaneRegion(registry, titles, 'aux', only, () => h('div', 'A'), 'Notes')
    releasePaneRegion(registry, titles, 'aux', only)

    expect(registry.aux).toBeUndefined()
    expect(titles.aux).toBeUndefined()
  })
})
