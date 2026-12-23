/** What a mounted <PaneGroup> reports to its host. */
import { afterEach, beforeAll, expect, test } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import PaneGroup from '../src/PaneGroup.vue'
import type { PaneGroupController } from '../src/usePaneGroup.ts'
import type { PaneIndicatorMenuRequest } from '../src/paneIndicators.ts'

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

function mountGroup(props: Record<string, unknown> = {}, root = 'div') {
  let ctl!: PaneGroupController
  const host = document.createElement(root)
  document.body.appendChild(host)
  const app = createApp({
    render: () =>
      h(PaneGroup, {
        panes: [
          { id: 'nav', mode: 'resizable', collapsible: true, collapsed: true },
          { id: 'main', mode: 'flex' },
        ],
        ref: (i: unknown) => i && (ctl = (i as { controller: PaneGroupController }).controller),
        ...props,
      }),
  })
  app.mount(host)
  mounted = { app, host }
  return { ctl, host }
}

test('hiding a pane while it peeks reports the peek closed, once', async () => {
  const events: [string, boolean][] = []
  const { ctl } = mountGroup({
    indicatorDefault: 'peek',
    onPeek: (id: string, open: boolean) => events.push([id, open]),
  })
  ctl.setPeeking('nav')
  await nextTick()
  ctl.hide('nav')
  await nextTick()
  expect(events).toEqual([
    ['nav', true],
    ['nav', false],
  ])
})

test('unmounting the group while a pane peeks reports the peek closed', async () => {
  const events: [string, boolean][] = []
  const { ctl } = mountGroup({
    indicatorDefault: 'peek',
    onPeek: (id: string, open: boolean) => events.push([id, open]),
  })
  ctl.setPeeking('nav')
  await nextTick()
  mounted!.app.unmount()
  mounted!.host.remove()
  mounted = null
  expect(events).toEqual([
    ['nav', true],
    ['nav', false],
  ])
})

test('hiding a pane that does not peek reports nothing', async () => {
  const events: [string, boolean][] = []
  const { ctl } = mountGroup({
    indicatorDefault: 'peek',
    onPeek: (id: string, open: boolean) => events.push([id, open]),
  })
  ctl.hide('nav')
  await nextTick()
  expect(events).toEqual([])
})

test('an override that names an unregistered style is not reported as one', async () => {
  const requests: PaneIndicatorMenuRequest[] = []
  const { ctl, host } = mountGroup({
    onIndicatorMenu: (request: PaneIndicatorMenuRequest) => requests.push(request),
  })
  const openMenu = async () => {
    host
      .querySelector('[data-pane-indicator]')!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await nextTick()
    return document
      .querySelector('[data-pane-menu-style="__inherit"]')!
      .getAttribute('aria-checked')
  }

  ctl.setIndicatorOverride('nav', 'from-an-older-build')
  expect(await openMenu()).toBe('true')
  expect(requests[0]).toMatchObject({ current: 'spine', overridden: false })

  ctl.setIndicatorOverride('nav', 'tab')
  expect(await openMenu()).toBe('false')
  expect(requests[1]).toMatchObject({ current: 'tab', overridden: true })
})

test('no button of a group submits a form around it', () => {
  const { host } = mountGroup({}, 'form')
  const types = [...host.querySelectorAll('button')].map((button) => button.type)
  expect(types.length).toBeGreaterThan(1)
  expect(types.filter((type) => type !== 'button')).toEqual([])
})
