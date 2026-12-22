/**
 * The stand-ins in `FORM_STUBS` are what a suite types into and picks from, so they must take a
 * value and emit what the person did, as the Nuxt UI components do.
 */
import { describe, expect, test } from 'vitest'

import { mountComponent } from '../setup/mountComponent'
import { FORM_STUBS } from '../../src/testing/stubs'

describe('stubs', () => {
  test('a text box and a choice emit what was typed and picked', () => {
    const typed: unknown[] = []
    const box = mountComponent(FORM_STUBS.UInput!, {
      modelValue: 'Bread',
      'onUpdate:modelValue': (value: unknown) => typed.push(value),
    })
    const input = box.host.querySelector('input')!
    expect(input.value).toBe('Bread')
    input.value = 'Rye'
    input.dispatchEvent(new Event('input'))
    expect(typed).toEqual(['Rye'])
    box.unmount()

    const picked: unknown[] = []
    const choice = mountComponent(FORM_STUBS.USelect!, {
      modelValue: 2,
      items: [{ label: 'One', value: 1 }, { label: 'Two', value: 2 }, 'three'],
      'onUpdate:modelValue': (value: unknown) => picked.push(value),
    })
    const select = choice.host.querySelector('select')!
    expect([...select.options].map((o) => o.textContent)).toEqual(['One', 'Two', 'three'])
    expect(select.selectedOptions[0]?.textContent).toBe('Two')
    expect([...select.options].map((o) => o.value)).toEqual(['1', '2', 'three'])
    select.value = 'three'
    select.dispatchEvent(new Event('change'))
    select.value = '1'
    select.dispatchEvent(new Event('change'))
    expect(picked).toEqual(['three', 1])
    choice.unmount()
  })

  test('a button draws its label when its slot draws nothing, and else its slot', () => {
    const button = (slots: Record<string, () => unknown>) => {
      const mounted = mountComponent(FORM_STUBS.UButton!, { label: 'Save' }, slots)
      const text = mounted.host.querySelector('button')!.textContent
      mounted.unmount()
      return text
    }
    expect(button({})).toBe('Save')
    // `DsButton` always gives a slot; an empty one draws the label.
    expect(button({ default: () => [] })).toBe('Save')
    expect(button({ default: () => 'Discard' })).toBe('Discard')
  })
})
