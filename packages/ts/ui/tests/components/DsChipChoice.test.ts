/**
 * The row is ONE tab stop, which means the roving `tabindex` and the arrow
 * handler have to agree: exactly one chip is tabbable at a time, and it is
 * the one the arrows last moved to.
 */
import { describe, expect, test } from 'vitest'
import { nextTick, reactive } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import DsChipChoice from '../../app/components/DsChipChoice.vue'

const SET_TYPES = [
  { value: 'working', label: 'Working' },
  { value: 'warmup', label: 'Warm-up' },
  { value: 'drop', label: 'Drop' },
]

function keydown(target: Element, key: string) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

function tabbable(host: HTMLElement): string[] {
  return [...host.querySelectorAll('button')]
    .filter((chip) => chip.getAttribute('tabindex') === '0')
    .map((chip) => chip.textContent?.trim() ?? '')
}

describe('DsChipChoice', () => {
  test('exactly one chip is tabbable, and it starts on the chosen one', () => {
    const mounted = mountComponent(DsChipChoice, {
      options: SET_TYPES,
      label: 'Set type',
      modelValue: 'drop',
    })

    expect(tabbable(mounted.host)).toEqual(['Drop'])

    mounted.unmount()
  })

  test('with nothing chosen the tab stop is the first chip', () => {
    const mounted = mountComponent(DsChipChoice, { options: SET_TYPES, label: 'Set type' })

    expect(tabbable(mounted.host)).toEqual(['Working'])

    mounted.unmount()
  })

  test('the arrows move the tab stop and wrap', async () => {
    const mounted = mountComponent(DsChipChoice, { options: SET_TYPES, label: 'Set type' })
    const row = mounted.host.querySelector('[role="group"]')!

    expect(keydown(row, 'ArrowRight').defaultPrevented).toBe(true)
    await nextTick()
    expect(tabbable(mounted.host)).toEqual(['Warm-up'])

    keydown(row, 'ArrowLeft')
    keydown(row, 'ArrowLeft')
    await nextTick()
    expect(tabbable(mounted.host)).toEqual(['Drop'])

    keydown(row, 'Home')
    await nextTick()
    expect(tabbable(mounted.host)).toEqual(['Working'])

    keydown(row, 'End')
    await nextTick()
    expect(tabbable(mounted.host)).toEqual(['Drop'])

    mounted.unmount()
  })

  test('Space and Enter are left to the chip’s own button', () => {
    const mounted = mountComponent(DsChipChoice, { options: SET_TYPES, label: 'Set type' })
    const row = mounted.host.querySelector('[role="group"]')!

    expect(keydown(row, ' ').defaultPrevented).toBe(false)
    expect(keydown(row, 'Enter').defaultPrevented).toBe(false)

    mounted.unmount()
  })

  test('a single choice emits the value, and picking it again clears it', async () => {
    const emitted: (string | string[] | null)[] = []
    const mounted = mountComponent(DsChipChoice, {
      options: SET_TYPES,
      label: 'Set type',
      modelValue: 'warmup',
      'onUpdate:modelValue': (value: string | string[] | null) => emitted.push(value),
    })

    const chips = [...mounted.host.querySelectorAll('button')]
    chips[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    chips[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()

    expect(emitted).toEqual(['working', null])

    mounted.unmount()
  })

  test('a multiple choice adds and removes from an array', async () => {
    const emitted: (string | string[] | null)[] = []
    const mounted = mountComponent(DsChipChoice, {
      options: SET_TYPES,
      label: 'Lap kinds',
      multiple: true,
      modelValue: ['warmup'],
      'onUpdate:modelValue': (value: string | string[] | null) => emitted.push(value),
    })

    const chips = [...mounted.host.querySelectorAll('button')]
    chips[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    chips[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()

    expect(emitted).toEqual([['warmup', 'working'], []])

    mounted.unmount()
  })

  test('a disabled chip does not toggle', async () => {
    const emitted: (string | string[] | null)[] = []
    const mounted = mountComponent(DsChipChoice, {
      options: [...SET_TYPES, { value: 'amrap', label: 'AMRAP', disabled: true }],
      label: 'Set type',
      'onUpdate:modelValue': (value: string | string[] | null) => emitted.push(value),
    })

    const chips = [...mounted.host.querySelectorAll('button')]
    chips[3]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()

    expect(emitted).toEqual([])

    mounted.unmount()
  })

  test('shrinking the options keeps one tab stop, on the new answer', async () => {
    const props = reactive<Record<string, unknown>>({
      options: [
        { value: 'a', label: 'A' },
        { value: 'b', label: 'B' },
        { value: 'c', label: 'C' },
        { value: 'd', label: 'D' },
      ],
      label: 'Portion',
      modelValue: 'd',
    })
    const mounted = mountComponent(DsChipChoice, props)
    expect(tabbable(mounted.host)).toEqual(['D'])

    props.options = [
      { value: 'x', label: 'X' },
      { value: 'y', label: 'Y' },
    ]
    props.modelValue = 'y'
    await nextTick()

    expect(tabbable(mounted.host)).toEqual(['Y'])

    mounted.unmount()
  })

  test('a parent re-render with an equal options array keeps the arrowed chip', async () => {
    const props = reactive<Record<string, unknown>>({
      options: SET_TYPES.map((option) => ({ ...option })),
      label: 'Set type',
      modelValue: 'working',
    })
    const mounted = mountComponent(DsChipChoice, props)
    const row = mounted.host.querySelector('[role="group"]')!
    const chips = [...mounted.host.querySelectorAll('button')]
    chips[0]!.focus()
    keydown(row, 'ArrowRight')
    await nextTick()
    chips[1]!.blur()

    // What a parent's inline array literal passes on every render: a new array with the same chips.
    props.options = SET_TYPES.map((option) => ({ ...option }))
    await nextTick()

    expect(tabbable(mounted.host)).toEqual(['Warm-up'])

    mounted.unmount()
  })

  test('an arrow press skips a disabled chip', async () => {
    const mounted = mountComponent(DsChipChoice, {
      options: [
        { value: 'both', label: 'Both' },
        { value: 'usda', label: 'USDA', disabled: true },
        { value: 'off', label: 'OFF' },
      ],
      label: 'Sources',
    })
    const row = mounted.host.querySelector('[role="group"]')!
    const chips = [...mounted.host.querySelectorAll('button')]
    chips[0]!.focus()

    keydown(row, 'ArrowRight')
    await nextTick()

    expect(tabbable(mounted.host)).toEqual(['OFF'])
    expect(document.activeElement).toBe(chips[2])

    mounted.unmount()
  })

  test('End and Home skip disabled chips at the ends', async () => {
    const mounted = mountComponent(DsChipChoice, {
      options: [
        { value: 'off', label: 'Off', disabled: true },
        ...SET_TYPES,
        { value: 'amrap', label: 'AMRAP', disabled: true },
      ],
      label: 'Set type',
    })
    const row = mounted.host.querySelector('[role="group"]')!

    expect(tabbable(mounted.host)).toEqual(['Working'])

    keydown(row, 'End')
    await nextTick()
    expect(tabbable(mounted.host)).toEqual(['Drop'])

    keydown(row, 'Home')
    await nextTick()
    expect(tabbable(mounted.host)).toEqual(['Working'])

    mounted.unmount()
  })
})
