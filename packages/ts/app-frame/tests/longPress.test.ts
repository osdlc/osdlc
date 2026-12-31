// @vitest-environment jsdom
/** A long press by finger asks for the context menu, and leaves everything else to the browser. */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installLongPress } from '../app/utils/longPress'

let row: HTMLElement
let stop: () => void
let menus: Array<[number, number]>
let clicks: number

beforeEach(() => {
  vi.useFakeTimers()
  menus = []
  clicks = 0
  document.body.innerHTML =
    '<div id="row"><b id="in"></b></div><p id="text"></p><div contenteditable="true" id="edit"></div>'
  row = document.querySelector('#row')!
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    menus.push([event.clientX, event.clientY])
  })
  document.addEventListener('click', onClick)
  stop = installLongPress()
})
const onClick = () => void clicks++
afterEach(() => {
  stop()
  document.removeEventListener('click', onClick)
  vi.useRealTimers()
})

function fire(type: string, id = '#in', init: Record<string, unknown> = {}) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: 40,
    clientY: 50,
    detail: 1,
    ...init,
  })
  const { pointerType = 'touch', isPrimary = true, pointerId = 1 } = init
  Object.assign(event, { pointerType, isPrimary, pointerId })
  document.querySelector(id)!.dispatchEvent(event)
  return event
}

describe('a press that is held', () => {
  test('opens the menu at the finger, and the lift clicks nothing', () => {
    fire('pointerdown')
    vi.advanceTimersByTime(499)
    expect(menus).toEqual([])
    vi.advanceTimersByTime(1)
    expect(menus).toEqual([[40, 50]])

    const closed = vi.fn()
    window.addEventListener('mousedown', closed, true)
    fire('pointerup')
    expect(fire('touchend').defaultPrevented).toBe(true)
    fire('mousedown')
    fire('click')
    window.removeEventListener('mousedown', closed, true)
    expect(closed).not.toHaveBeenCalled()
    expect(clicks).toBe(0)

    fire('click')
    expect(clicks, 'the next click is an ordinary one').toBe(1)
  })

  test('a click by the keyboard or a script goes through at once', () => {
    fire('pointerdown')
    vi.advanceTimersByTime(600)
    fire('pointerup')
    row.click()
    expect(clicks).toBe(1)
  })

  test('the next tap works at once, even right after the lift', () => {
    fire('pointerdown')
    vi.advanceTimersByTime(600)
    fire('pointerup')
    fire('pointerdown')
    fire('pointerup')
    fire('click')
    expect(clicks).toBe(1)
  })

  test('is left to the browser where no menu is offered, and in an editor', () => {
    fire('pointerdown', '#text')
    vi.advanceTimersByTime(600)
    fire('pointerup', '#text')
    expect(fire('touchend', '#text').defaultPrevented).toBe(false)
    fire('click', '#text')
    expect(clicks).toBe(1)

    const seen = vi.fn()
    document.querySelector('#edit')!.addEventListener('contextmenu', seen)
    fire('pointerdown', '#edit')
    vi.advanceTimersByTime(600)
    expect(seen).not.toHaveBeenCalled()
  })
})

describe('no menu', () => {
  test.each([
    ['moves, as in scrolling', () => fire('pointermove', '#in', { clientY: 65 })],
    ['scrolls the list', () => row.dispatchEvent(new Event('scroll'))],
    ['lifts early', () => fire('pointerup')],
    ['is taken over by the browser', () => fire('pointercancel')],
    ['gets a second finger', () => fire('pointerdown', '#in', { isPrimary: false, pointerId: 2 })],
  ])('when the press %s', (_, act) => {
    fire('pointerdown')
    vi.advanceTimersByTime(300)
    act()
    vi.advanceTimersByTime(1000)
    expect(menus).toEqual([])
  })

  test('a scroll elsewhere leaves the press alone', () => {
    fire('pointerdown')
    document.querySelector('#text')!.dispatchEvent(new Event('scroll'))
    vi.advanceTimersByTime(500)
    expect(menus).toHaveLength(1)
  })

  test('for a mouse, whose right-click still works', () => {
    fire('pointerdown', '#in', { pointerType: 'mouse' })
    vi.advanceTimersByTime(1000)
    expect(menus).toEqual([])
    fire('contextmenu')
    expect(menus).toHaveLength(1)
  })

  test('a slip of a few pixels is still a press', () => {
    fire('pointerdown')
    fire('pointermove', '#in', { clientX: 46, clientY: 55 })
    vi.advanceTimersByTime(500)
    expect(menus).toHaveLength(1)
  })
})

test('the plugin installs it', async () => {
  stop()
  vi.stubGlobal('defineNuxtPlugin', (setup: () => void) => setup)
  const plugin = await import('../app/plugins/long-press.client')
  ;(plugin.default as unknown as () => void)()
  vi.unstubAllGlobals()
  fire('pointerdown')
  vi.advanceTimersByTime(500)
  expect(menus).toHaveLength(1)
})
