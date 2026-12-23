/**
 * `DsDisclosure` state rules: empty vs. summary content decides the
 * collapsed label/hint, the body and footer slots only render while open
 * (`actions` renders either way, outside the toggle), persistence is
 * scoped to `persistKey`, and a missing key never touches storage.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { h, nextTick, reactive } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import DsDisclosure from '../../app/components/DsDisclosure.vue'

beforeEach(() => localStorage.clear())
afterEach(() => localStorage.clear())

function click(el: Element) {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

describe('DsDisclosure', () => {
  test('empty content reads "Add <title>" with the empty hint, collapsed by default', () => {
    const mounted = mountComponent(DsDisclosure, { emptyHint: 'Nothing here yet.' })

    expect(mounted.host.textContent).toContain('Add details')
    expect(mounted.host.textContent).toContain('Nothing here yet.')
    expect(mounted.host.querySelector('button')?.getAttribute('aria-expanded')).toBe('false')

    mounted.unmount()
  })

  test('non-empty summary reads the title and the summary text', () => {
    const mounted = mountComponent(DsDisclosure, { summary: 'First line of the content.' })

    expect(mounted.host.textContent).toContain('Details')
    expect(mounted.host.textContent).toContain('First line of the content.')
    expect(mounted.host.textContent).not.toContain('Add details')

    mounted.unmount()
  })

  test('the default slot only renders while open', async () => {
    const mounted = mountComponent(
      DsDisclosure,
      { summary: 'Has content' },
      { default: () => h('div', { 'data-test': 'editor' }, 'editor here') },
    )

    expect(mounted.host.querySelector('[data-test="editor"]')).toBeNull()

    click(mounted.host.querySelector('button')!)
    await nextTick()
    expect(mounted.host.querySelector('[data-test="editor"]')).not.toBeNull()

    click(mounted.host.querySelector('button')!)
    await nextTick()
    expect(mounted.host.querySelector('[data-test="editor"]')).toBeNull()

    mounted.unmount()
  })

  test('the footer slot only renders while open, even when supplied', async () => {
    const mounted = mountComponent(
      DsDisclosure,
      { summary: 'Has content' },
      { footer: () => h('span', { 'data-test': 'footer' }, 'Saved') },
    )

    expect(mounted.host.querySelector('[data-test="footer"]')).toBeNull()

    click(mounted.host.querySelector('button')!)
    await nextTick()
    expect(mounted.host.querySelector('[data-test="footer"]')).not.toBeNull()

    mounted.unmount()
  })

  test('the actions slot renders while collapsed, outside the toggle button', () => {
    const mounted = mountComponent(
      DsDisclosure,
      { summary: 'Has content' },
      { actions: () => h('button', { 'data-test': 'copy' }, 'Copy') },
    )

    const action = mounted.host.querySelector('[data-test="copy"]')
    expect(action).not.toBeNull()
    expect(action!.closest('[aria-expanded]')).toBeNull()

    mounted.unmount()
  })

  test('a persistKey remembers open state across mounts', async () => {
    const first = mountComponent(DsDisclosure, { persistKey: 'plugin-core', summary: 'x' })
    click(first.host.querySelector('button')!)
    await nextTick()
    expect(first.host.querySelector('button')?.getAttribute('aria-expanded')).toBe('true')
    first.unmount()

    const second = mountComponent(DsDisclosure, { persistKey: 'plugin-core', summary: 'x' })
    expect(second.host.querySelector('button')?.getAttribute('aria-expanded')).toBe('true')
    second.unmount()
  })

  test('two different persistKeys never share state', async () => {
    const a = mountComponent(DsDisclosure, { persistKey: 'marketplace-acme', summary: 'x' })
    click(a.host.querySelector('button')!)
    await nextTick()
    a.unmount()

    const b = mountComponent(DsDisclosure, { persistKey: 'marketplace-other', summary: 'x' })
    expect(b.host.querySelector('button')?.getAttribute('aria-expanded')).toBe('false')
    b.unmount()
  })

  test('a persistKey change on a mounted disclosure reads the new key and writes only there', async () => {
    localStorage.setItem('osdlc.ds-disclosure.market-a', '1')
    localStorage.setItem('osdlc.ds-disclosure.market-b', '0')
    const props = reactive({ persistKey: 'market-a', summary: 'x' })
    const mounted = mountComponent(DsDisclosure, props)
    const button = () => mounted.host.querySelector('button')!
    expect(button().getAttribute('aria-expanded')).toBe('true')

    props.persistKey = 'market-b'
    await nextTick()
    expect(button().getAttribute('aria-expanded')).toBe('false')

    click(button())
    await nextTick()
    expect(button().getAttribute('aria-expanded')).toBe('true')
    expect(localStorage.getItem('osdlc.ds-disclosure.market-b')).toBe('1')
    expect(localStorage.getItem('osdlc.ds-disclosure.market-a')).toBe('1')

    mounted.unmount()
  })

  test("a persistKey change does not save the new key's starting state", async () => {
    localStorage.setItem('osdlc.ds-disclosure.market-a', '1')
    const props = reactive({ persistKey: 'market-a', summary: 'x' })
    const mounted = mountComponent(DsDisclosure, props)

    props.persistKey = 'market-b'
    await nextTick()
    expect(mounted.host.querySelector('button')?.getAttribute('aria-expanded')).toBe('false')
    expect(localStorage.getItem('osdlc.ds-disclosure.market-b')).toBeNull()

    mounted.unmount()
  })

  test('no persistKey means no storage write and no remembered state', async () => {
    const first = mountComponent(DsDisclosure, { summary: 'x' })
    click(first.host.querySelector('button')!)
    await nextTick()
    first.unmount()

    expect(localStorage.length).toBe(0)

    const second = mountComponent(DsDisclosure, { summary: 'x' })
    expect(second.host.querySelector('button')?.getAttribute('aria-expanded')).toBe('false')
    second.unmount()
  })

  test('a new persistKey on a mounted disclosure reads that key, and writes nothing', async () => {
    localStorage.setItem('osdlc.ds-disclosure.A', '1')
    localStorage.setItem('osdlc.ds-disclosure.B', '0')
    const props = reactive<Record<string, unknown>>({ persistKey: 'A', summary: 'x' })
    const mounted = mountComponent(DsDisclosure, props)
    const expanded = () => mounted.host.querySelector('button')!.getAttribute('aria-expanded')
    expect(expanded()).toBe('true')

    props.persistKey = 'B'
    await nextTick()
    expect(expanded()).toBe('false')

    props.persistKey = 'C'
    await nextTick()
    expect(expanded()).toBe('false')
    expect(localStorage.getItem('osdlc.ds-disclosure.C')).toBeNull()
    expect(localStorage.getItem('osdlc.ds-disclosure.A')).toBe('1')

    mounted.unmount()
  })
})
