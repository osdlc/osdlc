/** Every kind's control carries the row's name, its description and whether it is invalid. */
import { describe, expect, test } from 'vitest'

import { mountComponent } from '../setup/mountComponent'
import DsPropertyInput from '../../app/components/DsPropertyInput.vue'

describe('DsPropertyInput', () => {
  test.each([
    ['text', 'x'],
    ['number', '3'],
    ['date', '2026-09-07'],
    ['datetime', '2026-09-07T01:00:00Z'],
    ['list', ['a']],
    ['checkbox', true],
    ['yaml', 'a: 1'],
  ])('a %s says its name, its description and that it is invalid', (kind, modelValue) => {
    const attributes = (invalid: boolean) => {
      const mounted = mountComponent(DsPropertyInput, {
        kind,
        modelValue,
        label: 'Value of x',
        describedby: 'why',
        invalid,
      })
      const control = mounted.host.querySelector('input, textarea, [role="switch"]')!
      const read = ['aria-label', 'aria-describedby', 'aria-invalid'].map((name) =>
        control.getAttribute(name),
      )
      mounted.unmount()
      return read
    }
    expect(attributes(true)).toEqual(['Value of x', 'why', 'true'])
    expect(attributes(false).slice(0, 2)).toEqual(['Value of x', 'why'])
    expect(attributes(false)[2]).not.toBe('true')
  })
})
