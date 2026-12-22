/**
 * happy-dom supplies a `window` and real elements but does no layout, so the
 * viewport and the element's box are stubbed at the two seams the composable
 * reads: `window.innerWidth`/`innerHeight` and `offsetWidth`/`offsetHeight`.
 *
 * The composable runs inside an `effectScope`, not a component. Its `watch`
 * flushes on Vue's microtask scheduler, and `measure()` awaits two
 * `nextTick`s, so `settle()` yields one macrotask to let every pending
 * microtask drain before an assertion.
 */
import { afterEach, beforeEach, expect, test } from 'vitest'
const { effectScope, nextTick, ref } = await import('vue')
const { useAnchoredPosition } = await import('../../app/composables/useAnchoredPosition')
type AnchorTarget = import('../../app/composables/useAnchoredPosition').AnchorTarget
type UseAnchoredPositionOptions =
  import('../../app/composables/useAnchoredPosition').UseAnchoredPositionOptions

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true })
  Object.defineProperty(window, 'innerHeight', {
    value: height,
    configurable: true,
    writable: true,
  })
}

/** A floating element whose measured box is whatever the test says. */
function makeEl(width: number, height: number) {
  const el = document.createElement('div')
  const box = { width, height }
  Object.defineProperty(el, 'offsetWidth', { get: () => box.width, configurable: true })
  Object.defineProperty(el, 'offsetHeight', { get: () => box.height, configurable: true })
  return { el, box }
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

let stop: () => void = () => {}

/** Mount the composable in a scope with the element already open and measured. */
async function mount(
  width: number,
  height: number,
  anchor: AnchorTarget | null,
  extra: Partial<Omit<UseAnchoredPositionOptions, 'el' | 'anchor' | 'open'>> = {},
) {
  const { el, box } = makeEl(width, height)
  const elRef = ref<HTMLElement | null>(el)
  const open = ref(true)
  const anchorRef = ref<AnchorTarget | null>(anchor)
  const deps = ref(0)
  const scope = effectScope()
  stop = () => scope.stop()
  const result = scope.run(() =>
    useAnchoredPosition({
      el: elRef,
      anchor: () => anchorRef.value,
      open: () => open.value,
      deps: () => deps.value,
      ...extra,
    }),
  )!
  await settle()
  return { ...result, box, open, anchor: anchorRef, deps }
}

beforeEach(() => setViewport(1000, 800))
afterEach(() => stop())

test('below when it fits', async () => {
  const { position, placement } = await mount(200, 100, { x: 300, y: 300 })
  expect(position.value).toEqual({ left: 300, top: 300 })
  expect(placement.value).toBe('below')
})

test('flips above when it overflows down and fits up', async () => {
  const { position, placement } = await mount(200, 100, { x: 300, y: 750 })
  expect(position.value).toEqual({ left: 300, top: 650 })
  expect(placement.value).toBe('above')
})

test('stays below, clamped to margin, when it fits neither', async () => {
  // 500 tall at y=400 in an 800 window: 400 + 500 overflows down, 400 - 500 overflows up.
  // The bottom edge is pulled in to the margin so the last rows stay reachable.
  const at = await mount(200, 500, { x: 300, y: 400 })
  expect(at.position.value).toEqual({ left: 300, top: 800 - 500 - 8 })
  expect(at.placement.value).toBe('below')
})

test('taller than the viewport: stays below, pinned to the top margin', async () => {
  // The `maxHeight` cap shrinks it to fit from there; the anchor slot would run it off the bottom.
  const at = await mount(200, 900, { x: 300, y: 300 })
  expect(at.position.value).toEqual({ left: 300, top: 8 })
  expect(at.placement.value).toBe('below')
  stop()
  // Inside the margin the slot is lifted to it; the element still does not flip.
  const edge = await mount(200, 900, { x: 300, y: 2 })
  expect(edge.position.value).toEqual({ left: 300, top: 8 })
  expect(edge.placement.value).toBe('below')
})

test('fits neither: both preferences keep the whole element on screen', async () => {
  const below = await mount(200, 500, { x: 300, y: 400 })
  expect(below.position.value.top + 500).toBeLessThanOrEqual(800 - 8)
  stop()
  const above = await mount(200, 500, { x: 300, y: 400 }, { preferAbove: true })
  expect(above.position.value.top).toBe(8)
  expect(above.position.value.top + 500).toBeLessThanOrEqual(800 - 8)
})

test('shifts up to stay on screen when shorter than the viewport but fits neither side', async () => {
  // 500 tall at y=400 in an 800 window: 400 + 500 overflows below, 400 - 500 above.
  const { position, placement } = await mount(200, 500, { x: 300, y: 400 })
  expect(placement.value).toBe('below')
  expect(position.value).toEqual({ left: 300, top: 800 - 500 - 8 })
})

test('horizontal clamp at the left edge and at the right edge', async () => {
  const left = await mount(200, 100, { x: 2, y: 300 })
  expect(left.position.value.left).toBe(8)
  stop()
  const right = await mount(200, 100, { x: 990, y: 300 })
  expect(right.position.value.left).toBe(1000 - 200 - 8)
})

test('rect anchor: bottom + offset below, top - height - offset above', async () => {
  const rect = { left: 100, top: 200, right: 300, bottom: 220 }
  const below = await mount(200, 100, rect)
  expect(below.position.value).toEqual({ left: 100, top: 224 })
  expect(below.placement.value).toBe('below')
  stop()
  const low = { left: 100, top: 740, right: 300, bottom: 760 }
  const above = await mount(200, 100, low)
  expect(above.position.value).toEqual({ left: 100, top: 740 - 100 - 4 })
  expect(above.placement.value).toBe('above')
})

test('re-measures when deps changes', async () => {
  const { size, box, deps } = await mount(200, 100, { x: 300, y: 300 })
  expect(size.value).toEqual({ width: 200, height: 100 })
  box.height = 250
  deps.value += 1
  await settle()
  expect(size.value).toEqual({ width: 200, height: 250 })
})

test('resets size to zero on close', async () => {
  const { size, position, open } = await mount(200, 100, { x: 300, y: 750 })
  expect(position.value.top).toBe(650)
  open.value = false
  await settle()
  expect(size.value).toEqual({ width: 0, height: 0 })
  expect(position.value).toEqual({ left: 300, top: 750 })
})

test('preferAbove places above when it fits above', async () => {
  const { position, placement } = await mount(200, 100, { x: 300, y: 300 }, { preferAbove: true })
  expect(position.value).toEqual({ left: 300, top: 200 })
  expect(placement.value).toBe('above')
})

test('preferAbove falls back below when only below fits', async () => {
  const { position, placement } = await mount(200, 100, { x: 300, y: 50 }, { preferAbove: true })
  expect(position.value).toEqual({ left: 300, top: 50 })
  expect(placement.value).toBe('below')
})

test('before measure resolves, position equals the anchor', async () => {
  const { el } = makeEl(200, 100)
  const elRef = ref<HTMLElement | null>(el)
  const open = ref(false)
  const scope = effectScope()
  stop = () => scope.stop()
  const { position, placement, size } = scope.run(() =>
    useAnchoredPosition({
      el: elRef,
      anchor: () => ({ x: 300, y: 750 }),
      open: () => open.value,
    }),
  )!
  expect(size.value).toEqual({ width: 0, height: 0 })
  expect(position.value).toEqual({ left: 300, top: 750 })
  expect(placement.value).toBe('below')
  open.value = true
  expect(position.value).toEqual({ left: 300, top: 750 })
  await nextTick()
  await settle()
  expect(position.value).toEqual({ left: 300, top: 650 })
})

test('a null anchor positions at the origin', async () => {
  const { position, placement } = await mount(200, 100, null)
  expect(position.value).toEqual({ left: 0, top: 0 })
  expect(placement.value).toBe('below')
})
