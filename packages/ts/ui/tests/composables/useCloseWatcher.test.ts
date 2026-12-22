/**
 * `useCloseWatcher` turns Android's back button or gesture into a close. The CloseWatcher API is
 * absent from happy-dom, so a fake records the watchers made and lets a test fire their events.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

import { useCloseWatcher } from '../../app/composables/useCloseWatcher'

class FakeWatcher {
  static made: FakeWatcher[] = []
  onclose: (() => void) | null = null
  oncancel: ((e: Event) => void) | null = null
  destroyed = false
  constructor() {
    FakeWatcher.made.push(this)
  }
  destroy() {
    this.destroyed = true
  }
  get live() {
    return !this.destroyed
  }
}
const live = () => FakeWatcher.made.filter((w) => w.live)

function coarsePointer(coarse: boolean) {
  vi.stubGlobal('matchMedia', () => ({ matches: coarse }))
  window.matchMedia = (() => ({ matches: coarse })) as never
}

beforeEach(() => {
  FakeWatcher.made = []
  vi.stubGlobal('CloseWatcher', FakeWatcher)
  coarsePointer(true)
})
afterEach(() => vi.unstubAllGlobals())

function setup(canClose?: () => boolean, refused?: () => void) {
  const open = ref(false)
  const close = vi.fn(() => (open.value = false))
  const scope = effectScope()
  const active = scope.run(() => useCloseWatcher(() => open.value, close, canClose, refused))!
  return { open, close, scope, active }
}

describe('useCloseWatcher', () => {
  test('a watcher exists only while open, so a closed overlay never swallows a back press', async () => {
    const { open, active } = setup()
    expect(live()).toHaveLength(0)
    expect(active()).toBe(false)

    open.value = true
    await nextTick()
    expect(live()).toHaveLength(1)
    expect(active()).toBe(true)

    open.value = false
    await nextTick()
    expect(live()).toHaveLength(0)
    expect(active()).toBe(false)
  })

  test('a back press closes, and stopping fires no close', async () => {
    const { open, close } = setup()
    open.value = true
    await nextTick()
    live()[0]!.onclose!()
    expect(close).toHaveBeenCalledTimes(1)

    open.value = true
    await nextTick()
    open.value = false
    await nextTick()
    expect(close).toHaveBeenCalledTimes(1)
  })

  test('with a fine pointer it makes none, leaving Escape to the overlay', async () => {
    coarsePointer(false)
    const { open, active } = setup()
    open.value = true
    await nextTick()
    expect(live()).toHaveLength(0)
    expect(active()).toBe(false)
  })

  test('where the browser has no CloseWatcher it does nothing', async () => {
    vi.stubGlobal('CloseWatcher', undefined)
    const { open, active } = setup()
    open.value = true
    await nextTick()
    expect(FakeWatcher.made).toHaveLength(0)
    expect(active()).toBe(false)
  })

  test('a refused back press keeps the overlay open, calls `refused`, and stays armed', async () => {
    let allowed = false
    const refused = vi.fn()
    const { open, close } = setup(() => allowed, refused)
    open.value = true
    await nextTick()

    // Cancel while the browser lets the page refuse it.
    const cancel = new Event('cancel', { cancelable: true })
    live()[0]!.oncancel!(cancel)
    expect(cancel.defaultPrevented).toBe(true)
    expect(refused).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()

    // Cancel that cannot be refused: the question is asked on close, and a new watcher is made.
    live()[0]!.onclose!()
    expect(refused).toHaveBeenCalledTimes(2)
    expect(close).not.toHaveBeenCalled()
    expect(live().length).toBeGreaterThanOrEqual(1)

    allowed = true
    live().at(-1)!.onclose!()
    expect(close).toHaveBeenCalledTimes(1)
  })

  test('a back press that cancel allowed closes without asking again', async () => {
    const { open, close } = setup(() => true)
    open.value = true
    await nextTick()
    const watcher = live()[0]!
    watcher.oncancel!(new Event('cancel', { cancelable: true }))
    watcher.onclose!()
    expect(close).toHaveBeenCalledTimes(1)
  })

  test('overlays opened one over another each hold a watcher, newest made last', async () => {
    const a = setup()
    const b = setup()
    a.open.value = true
    await nextTick()
    b.open.value = true
    await nextTick()
    expect(live()).toHaveLength(2)
    live()[1]!.onclose!()
    expect(b.close).toHaveBeenCalledTimes(1)
    expect(a.close).not.toHaveBeenCalled()
  })

  test('disposing the scope destroys the watcher', async () => {
    const { open, scope } = setup()
    open.value = true
    await nextTick()
    scope.stop()
    expect(live()).toHaveLength(0)
  })
})
