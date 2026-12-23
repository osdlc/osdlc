/**
 * What the field shows and what it emits are different numbers, and that is
 * the whole component. These pin the seam: typed units land in the canonical
 * unit whatever the field is displaying, and a step is a step in the DISPLAY
 * unit — a 2.5 lb press on a pound field, not 2.5 grams.
 */
import { describe, expect, test } from 'vitest'
import { nextTick, reactive } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import DsNumberStepper from '../../app/components/DsNumberStepper.vue'

function keydown(target: Element, key: string) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

async function type(input: HTMLInputElement, value: string): Promise<void> {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

describe('DsNumberStepper — typed text', () => {
  test('each commit says whether it left text that reads as no number', async () => {
    const emitted: (number | null)[] = []
    const unreadable: boolean[] = []
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'count',
      modelValue: 3,
      'onUpdate:modelValue': (value: number | null) => emitted.push(value),
      onUnreadable: (left: boolean) => unreadable.push(left),
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, 'abc')
    input.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(unreadable).toEqual([true])
    expect(emitted).toEqual([])
    expect(input.value).toBe('abc')

    await type(input, '4')
    keydown(input, 'Enter')
    await nextTick()
    expect(unreadable).toEqual([true, false])
    expect(emitted).toEqual([4])

    mounted.unmount()
  })

  test('a typed unit wins over the field’s unit', async () => {
    const emitted: (number | null)[] = []
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'grams',
      unit: 'kg',
      'onUpdate:modelValue': (value: number | null) => emitted.push(value),
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, '135lb')
    keydown(input, 'Enter')
    await nextTick()

    expect(emitted).toEqual([61235])
    // Rewritten from the committed value, so the field shows what was stored.
    expect(input.value).toBe('61.235')

    mounted.unmount()
  })

  test('a bare number is read in the field’s unit', async () => {
    const emitted: (number | null)[] = []
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'grams',
      unit: 'kg',
      'onUpdate:modelValue': (value: number | null) => emitted.push(value),
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, '60')
    keydown(input, 'Enter')
    await nextTick()

    expect(emitted).toEqual([60000])

    mounted.unmount()
  })

  test('a clock time lands as seconds', async () => {
    const emitted: (number | null)[] = []
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'seconds',
      unit: 's',
      'onUpdate:modelValue': (value: number | null) => emitted.push(value),
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, '2:30')
    keydown(input, 'Enter')
    await nextTick()

    expect(emitted).toEqual([150])

    mounted.unmount()
  })

  test('unreadable text emits nothing and stays in the field', async () => {
    const emitted: (number | null)[] = []
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'grams',
      unit: 'kg',
      'onUpdate:modelValue': (value: number | null) => emitted.push(value),
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, 'heavy')
    input.dispatchEvent(new Event('blur', { bubbles: true }))
    await nextTick()

    expect(emitted).toEqual([])
    expect(input.value).toBe('heavy')

    mounted.unmount()
  })

  test('an emptied field clears the value', async () => {
    const emitted: (number | null)[] = []
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'count',
      modelValue: 8,
      'onUpdate:modelValue': (value: number | null) => emitted.push(value),
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    expect(input.value).toBe('8')
    await type(input, '')
    input.dispatchEvent(new Event('blur', { bubbles: true }))
    await nextTick()

    expect(emitted).toEqual([null])

    mounted.unmount()
  })
})

describe('DsNumberStepper — precision', () => {
  test('a field spoken to one decimal shows one, not the conversion’s three', async () => {
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'grams',
      unit: 'lb',
      precision: 1,
      modelValue: 60_010,
    })

    // 60.01 kg is 132.29940… lb: three decimals would show the quotient.
    expect((mounted.host.querySelector('input')! as HTMLInputElement).value).toBe('132.3')

    mounted.unmount()
  })

  test('leaving a field untouched does not rewrite the stored value with the rounded text', async () => {
    const emitted: (number | null)[] = []
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'grams',
      unit: 'kg',
      precision: 1,
      modelValue: 61_235,
      'onUpdate:modelValue': (value: number | null) => emitted.push(value),
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    expect(input.value).toBe('61.2')
    input.dispatchEvent(new Event('blur', { bubbles: true }))
    keydown(input, 'Enter')
    await nextTick()

    // 61.2 read back would be 61200 g: 35 g lost for focusing the field.
    expect(emitted).toEqual([])
    expect(input.value).toBe('61.2')

    mounted.unmount()
  })

  test('a blur with no edit leaves the stored value alone', async () => {
    const emitted: (number | null)[] = []
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'grams',
      unit: 'lb',
      precision: 1,
      modelValue: 60_000,
      'onUpdate:modelValue': (value: number | null) => emitted.push(value),
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    // 60 kg is 132.277… lb; re-reading the rounded `132.3` would store 60010 g.
    expect(input.value).toBe('132.3')
    input.dispatchEvent(new Event('blur', { bubbles: true }))
    keydown(input, 'Enter')
    await nextTick()

    expect(emitted).toEqual([])

    mounted.unmount()
  })

  test('retyping the shown value is an edit, and rounds the stored value to it', async () => {
    const emitted: (number | null)[] = []
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'grams',
      unit: 'kg',
      precision: 1,
      modelValue: 61_235,
      'onUpdate:modelValue': (value: number | null) => emitted.push(value),
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, '61.2')
    input.dispatchEvent(new Event('blur', { bubbles: true }))
    await nextTick()

    expect(emitted).toEqual([61_200])

    mounted.unmount()
  })

  test('leaving an untouched field still clamps a stored value outside the bounds', async () => {
    const emitted: (number | null)[] = []
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'count',
      min: 1,
      max: 10,
      modelValue: 25,
      'onUpdate:modelValue': (value: number | null) => emitted.push(value),
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    input.dispatchEvent(new Event('blur', { bubbles: true }))
    await nextTick()

    expect(emitted).toEqual([10])

    mounted.unmount()
  })

  test('the default is the conversion’s own three decimals', async () => {
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'grams',
      unit: 'lb',
      modelValue: 60_010,
    })

    expect((mounted.host.querySelector('input')! as HTMLInputElement).value).toBe('132.299')

    mounted.unmount()
  })
})

describe('DsNumberStepper — stepping', () => {
  test('the arrows step in the display unit, and emit canonical', async () => {
    const emitted: (number | null)[] = []
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'grams',
      unit: 'lb',
      step: 2.5,
      modelValue: 61235,
      'onUpdate:modelValue': (value: number | null) => emitted.push(value),
    })

    const input = mounted.host.querySelector('input')!
    keydown(input, 'ArrowUp')
    await nextTick()

    // 135 lb + 2.5 lb = 137.5 lb, in grams.
    expect(emitted).toEqual([62369])

    mounted.unmount()
  })

  test('ArrowUp steps from the typed text, not the stored value', async () => {
    const emitted: (number | null)[] = []
    const props: Record<string, unknown> = reactive({ canonical: 'count', modelValue: 60 })
    props['onUpdate:modelValue'] = (value: number | null) => {
      emitted.push(value)
      props.modelValue = value
    }
    const mounted = mountComponent(DsNumberStepper, props)
    const input = mounted.host.querySelector('input')!
    await type(input, '70')

    keydown(input, 'ArrowUp')
    await nextTick()

    expect(emitted).toEqual([71])
    expect(input.value).toBe('71')

    mounted.unmount()
  })

  test('ArrowDown keeps the typed text it steps from', async () => {
    const emitted: (number | null)[] = []
    const props: Record<string, unknown> = reactive({ canonical: 'count', modelValue: 60 })
    props['onUpdate:modelValue'] = (value: number | null) => {
      emitted.push(value)
      props.modelValue = value
    }
    const mounted = mountComponent(DsNumberStepper, props)
    const input = mounted.host.querySelector('input')!
    await type(input, '70')

    keydown(input, 'ArrowDown')
    await nextTick()

    expect(emitted).toEqual([69])
    expect(input.value).toBe('69')

    mounted.unmount()
  })

  test('a step from typed text onto the stored value rewrites the field', async () => {
    const emitted: (number | null)[] = []
    const props: Record<string, unknown> = reactive({ canonical: 'count', modelValue: 61 })
    props['onUpdate:modelValue'] = (value: number | null) => {
      emitted.push(value)
      props.modelValue = value
    }
    const mounted = mountComponent(DsNumberStepper, props)
    const input = mounted.host.querySelector('input')!
    await type(input, '60')

    keydown(input, 'ArrowUp')
    await nextTick()

    // 60 + 1 is the 61 already stored: nothing to emit, but the field must
    // show it rather than keep the typed 60 a later blur would commit.
    expect(emitted).toEqual([])
    expect(input.value).toBe('61')

    mounted.unmount()
  })

  test('a step from typed text shows the stepped value before the parent writes it back', async () => {
    const emitted: (number | null)[] = []
    // A parent that saves first and writes `modelValue` later: the prop stays 60.
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'count',
      modelValue: 60,
      'onUpdate:modelValue': (value: number | null) => emitted.push(value),
    })
    const input = mounted.host.querySelector('input')!
    await type(input, '70')

    keydown(input, 'ArrowUp')
    await nextTick()

    expect(emitted).toEqual([71])
    expect(input.value).toBe('71')

    mounted.unmount()
  })

  test('the side buttons step the same way', async () => {
    const emitted: (number | null)[] = []
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'rpe',
      step: 0.5,
      modelValue: 7.5,
      'onUpdate:modelValue': (value: number | null) => emitted.push(value),
    })

    const buttons = mounted.host.querySelectorAll('button')
    expect(buttons.length).toBe(2)
    buttons[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    buttons[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()

    expect(emitted).toEqual([7, 8])

    mounted.unmount()
  })

  test('stepping from unset starts at zero', async () => {
    const emitted: (number | null)[] = []
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'count',
      step: 1,
      'onUpdate:modelValue': (value: number | null) => emitted.push(value),
    })

    keydown(mounted.host.querySelector('input')!, 'ArrowUp')
    await nextTick()

    expect(emitted).toEqual([1])

    mounted.unmount()
  })

  test('min and max clamp the canonical value', async () => {
    const emitted: (number | null)[] = []
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'rpe',
      step: 1,
      min: 6,
      max: 10,
      // 6.5 rather than 6 so the down-step actually crosses the floor and the
      // clamp has something to do.
      modelValue: 6.5,
      'onUpdate:modelValue': (value: number | null) => emitted.push(value),
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    keydown(input, 'ArrowDown')
    await nextTick()
    await type(input, '99')
    keydown(input, 'Enter')
    await nextTick()

    expect(emitted).toEqual([6, 10])

    mounted.unmount()
  })
})

describe('DsNumberStepper — attributes', () => {
  test('a data hook lands on the input and a class stays on the wrapper', () => {
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'grams',
      unit: 'kg',
      class: 'w-24',
      'data-weight': '',
    })

    const input = mounted.host.querySelector('input')! as HTMLInputElement
    expect(input.hasAttribute('data-weight')).toBe(true)
    expect(input.classList.contains('w-24')).toBe(false)
    expect(mounted.host.firstElementChild!.classList.contains('w-24')).toBe(true)

    mounted.unmount()
  })
})

describe('DsNumberStepper disabled', () => {
  test('the frame around the field says it is disabled', () => {
    const mounted = mountComponent(DsNumberStepper, {
      canonical: 'count',
      modelValue: 3,
      disabled: true,
    })
    const frame = mounted.host.querySelector('[aria-disabled="true"]')

    expect(frame?.contains(mounted.host.querySelector('input'))).toBe(true)

    mounted.unmount()
  })

  test('an enabled field has no aria-disabled', () => {
    const mounted = mountComponent(DsNumberStepper, { canonical: 'count', modelValue: 3 })

    expect(mounted.host.querySelector('[aria-disabled]')).toBeNull()

    mounted.unmount()
  })
})

describe('DsNumberStepper — steps smaller than the stored unit', () => {
  function mountHeld(initial: Record<string, unknown>) {
    const props: Record<string, unknown> = reactive({ ...initial })
    props['onUpdate:modelValue'] = (value: number | null) => (props.modelValue = value)
    const mounted = mountComponent(DsNumberStepper, props)
    return { props, mounted, input: mounted.host.querySelector('input')! as HTMLInputElement }
  }

  test('a foot on whole metres moves by a metre, up and down', async () => {
    const { props, mounted, input } = mountHeld({ canonical: 'metres', unit: 'ft', modelValue: 3 })
    keydown(input, 'ArrowUp')
    await nextTick()
    expect(props.modelValue).toBe(4)
    keydown(input, 'ArrowDown')
    await nextTick()
    keydown(input, 'ArrowDown')
    await nextTick()
    expect(props.modelValue).toBe(2)
    mounted.unmount()
  })

  test('a stored fraction moves to the next whole unit, never the other way', async () => {
    const { props, mounted, input } = mountHeld({
      canonical: 'metres',
      unit: 'ft',
      modelValue: 3.1,
    })
    keydown(input, 'ArrowUp')
    await nextTick()
    expect(props.modelValue).toBe(4)
    mounted.unmount()
  })

  test('the bounds still hold', async () => {
    const { props, mounted, input } = mountHeld({
      canonical: 'metres',
      unit: 'ft',
      modelValue: 3,
      max: 3,
    })
    keydown(input, 'ArrowUp')
    await nextTick()
    expect(props.modelValue).toBe(3)
    mounted.unmount()
  })
})

describe('DsNumberStepper — unreadable text that is replaced', () => {
  async function mountUnreadable(max?: number) {
    const said: boolean[] = []
    const props: Record<string, unknown> = reactive({ canonical: 'count', modelValue: 3, max })
    props['onUpdate:modelValue'] = (value: number | null) => (props.modelValue = value)
    props.onUnreadable = (left: boolean) => said.push(left)
    const mounted = mountComponent(DsNumberStepper, props)
    const input = mounted.host.querySelector('input')! as HTMLInputElement
    await type(input, 'abc')
    input.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(said).toEqual([true])
    return { said, props, mounted, input }
  }

  test.each([
    ['onto a new value', undefined, '4'],
    ['held at its bound', 3, '3'],
  ])('a step %s says so once', async (_, max, shown) => {
    const { said, mounted, input } = await mountUnreadable(max)
    mounted.host.querySelectorAll('button')[1]!.click()
    await nextTick()
    await nextTick()
    expect(input.value).toBe(shown)
    expect(said).toEqual([true, false])
    mounted.unmount()
  })

  test('a new value from the host says so', async () => {
    const { said, props, mounted, input } = await mountUnreadable()
    props.modelValue = 9
    await nextTick()
    expect(input.value).toBe('9')
    expect(said).toEqual([true, false])
    mounted.unmount()
  })
})
