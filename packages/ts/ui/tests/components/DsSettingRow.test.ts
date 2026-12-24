import { describe, expect, test } from 'vitest'
import { h } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import DsSettingRow from '../../app/components/DsSettingRow.vue'

describe('DsSettingRow', () => {
  test('the default slot gets labelledBy, the id of the label', () => {
    const mounted = mountComponent(
      DsSettingRow,
      { label: 'Theme' },
      {
        default: ((slot: { labelledBy?: string }) =>
          h('input', { 'aria-labelledby': slot.labelledBy })) as () => unknown,
      },
    )
    const id = mounted.host.querySelector('input')!.getAttribute('aria-labelledby')!
    const label = mounted.host.querySelector(`#${CSS.escape(id ?? '')}`)

    expect(id).toBeTruthy()
    expect(label?.tagName).toBe('P')
    expect(label?.textContent?.trim()).toBe('Theme')

    mounted.unmount()
  })

  test('is a group labelled by its label, not disabled by default', () => {
    const mounted = mountComponent(DsSettingRow, { label: 'Theme' })
    const row = mounted.host.querySelector('[role="group"]')!

    const labelId = row.getAttribute('aria-labelledby')!
    expect(mounted.host.querySelector(`#${CSS.escape(labelId)}`)?.textContent).toContain('Theme')
    expect(row.hasAttribute('aria-disabled')).toBe(false)
    expect(row.classList.contains('opacity-50')).toBe(false)

    mounted.unmount()
  })

  test('disabled sets aria-disabled and keeps the dim', () => {
    const mounted = mountComponent(DsSettingRow, { label: 'Theme', disabled: true })
    const row = mounted.host.querySelector('[role="group"]')!

    expect(row.getAttribute('aria-disabled')).toBe('true')
    expect(row.classList.contains('opacity-50')).toBe(true)

    mounted.unmount()
  })

  test('inset false, wrap, busy and #below: the row for a padded body', () => {
    const mounted = mountComponent(
      DsSettingRow,
      {
        label: 'Start at login',
        description: 'Starts when you log in.',
        inset: false,
        wrap: true,
        busy: true,
      },
      {
        default: ((slot: { describedBy?: string }) =>
          h('button', { role: 'switch', 'aria-describedby': slot.describedBy })) as () => unknown,
        below: () => h('p', { role: 'alert' }, 'The server did not answer.'),
      },
    )
    const row = mounted.host.querySelector('[role="group"]')!

    expect(row.className).not.toMatch(/\bp[xy]?-\d/)
    expect(mounted.host.querySelector('.truncate')).toBeNull()
    expect(row.getAttribute('aria-busy')).toBe('true')
    // The spinner is drawn before the control.
    const control = row.querySelector('[role="switch"]')!
    const spinner = row.querySelector('i')!
    expect(spinner.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The error is the row's last part, on a line of its own.
    const alert = row.querySelector('[role="alert"]')!
    expect(row.lastElementChild?.contains(alert)).toBe(true)
    expect(row.lastElementChild?.classList.contains('basis-full')).toBe(true)
    // The control is described by the description.
    const describedBy = control.getAttribute('aria-describedby')!
    expect(mounted.host.querySelector(`#${CSS.escape(describedBy)}`)?.textContent?.trim()).toBe(
      'Starts when you log in.',
    )

    mounted.unmount()
  })

  test('by default: padded, truncating, not busy, no line below', () => {
    const mounted = mountComponent(
      DsSettingRow,
      { label: 'Theme' },
      {
        default: ((slot: { describedBy?: string }) =>
          h('button', { 'data-described-by': String(slot.describedBy) })) as () => unknown,
      },
    )
    const row = mounted.host.querySelector('[role="group"]')!

    expect(row.classList.contains('px-4')).toBe(true)
    expect(row.classList.contains('py-3')).toBe(true)
    expect(mounted.host.querySelector('.truncate')).not.toBeNull()
    expect(row.hasAttribute('aria-busy')).toBe(false)
    expect(row.querySelector('i')).toBeNull()
    expect(row.querySelector('.basis-full')).toBeNull()
    // With no description there is nothing to describe the control by.
    expect(row.querySelector('button')?.getAttribute('data-described-by')).toBe('undefined')

    mounted.unmount()
  })
})
