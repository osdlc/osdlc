import { describe, expect, test } from 'vitest'
import { applyDividerDrag } from '../src/dividerDrag.ts'
import { createPaneGroup, type PaneConfig } from '../src/usePaneGroup.ts'

// Two resizable panes either side of one 5px divider, exactly filling a
// 1000px container (500 + 495 + 5).
const PAIR: PaneConfig[] = [
  { id: 'a', mode: 'resizable', width: 500, minWidth: 200 },
  { id: 'b', mode: 'resizable', width: 495, minWidth: 200 },
]

function pairGroup() {
  const ctl = createPaneGroup(PAIR.map((p) => ({ ...p })))
  ctl.containerWidth.value = 1000
  return ctl
}

describe('divider drag between two resizable panes', () => {
  test('trades width across the boundary without losing any', () => {
    const ctl = pairGroup()
    applyDividerDrag(ctl, 'a', 'b', 500, 495, 80)
    expect(ctl.state.a!.width).toBe(580)
    expect(ctl.state.b!.width).toBe(415)
  })

  test('is symmetric — dragging left grows the right pane', () => {
    const ctl = pairGroup()
    applyDividerDrag(ctl, 'a', 'b', 500, 495, -120)
    expect(ctl.state.a!.width).toBe(380)
    expect(ctl.state.b!.width).toBe(615)
  })

  test('stops at the shrinking pane minimum instead of redistributing', () => {
    const ctl = pairGroup()
    applyDividerDrag(ctl, 'a', 'b', 500, 495, 400)
    expect(ctl.state.b!.width).toBe(200)
    expect(ctl.state.a!.width).toBe(795)
  })

  test('a single resizable neighbour still resizes on its own', () => {
    const ctl = createPaneGroup([
      { id: 'a', mode: 'resizable', width: 300, minWidth: 200 },
      { id: 'b', mode: 'flex', minWidth: 360 },
    ])
    ctl.containerWidth.value = 1000
    applyDividerDrag(ctl, 'a', 'b', 300, 0, 100)
    expect(ctl.state.a!.width).toBe(400)
  })
})

describe('divider drag beside a flex pane', () => {
  // a layout with its side panel regions hidden:
  // scope | secondary | main(flex) | aux.
  // At 1400: main reserves 360 and three dividers 15, leaving 1025 for the
  // resizable panes; scope + aux hold 558 of it, so secondary can reach 467.
  function layout() {
    const ctl = createPaneGroup([
      { id: 'scope', mode: 'resizable', width: 258, minWidth: 220 },
      { id: 'secondary', mode: 'resizable', width: 250, minWidth: 200 },
      { id: 'main', mode: 'flex', minWidth: 360 },
      { id: 'aux', mode: 'resizable', width: 300, minWidth: 200 },
    ])
    ctl.containerWidth.value = 1400
    ctl.enforceConstraints()
    return ctl
  }
  const widths = (ctl: ReturnType<typeof layout>) =>
    [ctl.state.scope!.width, ctl.state.secondary!.width, ctl.state.aux!.width] as const

  test('grows the dragged pane into all the free space and leaves the others alone', () => {
    const ctl = layout()
    applyDividerDrag(ctl, 'secondary', 'main', 250, 0, 300)
    expect(widths(ctl)).toEqual([258, 467, 300])
  })

  test('one drag out past the free space and back changes nothing for good', () => {
    const ctl = layout()
    for (const delta of [100, 300, 500, 800])
      applyDividerDrag(ctl, 'secondary', 'main', 250, 0, delta)
    // Dropped at +800: the remembered size is the size it could reach.
    expect(ctl.state.secondary!.preferredWidth).toBe(467)
    applyDividerDrag(ctl, 'secondary', 'main', 250, 0, 0)
    expect(widths(ctl)).toEqual([258, 250, 300])
  })
})

describe('divider drag beside a flex pane in a row the container already clamps', () => {
  // 1600 fits secondary 600 + main 360 + aux 600 + two dividers. At 1100 the
  // two resizable panes share 730, so both clamp to 365 and main sits at its
  // minimum: there is no free space for a drag to grow into.
  function clampedRow() {
    const ctl = createPaneGroup([
      { id: 'secondary', mode: 'resizable', width: 600, minWidth: 200 },
      { id: 'main', mode: 'flex', minWidth: 360 },
      { id: 'aux', mode: 'resizable', width: 600, minWidth: 200 },
    ])
    ctl.containerWidth.value = 1600
    ctl.enforceConstraints()
    ctl.containerWidth.value = 1100
    ctl.enforceConstraints()
    return ctl
  }
  const widths = (ctl: ReturnType<typeof clampedRow>) =>
    [ctl.state.secondary!.width, ctl.state.aux!.width] as const

  test('a drag outward and back never touches the pane across main', () => {
    const ctl = clampedRow()
    expect(widths(ctl)).toEqual([365, 365])
    for (const delta of [10, 80, -50, 0]) {
      applyDividerDrag(ctl, 'secondary', 'main', 365, 0, delta)
      expect(ctl.state.aux!.width).toBe(365)
    }
    expect(widths(ctl)).toEqual([365, 365])
  })
})

describe('a resizable pane configured below its minimum', () => {
  test('starts at its minimum, so a drag toward its own minimum moves nothing', () => {
    const ctl = createPaneGroup([
      { id: 'a', mode: 'resizable', width: 205, minWidth: 220 },
      { id: 'b', mode: 'resizable', width: 300, minWidth: 200 },
      { id: 'c', mode: 'flex', minWidth: 100 },
    ])
    ctl.containerWidth.value = 2000
    expect(ctl.state.a!.width).toBe(220)
    expect(ctl.state.a!.preferredWidth).toBe(220)

    // What <PaneDivider> does: start from the controller's widths.
    applyDividerDrag(ctl, 'a', 'b', ctl.state.a!.width, ctl.state.b!.width, -30)
    expect(ctl.state.a!.width).toBe(220)
    expect(ctl.state.b!.width).toBe(300)
  })
})

describe('divider drag between two resizable panes in a clamped row', () => {
  test('moves only the two panes beside the divider', () => {
    const ctl = createPaneGroup([
      { id: 'scope', mode: 'resizable', width: 400, minWidth: 220 },
      { id: 'secondary', mode: 'resizable', width: 400, minWidth: 200 },
      { id: 'main', mode: 'flex', minWidth: 360 },
      { id: 'aux', mode: 'resizable', width: 400, minWidth: 200 },
    ])
    ctl.containerWidth.value = 1200
    ctl.enforceConstraints()
    const scope = ctl.state.scope!.width
    const secondary = ctl.state.secondary!.width
    const aux = ctl.state.aux!.width
    expect(scope).toBeLessThan(400)

    for (const delta of [10, 30, -20]) {
      applyDividerDrag(ctl, 'scope', 'secondary', scope, secondary, delta)
      expect(ctl.state.scope!.width).toBe(scope + delta)
      expect(ctl.state.secondary!.width).toBe(secondary - delta)
      expect(ctl.state.aux!.width).toBe(aux)
    }
  })
})
