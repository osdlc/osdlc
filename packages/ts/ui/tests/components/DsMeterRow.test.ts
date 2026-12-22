/**
 * The bar is the only thing this component computes: a fraction clamped to
 * 0–1, an empty track for `null`, and a fill colour that is a status token
 * rather than a literal.
 */
import { describe, expect, test } from 'vitest'

import { mountComponent } from '../setup/mountComponent'
import DsMeterRow from '../../app/components/DsMeterRow.vue'

function fillOf(host: HTMLElement): HTMLElement | null {
  return host.querySelector('[role="progressbar"] > div')
}

describe('DsMeterRow', () => {
  test('a fraction outside 0–1 is clamped, not rendered as an overflowing bar', () => {
    const over = mountComponent(DsMeterRow, { label: 'Quads', value: '18 sets', fraction: 1.4 })
    expect(fillOf(over.host)?.style.width).toBe('100%')
    over.unmount()

    const under = mountComponent(DsMeterRow, { label: 'Quads', value: '0 sets', fraction: -0.2 })
    expect(fillOf(under.host)?.style.width).toBe('0%')
    under.unmount()
  })

  test('null renders an empty track — not the same picture as zero', () => {
    const unknown = mountComponent(DsMeterRow, { label: 'Quads', value: '—', fraction: null })
    expect(fillOf(unknown.host)).toBeNull()
    expect(unknown.host.querySelector('[role="progressbar"]')).not.toBeNull()
    unknown.unmount()

    const zero = mountComponent(DsMeterRow, { label: 'Quads', value: '0 sets', fraction: 0 })
    expect(fillOf(zero.host)?.style.width).toBe('0%')
    zero.unmount()
  })

  test('valueText replaces a mark such as "…" for a screen reader', () => {
    const r = mountComponent(DsMeterRow, {
      label: 'Properties',
      value: '…',
      valueText: 'Still loading',
      fraction: null,
    })
    const bar = r.host.querySelector('[role="progressbar"]')!
    expect(bar.getAttribute('aria-valuetext')).toBe('Still loading')
    expect(r.host.querySelector('.sr-only')?.textContent).toBe('Still loading')
    expect(r.host.querySelector('[aria-hidden="true"]')?.textContent?.trim()).toBe('…')
    r.unmount()
  })

  test('the fill colour is a status token, never a literal', () => {
    const good = mountComponent(DsMeterRow, {
      label: 'Protein',
      value: '140 g',
      fraction: 0.9,
      status: 'success',
    })
    expect(fillOf(good.host)?.style.backgroundColor).toBe('var(--ds-status-success)')
    good.unmount()

    const plain = mountComponent(DsMeterRow, { label: 'Protein', value: '140 g', fraction: 0.9 })
    expect(fillOf(plain.host)?.style.backgroundColor).toBe('var(--ds-text-muted)')
    plain.unmount()
  })

  test('the track carries the value for a screen reader', () => {
    const mounted = mountComponent(DsMeterRow, {
      label: 'Quads',
      value: '18 sets',
      fraction: 0.62,
      caption: 'of 29',
    })
    const track = mounted.host.querySelector('[role="progressbar"]')!
    expect(track.getAttribute('aria-valuenow')).toBe('0.62')
    expect(track.getAttribute('aria-valuetext')).toBe('18 sets')
    expect(mounted.host.textContent).toContain('of 29')
    mounted.unmount()
  })
})
