/**
 * `DsListRow` mounted for real through the `.vue` preload. The row has two
 * hand-copied arms — an `<li>` wrapping the anchor or the `role="button"` row,
 * and a plain `<li>` otherwise — and `disabled` has to mean the same thing in both.
 *
 * `NuxtLink` is a stand-in that renders the `<a href>` the real one renders;
 * that href IS the navigation vector, so its presence or absence is what the
 * assertions read.
 */
import { afterEach, describe, expect, test } from 'vitest'
import { createApp, defineComponent, h, type App } from 'vue'

const DsListRow = (await import('../app/components/DsListRow.vue')).default

const NuxtLinkStub = defineComponent({
  name: 'NuxtLink',
  props: { to: { type: [String, Object], default: '' } },
  setup(props, { slots }) {
    return () => h('a', { href: typeof props.to === 'string' ? props.to : '#' }, slots.default?.())
  },
})

let mounted: { app: App; host: HTMLElement } | null = null

afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
})

function mountRow(props: Record<string, unknown>) {
  const clicks: unknown[] = []
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () => h('ul', [h(DsListRow, { ...props, onClick: (e: unknown) => clicks.push(e) })]),
  })
  app.component('NuxtLink', NuxtLinkStub)
  app.config.warnHandler = () => {}
  app.mount(host)
  mounted = { app, host }
  return { host, clicks }
}

describe('DsListRow disabled', () => {
  test('a disabled link row offers nothing to navigate through', () => {
    const { host, clicks } = mountRow({ to: '/apps/sites/foo', disabled: true, title: 'Foo' })

    expect(host.querySelector('[href]')).toBeNull()
    expect(host.textContent).toContain('Foo')
    expect(host.querySelector('li')?.getAttribute('aria-disabled')).toBe('true')

    host.querySelector('li')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(clicks).toEqual([])
  })

  test('an enabled link row still renders the anchor', () => {
    const { host } = mountRow({ to: '/apps/sites/foo', title: 'Foo' })

    expect(host.querySelector('a')?.getAttribute('href')).toBe('/apps/sites/foo')
  })
})

describe('DsListRow interactive', () => {
  function key(target: Element, k: string): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
    target.dispatchEvent(event)
    return event
  }

  test('the row is a button inside a list item, so the list holds only list items', () => {
    const { host } = mountRow({ interactive: true, title: 'Flow' })
    const item = host.querySelector('ul > li')!

    expect(item.hasAttribute('role')).toBe(false)
    expect(item.querySelector('[role="button"]')?.getAttribute('tabindex')).toBe('0')
  })

  test("a caller's attribute lands on the row, not on its list item", () => {
    const { host } = mountRow({ interactive: true, title: 'Flow', 'data-adopt-step': 'git' })

    expect(host.querySelector('[role="button"]')?.getAttribute('data-adopt-step')).toBe('git')
    expect(host.querySelector('li')?.hasAttribute('data-adopt-step')).toBe(false)
  })

  test('Space activates a role="button" row, as Enter does, and does not scroll', () => {
    const { host, clicks } = mountRow({ interactive: true, title: 'Flow' })
    const row = host.querySelector('[role="button"]')!

    const space = key(row, ' ')
    key(row, 'Enter')

    expect(clicks.length).toBe(2)
    expect(space.defaultPrevented).toBe(true)
  })

  test('Space on a non-interactive row is left to the browser', () => {
    const { host, clicks } = mountRow({ title: 'Flow' })

    const space = key(host.querySelector('li')!, ' ')

    expect(clicks).toEqual([])
    expect(space.defaultPrevented).toBe(false)
  })
})
