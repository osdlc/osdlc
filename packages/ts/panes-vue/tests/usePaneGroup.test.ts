import { describe, expect, test } from 'vitest'
import { createPaneGroup, type PaneConfig, type PaneGroupController } from '../src/usePaneGroup.ts'
import { defineComponent, h, nextTick, ref, watchEffect } from 'vue'
import {
  createPaneIndicatorPreference,
  type PaneIndicatorPreference,
} from '../src/paneIndicators.ts'
import PaneGroup from '../src/PaneGroup.vue'
import { mountHeadless, type StubNode } from '../src/testing/headlessRenderer.ts'

const PANES: PaneConfig[] = [
  {
    id: 'secondary',
    mode: 'resizable',
    width: 250,
    minWidth: 200,
    collapsible: true,
    title: 'Nav',
  },
  { id: 'main', mode: 'flex', minWidth: 360 },
  { id: 'aux', mode: 'resizable', width: 300, minWidth: 200, collapsible: true, side: 'end' },
]

describe('indicator precedence on the controller', () => {
  test('defaults to the package default with no configuration at all', () => {
    const ctl = createPaneGroup(PANES)
    expect(ctl.indicatorStyleOf('secondary')).toBe('spine')
    expect(ctl.collapsedWidthOf('secondary')).toBe(13)
  })

  test('the app-configuration layer applies to every pane', () => {
    const ctl = createPaneGroup(PANES, { indicatorDefault: 'tab' })
    expect(ctl.indicatorStyleOf('secondary')).toBe('tab')
    expect(ctl.indicatorStyleOf('aux')).toBe('tab')
  })

  test('per-pane app config outranks the group-wide app default', () => {
    const ctl = createPaneGroup([{ ...PANES[0]!, indicator: 'peek' }, PANES[1]!, PANES[2]!], {
      indicatorDefault: 'tab',
    })
    expect(ctl.indicatorStyleOf('secondary')).toBe('peek')
    expect(ctl.indicatorStyleOf('aux')).toBe('tab')
  })

  test('the user default outranks app configuration', () => {
    const ctl = createPaneGroup([{ ...PANES[0]!, indicator: 'peek' }, PANES[1]!, PANES[2]!], {
      indicatorDefault: 'tab',
    })
    ctl.setIndicatorDefault('rail')
    expect(ctl.indicatorStyleOf('secondary')).toBe('rail')
    expect(ctl.indicatorStyleOf('aux')).toBe('rail')
  })

  test('a per-pane override survives a change to the global default', () => {
    const ctl = createPaneGroup(PANES)
    ctl.setIndicatorOverride('aux', 'peek')
    expect(ctl.indicatorStyleOf('aux')).toBe('peek')

    ctl.setIndicatorDefault('tab')
    // Every non-overridden pane follows the new default...
    expect(ctl.indicatorStyleOf('secondary')).toBe('tab')
    // ...and the overridden one does not.
    expect(ctl.indicatorStyleOf('aux')).toBe('peek')
    expect(ctl.collapsedWidthOf('aux')).toBe(8)
  })

  test('clearing an override hands the pane back to the default', () => {
    const ctl = createPaneGroup(PANES)
    ctl.setIndicatorDefault('tab')
    ctl.setIndicatorOverride('aux', 'peek')
    expect(ctl.inheritedIndicatorStyleOf('aux')).toBe('tab')

    ctl.clearIndicatorOverride('aux')
    expect(ctl.indicatorStyleOf('aux')).toBe('tab')
    expect(ctl.indicatorPreference.overrides).toEqual({})
  })

  test('the { default, overrides } state is exactly the persisted shape', () => {
    const preference = createPaneIndicatorPreference()
    const ctl = createPaneGroup(PANES, { indicatorPreference: preference })

    ctl.setIndicatorDefault('tab')
    ctl.setIndicatorOverride('aux', 'peek')

    // The caller's object IS the store — a host can persist it directly and
    // hand the same shape back on the next boot.
    expect(preference).toEqual({ default: 'tab', overrides: { aux: 'peek' } })

    const restored = createPaneGroup(PANES, {
      indicatorPreference: createPaneIndicatorPreference(),
    })
    Object.assign(restored.indicatorPreference, { default: 'tab', overrides: { aux: 'peek' } })
    expect(restored.indicatorStyleOf('aux')).toBe('peek')
    expect(restored.indicatorStyleOf('secondary')).toBe('tab')
  })
})

describe('indicator registration', () => {
  test('an app-registered style resolves and sizes like a built-in', () => {
    const ctl = createPaneGroup(PANES, {
      indicators: [{ id: 'bar', label: 'Bar', width: 30 }],
      indicatorDefault: 'bar',
    })
    expect(ctl.indicatorStyleOf('secondary')).toBe('bar')
    expect(ctl.collapsedWidthOf('secondary')).toBe(30)
    expect(ctl.indicators.list().map((d) => d.id)).toEqual(['spine', 'tab', 'peek', 'rail', 'bar'])
  })

  test('registerIndicator works after construction', () => {
    const ctl = createPaneGroup(PANES)
    ctl.registerIndicator({ id: 'bar', label: 'Bar', width: 30 })
    ctl.setIndicatorOverride('secondary', 'bar')
    expect(ctl.collapsedWidthOf('secondary')).toBe(30)
  })

  test('the built-ins can be replaced wholesale', () => {
    const ctl = createPaneGroup(PANES, {
      indicators: [{ id: 'bar', label: 'Bar', width: 30 }],
      replaceBuiltInIndicators: true,
    })
    expect(ctl.indicators.list().map((d) => d.id)).toEqual(['bar'])
    // Nothing in the chain is registered, so the package default id stands even
    // though it has no definition — resolveIndicator still returns a usable one.
    expect(ctl.resolveIndicator('secondary').id).toBe('spine')
  })

  test('an override naming an unregistered style degrades to the next layer', () => {
    const ctl = createPaneGroup(PANES, { indicatorDefault: 'tab' })
    ctl.setIndicatorOverride('aux', 'from-an-older-build')
    expect(ctl.indicatorStyleOf('aux')).toBe('tab')
  })
})

describe('collapsed and expanded widths', () => {
  test('an explicit collapsedWidth outranks the indicator style', () => {
    const ctl = createPaneGroup([{ ...PANES[0]!, collapsedWidth: 46 }, PANES[1]!, PANES[2]!])
    ctl.setIndicatorDefault('tab')
    expect(ctl.collapsedWidthOf('secondary')).toBe(46)
    expect(ctl.collapsedWidthOf('aux')).toBe(21)
  })

  test('the rail style honours the pane railWidth, defaulting to 44', () => {
    const ctl = createPaneGroup([{ ...PANES[0]!, railWidth: 60 }, PANES[1]!, PANES[2]!], {
      indicatorDefault: 'rail',
    })
    expect(ctl.collapsedWidthOf('secondary')).toBe(60)
    expect(ctl.collapsedWidthOf('aux')).toBe(44)
  })

  test('expandedWidthOf reports the width children stay laid out at', () => {
    const ctl = createPaneGroup(PANES)
    ctl.containerWidth.value = 1400
    expect(ctl.expandedWidthOf('secondary')).toBe(250)
    ctl.resize('secondary', 420)
    expect(ctl.expandedWidthOf('secondary')).toBe(420)
    // Collapsing does not lose it — the body keeps that min-width mid-slide.
    ctl.collapse('secondary')
    expect(ctl.expandedWidthOf('secondary')).toBe(420)
    expect(ctl.expandedWidthOf('main')).toBe(360)
  })

  test('constraints account for the collapsed width the indicator chose', () => {
    const ctl = createPaneGroup(PANES)
    ctl.containerWidth.value = 800
    ctl.collapse('aux')
    ctl.enforceConstraints()
    // main(360), aux collapsed to a 13px spine and one 5px divider leave 422
    // for secondary.
    expect(ctl.state.secondary!.width).toBeLessThanOrEqual(800 - 360 - 13)
    expect(ctl.state.secondary!.width).toBeGreaterThanOrEqual(200)
  })
})

describe('peek state', () => {
  test('is exclusive, and clears when the pane docks', () => {
    const ctl = createPaneGroup(PANES)
    ctl.collapse('aux')
    ctl.setPeeking('aux')
    expect(ctl.peeking.value).toBe('aux')

    ctl.expand('aux')
    expect(ctl.peeking.value).toBeNull()
  })

  test('an open or hidden pane has nothing to peek, so setPeeking leaves the slot as it is', () => {
    const ctl = createPaneGroup(PANES)
    ctl.collapse('aux')
    ctl.setPeeking('secondary')
    expect(ctl.peeking.value).toBeNull()

    ctl.setPeeking('aux')
    ctl.setPeeking('secondary')
    expect(ctl.peeking.value).toBe('aux')

    ctl.hide('aux')
    ctl.setPeeking('aux')
    expect(ctl.peeking.value).toBeNull()
  })

  test('clears when an indicator style changes under it', () => {
    const ctl = createPaneGroup(PANES)
    ctl.collapse('aux')
    ctl.setPeeking('aux')
    ctl.setIndicatorDefault('tab')
    expect(ctl.peeking.value).toBeNull()

    ctl.setPeeking('aux')
    ctl.setIndicatorOverride('aux', 'peek')
    expect(ctl.peeking.value).toBeNull()
  })
})

describe('existing behaviour is unchanged', () => {
  test('collapse/expand/toggle/focus and resize clamping still work', () => {
    const ctl = createPaneGroup(PANES)
    ctl.containerWidth.value = 1400

    ctl.toggle('secondary')
    expect(ctl.state.secondary!.collapsed).toBe(true)
    expect(ctl.state.secondary!.focused).toBe(true)

    ctl.toggle('secondary')
    expect(ctl.state.secondary!.collapsed).toBe(false)
    expect(ctl.state.secondary!.width).toBe(250)

    ctl.resize('secondary', 50)
    expect(ctl.state.secondary!.width).toBe(200)

    ctl.focus('main')
    expect(ctl.state.main!.focused).toBe(true)
    expect(ctl.state.secondary!.focused).toBe(false)

    // Non-collapsible panes still refuse to collapse.
    ctl.collapse('main')
    expect(ctl.state.main!.collapsed).toBe(false)
  })
})

describe('constraint reservations match what is rendered', () => {
  test('a collapsed flex pane reserves its collapsed width, not its minWidth', () => {
    const ctl = createPaneGroup([
      { id: 'secondary', mode: 'resizable', width: 320, minWidth: 200, collapsible: true },
      { id: 'main', mode: 'flex', minWidth: 320, collapsible: true, collapsed: true },
      { id: 'aux', mode: 'resizable', width: 300, minWidth: 200, collapsible: true },
    ])
    ctl.containerWidth.value = 700
    ctl.enforceConstraints()

    // main is collapsed to a 13px spine, so 320 + 13 + 300 = 633 fits in 700
    // and neither resizable pane needs clamping.
    expect(ctl.state.secondary!.width).toBe(320)
    expect(ctl.state.aux!.width).toBe(300)
  })

  test('a fixed pane with no width is reserved at the width it renders', () => {
    const ctl = createPaneGroup([
      { id: 'r', mode: 'fixed' },
      { id: 's', mode: 'resizable', width: 600, minWidth: 200 },
      { id: 'm', mode: 'flex', minWidth: 320 },
    ])
    // The rendered row is r(200) + divider(5) + s + divider(5) + m(>=320).
    expect(ctl.expandedWidthOf('r')).toBe(200)

    ctl.containerWidth.value = 1000
    ctl.enforceConstraints()
    expect(ctl.state.s!.width).toBe(1000 - 200 - 320 - 2 * 5)
  })
})

describe('the overflow clamp only shrinks', () => {
  test('a pane at its minimum stays there while the pane with room above its minimum shrinks', () => {
    const ctl = createPaneGroup([
      { id: 'a', mode: 'resizable', width: 100, minWidth: 100 },
      { id: 'b', mode: 'resizable', width: 900, minWidth: 100 },
    ])
    // 100 + 900 + one 5px divider = 1005 fits exactly; shrink by 50.
    ctl.containerWidth.value = 955
    ctl.enforceConstraints()
    expect(ctl.state.a!.width).toBe(100)
    expect(ctl.state.b!.width).toBe(850)
  })
})

describe('an injected indicator preference stays reactive', () => {
  test('a plain-object preference still drives reactive reads', () => {
    const preference = { default: null, overrides: {} } as PaneIndicatorPreference
    const ctl = createPaneGroup(PANES, { indicatorPreference: preference })

    // What a template would re-render on: the last value the effect observed.
    const seen: string[] = []
    const latest = () => seen.at(-1)
    const stop = watchEffect(() => void seen.push(ctl.indicatorStyleOf('aux')), { flush: 'sync' })
    expect(latest()).toBe('spine')

    ctl.setIndicatorOverride('aux', 'tab')
    expect(latest()).toBe('tab')

    ctl.clearIndicatorOverride('aux')
    expect(latest()).toBe('spine')

    ctl.setIndicatorDefault('peek')
    expect(latest()).toBe('peek')
    stop()

    // The caller's object is still the store — writes land on it, not a copy.
    expect(preference).toEqual({ default: 'peek', overrides: {} })
  })
})

describe('reservations follow the render rule, not the raw collapsed flag', () => {
  // The render rule these pin down: see isCollapsed in src/usePaneGroup.ts.
  test('a non-collapsible flex pane marked collapsed still reserves its minWidth', () => {
    const ctl = createPaneGroup([
      { id: 's', mode: 'resizable', width: 600, minWidth: 200 },
      { id: 'ghost', mode: 'flex', minWidth: 320, collapsed: true },
    ])
    ctl.containerWidth.value = 700
    ctl.enforceConstraints()

    // ghost renders at 320 and no divider shows beside it, so s gets 380.
    expect(ctl.state.s!.width).toBe(380)
  })

  test('a non-collapsible resizable pane marked collapsed is still clamped', () => {
    const ctl = createPaneGroup([
      { id: 'a', mode: 'resizable', width: 600, minWidth: 200, collapsed: true },
      { id: 'm', mode: 'flex', minWidth: 320 },
    ])
    ctl.containerWidth.value = 700
    ctl.enforceConstraints()

    expect(ctl.state.a!.width).toBe(380)
  })
})

describe('the package barrel', () => {
  // PaneConfig.width's doc points a consumer at DEFAULT_FIXED_WIDTH, so
  // `@osdlc/panes-vue` — whose `exports` entry is src/index.ts — has to hand it
  // over rather than leaving it importable only by deep path.
  test('re-exports DEFAULT_FIXED_WIDTH, and it is the width a fixed pane defaults to', async () => {
    const { DEFAULT_FIXED_WIDTH } = await import('../src/index.ts')
    expect(DEFAULT_FIXED_WIDTH).toBe(200)

    const ctl = createPaneGroup([{ id: 'r', mode: 'fixed' }])
    expect(ctl.expandedWidthOf('r')).toBe(DEFAULT_FIXED_WIDTH)
  })
})

// The `hidden` pane state claims zero width and renders neither
// the pane nor its collapsed slot.
describe('the hidden pane state', () => {
  test('reserves no space at all — distinct from collapse, which still reserves its indicator width', () => {
    const layout: PaneConfig[] = [
      { id: 'scope', mode: 'fixed', width: 258 },
      { id: 'secondary', mode: 'resizable', width: 600, minWidth: 200 },
      { id: 'main', mode: 'flex', minWidth: 200 },
    ]

    const visible = createPaneGroup(layout.map((p) => ({ ...p })))
    visible.containerWidth.value = 700
    visible.enforceConstraints()
    // 700 - 258(scope) - 200(main min) - 2*5(dividers) = 232 available, so
    // `secondary` is squeezed to 232 rather than its requested 600.
    expect(visible.state.secondary!.width).toBe(232)

    const hidden = createPaneGroup(layout.map((p) => ({ ...p })))
    hidden.hide('scope')
    expect(hidden.state.scope!.hidden).toBe(true)
    hidden.containerWidth.value = 700
    hidden.enforceConstraints()
    // `scope` reserves nothing and its divider does not render either:
    // 700 - 200(main min) - 1*5(one remaining divider) = 495.
    expect(hidden.state.secondary!.width).toBe(495)

    // A collapsed (not hidden) `scope` still reserves its indicator strip —
    // the distinction the state exists to draw.
    const collapsed = createPaneGroup(
      layout.map((p) =>
        p.id === 'scope' ? { ...p, collapsible: true, collapsed: true } : { ...p },
      ),
    )
    collapsed.containerWidth.value = 700
    collapsed.enforceConstraints()
    // 700 - 13(scope's spine) - 200(main min) - 1*5(divider — a collapsed
    // pane drops its own adjacent divider too) = 482.
    expect(collapsed.state.secondary!.width).toBe(482)
  })

  test('hiding a middle pane leaves a divider between the two panes that become adjacent', () => {
    const ctl = createPaneGroup([
      { id: 'scope', mode: 'resizable', width: 900, minWidth: 220 },
      { id: 'secondary', mode: 'resizable', width: 300, minWidth: 200 },
      { id: 'main', mode: 'flex', minWidth: 360 },
    ])
    ctl.hide('secondary')
    ctl.containerWidth.value = 1000
    ctl.enforceConstraints()
    // As if `secondary` were not in `order`: scope | main with one divider.
    // 1000 - 360(main min) - 1*5(divider) = 635.
    expect(ctl.state.scope!.width).toBe(635)
  })

  test('show() restores exactly what hide() left — collapsed/width untouched throughout', () => {
    const ctl = createPaneGroup([
      { id: 'scope', mode: 'resizable', width: 258, minWidth: 200, collapsible: true },
      { id: 'main', mode: 'flex', minWidth: 320 },
    ])
    ctl.containerWidth.value = 1400
    ctl.collapse('scope')
    expect(ctl.state.scope!.collapsed).toBe(true)

    ctl.hide('scope')
    expect(ctl.state.scope).toMatchObject({ hidden: true, collapsed: true, width: 258 })

    ctl.show('scope')
    expect(ctl.state.scope).toMatchObject({ hidden: false, collapsed: true, width: 258 })
  })
})

/** Depth-first search for the first stub node carrying `attr` (optionally `=== value`). */
function findByAttr(root: StubNode, attr: string, value?: string): StubNode | undefined {
  if (attr in root.props && (value === undefined || root.props[attr] === value)) return root
  for (const child of root.children) {
    const found = findByAttr(child, attr, value)
    if (found) return found
  }
  return undefined
}

describe('a hidden pane in a mounted <PaneGroup>', () => {
  test('renders neither the pane nor its collapsed slot, and unhiding brings both back', async () => {
    const panes: PaneConfig[] = [
      { id: 'scope', mode: 'fixed', width: 258, collapsible: true, collapsedWidth: 56 },
      { id: 'main', mode: 'flex', minWidth: 360 },
    ]
    const groupRef = ref<{ controller: PaneGroupController } | null>(null)
    const Root = defineComponent({
      setup() {
        return () =>
          h(
            PaneGroup as unknown as Parameters<typeof h>[0],
            { panes, ref: groupRef },
            {
              scope: () => h('div', { 'data-scope-body': '' }),
              'scope-collapsed': () => h('div', { 'data-scope-rail': '' }),
              main: () => h('div', {}),
            },
          )
      },
    })

    // <PaneGroup> measures itself with a ResizeObserver on mount; the headless
    // stub tree has no DOM and so no such global. Only `observe`/`disconnect`
    // are ever called — this test asserts DOM presence, not measured widths.
    const realResizeObserver = globalThis.ResizeObserver
    class StubResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver

    const { app, root } = mountHeadless(Root)
    await nextTick()
    const ctl = groupRef.value!.controller

    expect(findByAttr(root, 'data-pane', 'scope'), 'the pane renders while visible').toBeDefined()
    expect(findByAttr(root, 'data-scope-body'), 'its content renders too').toBeDefined()

    ctl.hide('scope')
    await nextTick()

    expect(findByAttr(root, 'data-pane', 'scope'), 'no [data-pane="scope"] node remains').toBe(
      undefined,
    )
    expect(findByAttr(root, 'data-scope-body'), 'the pane body is gone').toBe(undefined)
    expect(findByAttr(root, 'data-scope-rail'), 'the collapsed slot is gone too').toBe(undefined)
    // `main` — the untouched neighbour — is still there throughout.
    expect(findByAttr(root, 'data-pane', 'main')).toBeDefined()

    ctl.show('scope')
    await nextTick()
    expect(findByAttr(root, 'data-pane', 'scope'), 'show() brings the pane back').toBeDefined()
    expect(findByAttr(root, 'data-scope-body')).toBeDefined()

    app.unmount()
    globalThis.ResizeObserver = realResizeObserver
  })
})

describe('an indicator style changed outside the setters', () => {
  // a collapsed as a 21px tab + b 370 + one 5px divider + main 200 = 596 of 600.
  // As a 44px rail the row needs 619, so b must give up 19.
  const panes = (): PaneConfig[] => [
    {
      id: 'a',
      mode: 'resizable',
      width: 250,
      collapsible: true,
      collapsed: true,
      indicator: 'tab',
    },
    { id: 'b', mode: 'resizable', width: 370, minWidth: 200 },
    { id: 'main', mode: 'flex', minWidth: 200 },
  ]

  test('a write to an injected preference re-fits the row and closes the peek', () => {
    const preference = createPaneIndicatorPreference()
    const ctl = createPaneGroup(panes(), { indicatorPreference: preference })
    ctl.containerWidth.value = 600
    ctl.enforceConstraints()
    expect(ctl.state.b!.width).toBe(370)
    ctl.setPeeking('a')

    preference.default = 'rail'
    expect(ctl.collapsedWidthOf('a')).toBe(44)
    expect(ctl.state.b!.width).toBe(351)
    expect(ctl.peeking.value).toBeNull()
  })

  test('registering a style that changes a collapsed width re-fits the row', () => {
    const ctl = createPaneGroup(panes())
    ctl.containerWidth.value = 600
    ctl.enforceConstraints()
    ctl.setPeeking('a')

    // Re-registering 'tab' wider changes a's collapsed width with no setter call.
    ctl.registerIndicator({ id: 'tab', label: 'Tab', width: 44 })
    expect(ctl.state.b!.width).toBe(351)
    expect(ctl.peeking.value).toBeNull()
  })
})

describe('toggle on a hidden pane', () => {
  test('leaves its collapse state and the focus where they were', () => {
    const ctl = createPaneGroup([
      { id: 'scope', mode: 'resizable', width: 250, collapsible: true },
      { id: 'main', mode: 'flex', minWidth: 360 },
      { id: 'aux', mode: 'resizable', width: 300, collapsible: true },
    ])
    ctl.containerWidth.value = 1400
    ctl.focus('main')
    ctl.hide('aux')

    ctl.toggle('aux')
    expect(ctl.state.aux!.collapsed).toBe(false)
    expect(ctl.state.aux!.focused).toBe(false)
    expect(ctl.state.main!.focused).toBe(true)

    ctl.focus('aux')
    expect(ctl.state.aux!.focused).toBe(false)
    expect(ctl.state.main!.focused).toBe(true)
  })
})

describe('the overflow clamp only shrinks', () => {
  test('a container shrink takes space from panes in proportion to what they have above their minimum', () => {
    const ctl = createPaneGroup(PANES.map((p) => ({ ...p })))
    ctl.containerWidth.value = 1180
    ctl.resize('secondary', 210)
    ctl.resize('aux', 600)
    expect([ctl.state.secondary!.width, ctl.state.aux!.width]).toEqual([210, 600])

    // 1100 leaves 730 for the two: 80 must go, nearly all of it from aux.
    ctl.containerWidth.value = 1100
    ctl.enforceConstraints()
    const { secondary, aux } = ctl.state
    expect(secondary!.width).toBeLessThanOrEqual(210)
    expect(aux!.width).toBeLessThanOrEqual(600)
    expect(secondary!.width + aux!.width).toBeLessThanOrEqual(730)
    expect(secondary!.width + aux!.width).toBeGreaterThanOrEqual(728)
  })

  test('a pane at its minimum stays there', () => {
    const ctl = createPaneGroup([
      { id: 'big', mode: 'resizable', width: 1000, minWidth: 900 },
      { id: 'small', mode: 'resizable', width: 100, minWidth: 100 },
    ])
    ctl.containerWidth.value = 1105
    ctl.enforceConstraints()
    ctl.containerWidth.value = 1055
    ctl.enforceConstraints()
    expect(ctl.state.small!.width).toBe(100)
    expect(ctl.state.big!.width).toBe(950)
  })
})

describe('space the clamp took comes back', () => {
  test('opening and closing a pane leaves its neighbour as it was', () => {
    const ctl = createPaneGroup([
      { id: 'a', mode: 'resizable', width: 500, minWidth: 120, collapsible: true },
      { id: 'm', mode: 'flex', minWidth: 200 },
      { id: 'aux', mode: 'resizable', width: 600, collapsible: true, collapsed: true },
    ])
    ctl.containerWidth.value = 1000
    ctl.enforceConstraints()
    expect(ctl.state.a!.width).toBe(500)

    for (let round = 0; round < 3; round++) {
      ctl.toggle('aux')
      expect(ctl.state.a!.width).toBeLessThan(500)
      ctl.toggle('aux')
      expect(ctl.state.a!.width).toBe(500)
    }
  })

  test('resizes that fit together land the same in either order', () => {
    const panes = (): PaneConfig[] => [
      { id: 'a', mode: 'resizable', width: 300 },
      { id: 'm', mode: 'flex', minWidth: 200 },
      { id: 'b', mode: 'resizable', width: 300 },
    ]
    const forward = createPaneGroup(panes())
    forward.containerWidth.value = 1000
    forward.resize('a', 600)
    forward.resize('b', 150)

    const reverse = createPaneGroup(panes())
    reverse.containerWidth.value = 1000
    reverse.resize('b', 150)
    reverse.resize('a', 600)

    for (const ctl of [forward, reverse]) {
      expect([ctl.state.a!.width, ctl.state.b!.width]).toEqual([600, 150])
    }
  })

  test('a container that shrinks and grows back restores the widths', () => {
    const ctl = createPaneGroup(PANES.map((p) => ({ ...p })))
    ctl.containerWidth.value = 1400
    ctl.enforceConstraints()
    ctl.containerWidth.value = 900
    ctl.enforceConstraints()
    expect(ctl.state.secondary!.width + ctl.state.aux!.width).toBeLessThan(550)
    ctl.containerWidth.value = 1400
    ctl.enforceConstraints()
    expect([ctl.state.secondary!.width, ctl.state.aux!.width]).toEqual([250, 300])
  })
})

describe('a hidden middle pane in a mounted <PaneGroup>', () => {
  test('its now-adjacent neighbours keep a divider between them', async () => {
    const panes: PaneConfig[] = [
      { id: 'scope', mode: 'resizable', width: 300, minWidth: 220 },
      { id: 'secondary', mode: 'resizable', width: 300, minWidth: 200 },
      { id: 'main', mode: 'flex', minWidth: 360 },
    ]
    const groupRef = ref<{ controller: PaneGroupController } | null>(null)
    const Root = defineComponent({
      setup() {
        return () =>
          h(
            PaneGroup as unknown as Parameters<typeof h>[0],
            { panes, ref: groupRef },
            { scope: () => h('div'), secondary: () => h('div'), main: () => h('div') },
          )
      },
    })
    const realResizeObserver = globalThis.ResizeObserver
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver

    const { app, root } = mountHeadless(Root)
    await nextTick()
    const ctl = groupRef.value!.controller
    const dividers = () => countByClass(root, 'pane-divider')
    expect(dividers()).toBe(2)

    ctl.hide('secondary')
    await nextTick()
    expect(dividers(), 'one divider between scope and main').toBe(1)

    app.unmount()
    globalThis.ResizeObserver = realResizeObserver
  })
})

function countByClass(node: StubNode, cls: string): number {
  const own = String(node.props.class ?? '')
    .split(' ')
    .includes(cls)
    ? 1
    : 0
  return node.children.reduce((n, child) => n + countByClass(child, cls), own)
}
