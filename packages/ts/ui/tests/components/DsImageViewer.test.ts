/**
 * The viewer's contract is what the scale does under each control, key and
 * gesture, and where the scroll lands. happy-dom lays nothing out, so every
 * box the maths reads is stubbed.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { isProxy, nextTick } from 'vue'
import { mountComponent } from '../setup/mountComponent'
import DsImageViewer from '../../app/components/DsImageViewer.vue'

// happy-dom lays nothing out: give every element a 1000 × 600 box.
const proto = HTMLElement.prototype
const saved = {
  w: Object.getOwnPropertyDescriptor(proto, 'clientWidth'),
  h: Object.getOwnPropertyDescriptor(proto, 'clientHeight'),
  sw: Object.getOwnPropertyDescriptor(proto, 'scrollWidth'),
  sh: Object.getOwnPropertyDescriptor(proto, 'scrollHeight'),
}
beforeAll(() => {
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get: () => 1000 })
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get: () => 600 })
  // The scrolled content: room to pan at 100%.
  Object.defineProperty(proto, 'scrollWidth', { configurable: true, get: () => 2032 })
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get: () => 1068 })
})
afterAll(() => {
  for (const [k, d] of [
    ['clientWidth', saved.w],
    ['clientHeight', saved.h],
    ['scrollWidth', saved.sw],
    ['scrollHeight', saved.sh],
  ] as const)
    if (d) Object.defineProperty(proto, k, d)
    else delete (proto as unknown as Record<string, unknown>)[k]
})

async function mountViewer(natural = { w: 2000, h: 1000 }, props: Record<string, unknown> = {}) {
  const m = mountComponent(DsImageViewer, { src: 'blob:x', name: 'garden.jpg', ...props })
  const q = (sel: string) => m.host.querySelector<HTMLElement>(sel)
  const img = q('img') as HTMLImageElement
  Object.defineProperty(img, 'naturalWidth', { value: natural.w })
  Object.defineProperty(img, 'naturalHeight', { value: natural.h })
  // happy-dom lays nothing out: the image sits past the stage's padding at its drawn size.
  Object.defineProperty(img, 'offsetLeft', { value: 16 })
  Object.defineProperty(img, 'offsetTop', { value: 16 })
  Object.defineProperty(img, 'offsetWidth', { get: () => Number.parseInt(img.style.width) || 0 })
  Object.defineProperty(img, 'offsetHeight', { get: () => Number.parseInt(img.style.height) || 0 })
  img.dispatchEvent(new Event('load'))
  await nextTick()
  const label = () => q('[data-ds-zoom-label]')!.textContent
  const press = async (key: string) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    q('[data-ds-image-viewport]')!.dispatchEvent(e)
    await nextTick()
    return e
  }
  const click = async (zoom: string) => {
    q(`[data-ds-zoom="${zoom}"]`)!.click()
    await nextTick()
  }
  const vp = q('[data-ds-image-viewport]')!
  return { ...m, q, img, vp, label, press, click }
}

function pointer(el: HTMLElement, type: string, init: PointerEventInit) {
  const e = new PointerEvent(type, { bubbles: true, cancelable: true, ...init })
  // happy-dom drops these from the init.
  for (const k of ['pointerType', 'pointerId', 'button', 'clientX', 'clientY'] as const)
    if (init[k] !== undefined) Object.defineProperty(e, k, { value: init[k] })
  el.dispatchEvent(e)
}

describe('DsImageViewer', () => {
  test('its shortcuts name the plus key, since + joins keys there', () => {
    const m = mountComponent(DsImageViewer, { src: 'blob:x', name: 'garden.jpg' })
    const viewport = m.host.querySelector('[data-ds-image-viewport]')!
    expect(viewport.getAttribute('aria-keyshortcuts')).toBe('Plus - 0')
    m.unmount()
  })

  test("load hands the host the image's own size, as a plain object", async () => {
    const sizes: unknown[] = []
    await mountViewer({ w: 2000, h: 1000 }, { onLoad: (s: unknown) => sizes.push(s) })
    expect(sizes).toEqual([{ w: 2000, h: 1000 }])
    expect(isProxy(sizes[0])).toBe(false)
  })

  test('an image with no size of its own (an SVG with only a viewBox) draws at 300 × 150', async () => {
    const v = await mountViewer({ w: 0, h: 0 })
    expect(v.label()).toBe('100%')
    expect(v.img.style.width).toBe('300px')
    v.unmount()
  })

  test('an image that will not decode says so, hides the zoom bar, and emits error', async () => {
    let errors = 0
    const m = mountComponent(DsImageViewer, {
      src: 'blob:x',
      name: 'broken.png',
      onError: () => errors++,
    })
    m.host.querySelector('img')!.dispatchEvent(new Event('error'))
    await nextTick()
    expect(errors).toBe(1)
    expect(m.host.querySelector('[data-ds-image-failed]')!.textContent).toContain(
      'broken.png cannot be shown here.',
    )
    expect(m.host.querySelector('[data-ds-image-tools]')).toBeNull()
    m.unmount()
  })

  test('opens at Fit: the image fills the pane less its padding, never enlarged', async () => {
    const v = await mountViewer()
    // min(1, (1000 − 32) / 2000, (600 − 68) / 1000) = 0.484
    expect(v.label()).toBe('48%')
    expect(v.img.style.width).toBe('968px')
    expect(v.q('[data-ds-zoom="fit"]')!.getAttribute('aria-pressed')).toBe('true')
    v.unmount()
  })

  test('a tall image fits above the zoom bar', async () => {
    const v = await mountViewer({ w: 500, h: 2000 })
    // min(1, (1000 − 32) / 500, (600 − 16 − 52) / 2000) = 0.266
    expect(v.label()).toBe('27%')
    expect(v.img.style.height).toBe('532px')
    v.unmount()
  })

  test('Centre scrolls the image centre to the pane centre', async () => {
    const v = await mountViewer()
    await v.click('actual')
    v.vp.scrollLeft = 0
    v.vp.scrollTop = 0
    await v.click('centre')
    // 16 + 2000 / 2 − 1000 / 2, and 16 + 1000 / 2 − 600 / 2
    expect(v.vp.scrollLeft).toBe(516)
    expect(v.vp.scrollTop).toBe(216)
    v.unmount()
  })

  test('a mouse drag pans an image larger than the pane; at Fit it does nothing', async () => {
    const v = await mountViewer()
    v.vp.scrollLeft = 0
    pointer(v.vp, 'pointerdown', {
      pointerType: 'mouse',
      pointerId: 1,
      button: 0,
      clientX: 500,
      clientY: 300,
    })
    pointer(v.vp, 'pointermove', { pointerType: 'mouse', pointerId: 1, clientX: 400, clientY: 300 })
    expect(v.vp.scrollLeft).toBe(0)
    pointer(v.vp, 'pointerup', { pointerType: 'mouse', pointerId: 1 })
    await v.click('actual')
    v.vp.scrollLeft = 100
    v.vp.scrollTop = 100
    pointer(v.vp, 'pointerdown', {
      pointerType: 'mouse',
      pointerId: 1,
      button: 0,
      clientX: 500,
      clientY: 300,
    })
    pointer(v.vp, 'pointermove', { pointerType: 'mouse', pointerId: 1, clientX: 400, clientY: 250 })
    pointer(v.vp, 'pointerup', { pointerType: 'mouse', pointerId: 1 })
    expect(v.vp.scrollLeft).toBe(200)
    expect(v.vp.scrollTop).toBe(150)
    v.unmount()
  })

  test('two fingers apart zoom in', async () => {
    const v = await mountViewer()
    expect(v.label()).toBe('48%')
    pointer(v.vp, 'pointerdown', { pointerType: 'touch', pointerId: 1, clientX: 400, clientY: 300 })
    pointer(v.vp, 'pointerdown', { pointerType: 'touch', pointerId: 2, clientX: 500, clientY: 300 })
    pointer(v.vp, 'pointermove', { pointerType: 'touch', pointerId: 2, clientX: 600, clientY: 300 })
    await nextTick()
    // Twice the distance: twice the scale.
    expect(v.label()).toBe('97%')
    pointer(v.vp, 'pointerup', { pointerType: 'touch', pointerId: 1 })
    pointer(v.vp, 'pointerup', { pointerType: 'touch', pointerId: 2 })
    v.unmount()
  })

  test('100%, then the steps in and out, and the label follows', async () => {
    const v = await mountViewer()
    await v.click('actual')
    expect(v.label()).toBe('100%')
    expect(v.img.style.width).toBe('2000px')
    await v.click('in')
    expect(v.label()).toBe('150%')
    await v.click('out')
    await v.click('out')
    expect(v.label()).toBe('75%')
    await v.click('fit')
    expect(v.label()).toBe('48%')
    v.unmount()
  })

  test('+, − and 0 on the focused image; other keys are left alone', async () => {
    const v = await mountViewer()
    expect((await v.press('+')).defaultPrevented).toBe(true)
    expect(v.label()).toBe('50%')
    await v.press('-')
    expect(v.label()).toBe('25%')
    await v.press('0')
    expect(v.label()).toBe('48%')
    expect((await v.press('ArrowDown')).defaultPrevented).toBe(false)
    v.unmount()
  })

  test('⌘ with the wheel zooms; the wheel alone scrolls', async () => {
    const v = await mountViewer()
    const vp = v.q('[data-ds-image-viewport]')!
    const plain = new WheelEvent('wheel', { deltaY: -50, bubbles: true, cancelable: true })
    vp.dispatchEvent(plain)
    await nextTick()
    expect(plain.defaultPrevented).toBe(false)
    expect(v.label()).toBe('48%')
    const zoom = new WheelEvent('wheel', { deltaY: -50, bubbles: true, cancelable: true })
    // happy-dom's WheelEvent drops the modifier keys from its init.
    Object.defineProperty(zoom, 'metaKey', { value: true })
    vp.dispatchEvent(zoom)
    await nextTick()
    expect(zoom.defaultPrevented).toBe(true)
    expect(Number.parseInt(v.label()!)).toBeGreaterThan(48)
    v.unmount()
  })
})
