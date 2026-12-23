/**
 * Style rules jsdom can check without a layout: which rules match a pane. The
 * sizes themselves need a browser.
 */
import { afterEach, beforeAll, expect, test } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import PaneGroup from '../src/PaneGroup.vue'
import type { PaneAxis, PaneGroupController } from '../src/usePaneGroup.ts'

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver
})

let mounted: { app: App; host: HTMLElement } | null = null
afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
})

/** A flex pane, then an end-docked pane that is collapsed, or open with `open`. */
function mountGroup(axis: PaneAxis, open = false) {
  let ctl!: PaneGroupController
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () =>
      h(PaneGroup, {
        axis,
        indicatorDefault: 'peek',
        panes: [
          { id: 'main', mode: 'flex' },
          { id: 'end', mode: 'resizable', collapsible: true, collapsed: !open, side: 'end' },
        ],
        ref: (i: unknown) => i && (ctl = (i as { controller: PaneGroupController }).controller),
      }),
  })
  app.mount(host)
  mounted = { app, host }
  return { ctl, find: (selector: string) => host.querySelector(selector)! }
}

/** Whether a rule that matches `el` declares a `property` other than 0. */
function draws(el: Element, property: string): boolean {
  return [...document.styleSheets]
    .flatMap((sheet) => [...sheet.cssRules])
    .filter((rule): rule is CSSStyleRule => 'selectorText' in rule)
    .some(
      (rule) =>
        el.matches(rule.selectorText) && new RegExp(`${property}:\\s*[^0\\s]`).test(rule.cssText),
    )
}

test('a pane, its body and a divider count their border and padding in their size', () => {
  const { find } = mountGroup('row', true)
  expect(getComputedStyle(find('[data-pane="end"]')).boxSizing).toBe('border-box')
  expect(getComputedStyle(find('.pane__body')).boxSizing).toBe('border-box')
  expect(getComputedStyle(find('.pane-divider')).boxSizing).toBe('border-box')
})

test.each([
  ['row', 'border-left', 'border-top'],
  ['column', 'border-top', 'border-left'],
] as const)(
  'an end-docked pane of a %s has a hairline on its %s only',
  async (axis, drawn, not) => {
    const { ctl, find } = mountGroup(axis)
    const pane = find('[data-pane="end"]')
    expect(draws(pane, drawn)).toBe(true)
    expect(draws(pane, not)).toBe(false)

    ctl.setPeeking('end')
    await nextTick()
    const body = find('.pane--peeking > .pane__body')
    expect(draws(body, drawn)).toBe(true)
    expect(draws(body, not)).toBe(false)
  },
)
