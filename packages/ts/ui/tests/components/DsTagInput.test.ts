/**
 * The tag input acts on Enter, comma and Backspace-on-empty. While an input
 * method editor is composing, those keys belong to the IME: Backspace deletes a
 * pending character and Enter accepts a candidate. `v-model` does not update
 * during a composition, so the field looks empty (or stale) to the component
 * then, and acting on the key would delete or add a tag the user never asked for.
 */
import { describe, expect, test } from 'vitest'
import { nextTick } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import DsTagInput from '../../app/components/DsTagInput.vue'

function keydown(target: Element, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

describe('DsTagInput keyboard', () => {
  test('Backspace on an empty field removes the last tag', async () => {
    const updates: string[][] = []
    const mounted = mountComponent(DsTagInput, {
      modelValue: ['alpha', 'beta'],
      'onUpdate:modelValue': (value: string[]) => updates.push(value),
    })

    keydown(mounted.host.querySelector('input')!, 'Backspace')
    await nextTick()

    expect(updates).toEqual([['alpha']])

    mounted.unmount()
  })

  test('keys that feed an IME composition leave the tags alone', async () => {
    const updates: string[][] = []
    const mounted = mountComponent(DsTagInput, {
      modelValue: ['alpha', 'beta'],
      'onUpdate:modelValue': (value: string[]) => updates.push(value),
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    input.value = 'にほ'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    keydown(input, 'Backspace', { isComposing: true })
    // The keydown that closes a composition can carry `isComposing: false`
    // with `keyCode` still 229.
    keydown(input, 'Enter', { keyCode: 229 })
    keydown(input, ',', { isComposing: true })
    await nextTick()

    expect(updates).toEqual([])

    mounted.unmount()
  })
})

async function type(input: HTMLInputElement, value: string): Promise<void> {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

describe('DsTagInput IME', () => {
  test('Enter adds the typed tag', async () => {
    const emitted: string[][] = []
    const mounted = mountComponent(DsTagInput, {
      modelValue: [],
      'onUpdate:modelValue': (value: string[]) => emitted.push(value),
    })
    const input = mounted.host.querySelector('input')!
    await type(input, 'abc')

    keydown(input, 'Enter')
    await nextTick()

    expect(emitted).toEqual([['abc']])
    mounted.unmount()
  })

  test('Enter that confirms an IME composition adds nothing and is left to the IME', async () => {
    const emitted: string[][] = []
    const mounted = mountComponent(DsTagInput, {
      modelValue: [],
      'onUpdate:modelValue': (value: string[]) => emitted.push(value),
    })
    const input = mounted.host.querySelector('input')!
    await type(input, 'abc')

    const event = keydown(input, 'Enter', { isComposing: true })
    await nextTick()

    expect(event.defaultPrevented).toBe(false)
    expect(emitted).toEqual([])
    expect(input.value).toBe('abc')
    mounted.unmount()
  })
})

describe('DsTagInput disabled', () => {
  test('the frame around the field says it is disabled', () => {
    const mounted = mountComponent(DsTagInput, { modelValue: ['alpha'], disabled: true })
    const frame = mounted.host.querySelector('[aria-disabled="true"]')

    expect(frame?.contains(mounted.host.querySelector('input'))).toBe(true)

    mounted.unmount()
  })

  test('an enabled field has no aria-disabled', () => {
    const mounted = mountComponent(DsTagInput, { modelValue: ['alpha'] })

    expect(mounted.host.querySelector('[aria-disabled]')).toBeNull()

    mounted.unmount()
  })
})
