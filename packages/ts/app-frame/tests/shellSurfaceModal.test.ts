/**
 * The surface modal's focus trap, mounted into jsdom: Shift+Tab never leaves
 * the dialog, including when the dialog container itself holds focus; controls
 * a `<fieldset disabled>` disables are not counted as tabbable; and Escape and
 * Tab still work once focus has fallen out of the dialog to `<body>`.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { compileStyle, parse } from 'vue/compiler-sfc'
import { createApp, defineComponent, h, markRaw, nextTick, type App } from 'vue'
import ShellSurfaceModal from '../app/components/ShellSurfaceModal.vue'
import { UIcon } from './stubs/components'
import {
  closeSurfaceOverlay,
  dismissSurfaceOverlay,
  openSurfaceOverlay,
  useSurfaceOverlay,
} from '../app/composables/useSurfaces'

const HERE = dirname(fileURLToPath(import.meta.url))

// Nuxt auto-imports reach the SFC as free identifiers on `globalThis`.
const globals = globalThis as Record<string, unknown>
const autoImports = {
  useSurfaceOverlay,
  closeSurfaceOverlay,
  dismissSurfaceOverlay,
  useRouter: () => ({ replace: async () => {} }),
}

const Body = markRaw(
  defineComponent({
    setup: () => () =>
      h('div', [
        h('button', { 'data-body-first': '' }, 'one'),
        h('button', { 'data-body-last': '' }, 'two'),
      ]),
  }),
)

// jsdom lays nothing out, so every element has no client rects and the trap's
// visibility filter would drop them all.
const realRects = Element.prototype.getClientRects
let app: App | null = null
let host: HTMLElement | null = null

beforeEach(() => {
  Object.assign(globals, autoImports)
  Element.prototype.getClientRects = function () {
    return [{}] as unknown as DOMRectList
  }
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = host = null
  dismissSurfaceOverlay()
  Element.prototype.getClientRects = realRects
  for (const name of Object.keys(autoImports)) delete globals[name]
})

// A view-only settings section: everything after the nav sits in a disabled
// fieldset, so the browser will not focus it.
const ReadOnlyBody = markRaw(
  defineComponent({
    setup: () => () =>
      h('div', [
        h('button', { 'data-nav-first': '' }, 'general'),
        h('button', { 'data-nav-last': '' }, 'editor'),
        h('fieldset', { disabled: true }, [
          h('input', { 'data-field': '' }),
          h('button', { 'data-switch': '' }, 'toggle'),
        ]),
      ]),
  }),
)

function mountModal(component: ReturnType<typeof markRaw>) {
  host = document.createElement('div')
  document.body.append(host)
  app = createApp(ShellSurfaceModal)
  app.component('UIcon', UIcon)
  app.mount(host)
  openSurfaceOverlay({ id: 'settings', path: '/settings', title: 'Settings', component })
}

function press(target: EventTarget, key: string, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

async function until<T>(read: () => T | null | undefined, what: string): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const value = read()
    if (value) return value
    await nextTick()
    await new Promise((r) => setTimeout(r, 0))
  }
  throw new Error(`never arrived: ${what}`)
}

describe('ShellSurfaceModal focus trap', () => {
  test('Shift+Tab from the dialog container wraps to the last focusable', async () => {
    host = document.createElement('div')
    document.body.append(host)
    app = createApp(ShellSurfaceModal)
    app.component('UIcon', UIcon)
    app.mount(host)
    openSurfaceOverlay({ id: 'settings', path: '/settings', title: 'Settings', component: Body })

    const dialog = await until(
      () => document.querySelector<HTMLElement>('[data-surface-modal-dialog]'),
      'the dialog',
    )
    const last = await until(
      () => document.querySelector<HTMLElement>('[data-body-last]'),
      'the surface body',
    )
    // A click on the title bar focuses the tabindex=-1 container itself.
    dialog.focus()
    expect(document.activeElement).toBe(dialog)

    const event = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    dialog.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(last)
  })

  test('controls inside a disabled fieldset are not the last tabbable', async () => {
    mountModal(ReadOnlyBody)
    const navLast = await until(
      () => document.querySelector<HTMLElement>('[data-nav-last]'),
      'the settings nav',
    )
    const close = await until(
      () => document.querySelector<HTMLElement>('[data-surface-modal-close]'),
      'the close button',
    )

    // Tab from the real last tabbable wraps to the first.
    navLast.focus()
    const forward = press(navLast, 'Tab')
    expect(forward.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(close)

    // Shift+Tab from the first lands on the real last, not a disabled control.
    const back = press(close, 'Tab', true)
    expect(back.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(navLast)
  })

  test('Escape and Tab still work after focus falls to <body>', async () => {
    mountModal(Body)
    const first = await until(
      () => document.querySelector<HTMLElement>('[data-surface-modal-close]'),
      'the close button',
    )
    const last = await until(
      () => document.querySelector<HTMLElement>('[data-body-last]'),
      'the surface body',
    )
    // Saving disables the focused control; the browser's focus fixup then
    // moves focus to <body>, outside the modal's subtree.
    last.focus()
    last.blur()
    expect(document.activeElement).toBe(document.body)

    const tab = press(document.body, 'Tab')
    expect(tab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(first)

    first.blur()
    const back = press(document.body, 'Tab', true)
    expect(back.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(last)

    last.blur()
    const escape = press(document.body, 'Escape')
    expect(escape.defaultPrevented).toBe(true)
    expect(useSurfaceOverlay().surface).toBeNull()
  })

  test('a key the modal consumed does not also reach a window keydown handler', async () => {
    mountModal(Body)
    const first = await until(
      () => document.querySelector<HTMLElement>('[data-surface-modal-close]'),
      'the close button',
    )
    const last = await until(
      () => document.querySelector<HTMLElement>('[data-body-last]'),
      'the surface body',
    )
    const seen: string[] = []
    const onWindow = (event: KeyboardEvent) => seen.push(event.key)
    window.addEventListener('keydown', onWindow)
    try {
      // A wrapping Tab inside the dialog, and an Escape from <body>.
      last.focus()
      press(last, 'Tab')
      expect(document.activeElement).toBe(first)
      first.blur()
      press(document.body, 'Escape')
      expect(useSurfaceOverlay().surface).toBeNull()
      expect(seen).toEqual([])
    } finally {
      window.removeEventListener('keydown', onWindow)
    }
  })
})

/**
 * Stacking. jsdom paints nothing, so this reads the component's compiled
 * stylesheet through jsdom's cascade. A Reka popper wrapper (Nuxt UI's select
 * list, tooltip, menu) is portaled to `<body>` with an inline `z-index` copied
 * from its content, `auto` under Nuxt UI 4, which put it under the modal's
 * `120`. jsdom lets an inline style beat an `!important` rule, against the
 * cascade, so the wrapper here carries no inline value and the rule's priority
 * is asserted on its own. Painting itself was checked in Chromium, Firefox and
 * WebKit.
 */
describe('ShellSurfaceModal stacking', () => {
  function compiledCss(): string {
    const file = join(HERE, '../app/components/ShellSurfaceModal.vue')
    const { descriptor } = parse(readFileSync(file, 'utf8'), { filename: file })
    return descriptor.styles
      .map(
        (style) =>
          compileStyle({
            source: style.content,
            filename: file,
            id: 'data-v-test',
            scoped: style.scoped,
          }).code,
      )
      .join('\n')
  }

  test('a popper portaled to <body> stacks above the open modal', async () => {
    const sheet = document.createElement('style')
    sheet.textContent = compiledCss()
    document.head.append(sheet)
    const wrapper = document.createElement('div')
    wrapper.setAttribute('data-reka-popper-content-wrapper', '')
    wrapper.style.position = 'fixed'
    try {
      mountModal(Body)
      const modal = await until(
        () => document.querySelector<HTMLElement>('[data-surface-modal]'),
        'the modal',
      )
      modal.setAttribute('data-v-test', '')
      document.body.append(wrapper)
      const modalZ = Number(getComputedStyle(modal).zIndex)
      const popperZ = Number(getComputedStyle(wrapper).zIndex)
      expect(modalZ).toBeGreaterThan(0)
      expect(popperZ).toBeGreaterThan(modalZ)

      // The value to beat is Reka's inline style, so the rule must be important.
      const raising = Array.from(sheet.sheet!.cssRules).filter(
        (rule): rule is CSSStyleRule =>
          rule instanceof CSSStyleRule &&
          rule.selectorText.includes('[data-reka-popper-content-wrapper]') &&
          wrapper.matches(rule.selectorText),
      )
      expect(raising.map((rule) => rule.style.getPropertyPriority('z-index'))).toContain(
        'important',
      )
    } finally {
      wrapper.remove()
      sheet.remove()
    }
  })

  test('a popper that sets its own z-index keeps it while the modal is open', async () => {
    const sheet = document.createElement('style')
    sheet.textContent = compiledCss()
    document.head.append(sheet)
    const wrapper = document.createElement('div')
    wrapper.setAttribute('data-reka-popper-content-wrapper', '')
    wrapper.style.zIndex = '200'
    try {
      mountModal(Body)
      await until(() => document.querySelector('[data-surface-modal]'), 'the modal')
      document.body.append(wrapper)
      // No raising rule may match it: an important 121 would clamp its 200.
      const raising = Array.from(sheet.sheet!.cssRules).filter(
        (rule): rule is CSSStyleRule =>
          rule instanceof CSSStyleRule &&
          rule.selectorText.includes('[data-reka-popper-content-wrapper]') &&
          wrapper.matches(rule.selectorText),
      )
      expect(raising).toEqual([])
      // Reka's `auto`, copied from content with no z-index, is still raised.
      wrapper.style.zIndex = 'auto'
      expect(
        Array.from(sheet.sheet!.cssRules).some(
          (rule) => rule instanceof CSSStyleRule && wrapper.matches(rule.selectorText),
        ),
      ).toBe(true)
    } finally {
      wrapper.remove()
      sheet.remove()
    }
  })

  test('with no modal open, a popper keeps its own stacking', () => {
    const sheet = document.createElement('style')
    sheet.textContent = compiledCss()
    document.head.append(sheet)
    const wrapper = document.createElement('div')
    wrapper.setAttribute('data-reka-popper-content-wrapper', '')
    document.body.append(wrapper)
    try {
      // jsdom reports an unset z-index as '' rather than 'auto'.
      expect(['', 'auto']).toContain(getComputedStyle(wrapper).zIndex)
    } finally {
      wrapper.remove()
      sheet.remove()
    }
  })
})
