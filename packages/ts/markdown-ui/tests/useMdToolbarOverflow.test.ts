/**
 * `useMdToolbarOverflow`'s measure-then-fit flow, run in a mounted host
 * component (jsdom): widths are recorded after the first render and again on a
 * layout change, and the observed container width drives the visible prefix.
 * jsdom lays nothing out, so group elements are stand-ins with a fixed
 * `offsetWidth`, and `ResizeObserver` is a stub the test fires by hand.
 */

import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue'
import {
  useMdToolbarOverflow,
  type MdToolbarOverflow,
} from '../app/composables/useMdToolbarOverflow'
import type { MdToolbarGroup } from '../app/utils/mdToolbarLayout'

const GAP = 6
const RESERVED = 34

const group = (id: string, count = 1): MdToolbarGroup => ({
  id,
  items: Array.from({ length: count }, () => ({ kind: 'command', id: `${id}.cmd` })),
})
const el = (offsetWidth: number): HTMLElement => ({ offsetWidth }) as HTMLElement

// ResizeObserver stand-in: records the callback so the test can drive widths.
type ROCallback = (entries: ResizeObserverEntry[]) => void
let fire: ((width: number) => void) | undefined
let disconnected = 0
const realRO = globalThis.ResizeObserver
class FakeResizeObserver {
  constructor(callback: ROCallback) {
    fire = (width) => callback([{ contentRect: { width } } as ResizeObserverEntry])
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    disconnected += 1
  }
}

beforeEach(() => {
  fire = undefined
  disconnected = 0
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver
})
afterEach(() => {
  globalThis.ResizeObserver = realRO
})

/** Mount a host component running the composable; widths come from `els`. */
function mount(groups: MdToolbarGroup[], els: Map<string, HTMLElement>) {
  const groupsRef = ref<readonly MdToolbarGroup[]>(groups)
  let overflow!: MdToolbarOverflow
  const Host = defineComponent({
    setup() {
      const container = ref<HTMLElement | null>(null)
      overflow = useMdToolbarOverflow({
        groups: groupsRef,
        container,
        groupEl: (id) => els.get(id),
        gap: GAP,
        reserved: RESERVED,
      })
      return () => h('div', { ref: container })
    },
  })
  const root = document.createElement('div')
  document.body.appendChild(root)
  const app: App = createApp(Host)
  app.mount(root)
  return {
    groupsRef,
    overflow,
    unmount: () => {
      app.unmount()
      root.remove()
    },
  }
}

/** The measure awaits one tick after setting `measuring`; two ticks settle it. */
async function settle(): Promise<void> {
  await nextTick()
  await nextTick()
}

describe('useMdToolbarOverflow', () => {
  test('measures after the first render: leaves measuring, every group visible', async () => {
    const groups = [group('a'), group('b'), group('c')]
    const els = new Map([
      ['a', el(100)],
      ['b', el(80)],
      ['c', el(60)],
    ])
    const { overflow, unmount } = mount(groups, els)
    expect(overflow.measuring.value).toBe(true)
    expect(overflow.visibleCount.value).toBe(3)

    await settle()
    expect(overflow.measuring.value).toBe(false)
    // No resize observed yet: infinite budget keeps everything visible.
    expect(overflow.visibleCount.value).toBe(3)
    expect(overflow.collapsed.value).toEqual([])
    unmount()
  })

  test('observed container width collapses trailing groups', async () => {
    const groups = [group('a'), group('b'), group('c')]
    const els = new Map([
      ['a', el(100)],
      ['b', el(80)],
      ['c', el(60)],
    ])
    const { overflow, unmount } = mount(groups, els)
    await settle()
    if (!fire) throw new Error('the composable must observe the container on mount')

    // 34 + 6 + 100 = 140 fits in 150; + 6 + 80 = 226 does not.
    fire(150)
    expect(overflow.visibleCount.value).toBe(1)
    expect(overflow.collapsed.value.map((g) => g.id)).toEqual(['b', 'c'])

    fire(1000)
    expect(overflow.visibleCount.value).toBe(3)

    fire(50)
    expect(overflow.visibleCount.value).toBe(0)
    unmount()
  })

  test('a layout change re-measures with the new groups', async () => {
    const els = new Map([
      ['a', el(100)],
      ['b', el(80)],
      ['c', el(60)],
      ['d', el(20)],
    ])
    const { groupsRef, overflow, unmount } = mount([group('a'), group('b'), group('c')], els)
    await settle()
    if (!fire) throw new Error('the composable must observe the container on mount')
    // 34 + 6 + 100 = 140 > 120: nothing fits.
    fire(120)
    expect(overflow.visibleCount.value).toBe(0)

    groupsRef.value = [group('d'), group('a')]
    await nextTick()
    // The watcher re-enters measuring, so every new group renders once.
    expect(overflow.measuring.value).toBe(true)
    expect(overflow.visibleCount.value).toBe(2)

    await settle()
    expect(overflow.measuring.value).toBe(false)
    // 20 + 6 + 100 = 126 > 120; 34 + 6 + 20 = 60 fits, + 6 + 100 = 166 does not.
    expect(overflow.visibleCount.value).toBe(1)
    expect(overflow.collapsed.value.map((g) => g.id)).toEqual(['a'])
    unmount()
  })

  test('an item-count change within a group also re-measures', async () => {
    const els = new Map([['a', el(100)]])
    const { groupsRef, overflow, unmount } = mount([group('a', 1)], els)
    await settle()
    expect(overflow.measuring.value).toBe(false)

    els.set('a', el(200))
    groupsRef.value = [group('a', 2)]
    await settle()
    if (!fire) throw new Error('the composable must observe the container on mount')
    // The stale 100px width would fit at 190; the re-measured 200px does not.
    fire(190)
    expect(overflow.visibleCount.value).toBe(0)
    fire(200)
    expect(overflow.visibleCount.value).toBe(1)
    unmount()
  })

  test('disconnects the observer on unmount', async () => {
    const { unmount } = mount([group('a')], new Map([['a', el(10)]]))
    await settle()
    unmount()
    expect(disconnected).toBe(1)
  })
})

describe('useMdToolbarOverflow hidden mount', () => {
  test('all-zero widths are re-measured once the container has width', async () => {
    const els = new Map([
      ['a', el(0)],
      ['b', el(0)],
    ])
    const { overflow, unmount } = mount([group('a'), group('b')], els)
    await settle()
    // Shown: the groups now have real widths, and the container is narrow.
    els.set('a', el(100))
    els.set('b', el(100))
    fire!(150)
    await settle()
    expect(overflow.visibleCount.value).toBe(1)
    unmount()
  })
})
