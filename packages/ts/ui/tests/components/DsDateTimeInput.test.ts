/**
 * The field reads text in the person's zone and emits ISO8601 UTC. The two
 * things worth pinning are that it emits UTC at all, and that the SAME text
 * lands on a different UTC day depending on the zone — which is the reason
 * `timezone` is a prop rather than the device's setting.
 */
import { describe, expect, test } from 'vitest'
import { nextTick, reactive } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import DsDateTimeInput from '../../app/components/DsDateTimeInput.vue'

function keydown(target: Element, key: string) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

async function type(input: HTMLInputElement, value: string): Promise<void> {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

/** Mount, type, press Enter, hand back what was emitted. */
async function commit(
  text: string,
  timezone: string,
  props: Record<string, unknown> = {},
): Promise<{ emitted: (string | null)[]; shown: string; host: HTMLElement; unmount: () => void }> {
  const emitted: (string | null)[] = []
  const mounted = mountComponent(DsDateTimeInput, {
    timezone,
    'onUpdate:modelValue': (value: string | null) => emitted.push(value),
    ...props,
  })
  const input = mounted.host.querySelector('input')! as HTMLInputElement
  await type(input, text)
  keydown(input, 'Enter')
  await nextTick()
  return { emitted, shown: input.value, host: mounted.host, unmount: mounted.unmount }
}

describe('DsDateTimeInput', () => {
  test('an ISO instant emits unchanged and the field shows the local wall clock', async () => {
    const chicago = await commit('2026-09-07T02:30:00Z', 'America/Chicago')

    expect(chicago.emitted).toEqual(['2026-09-07T02:30:00Z'])
    expect(chicago.shown).toBe('2026-09-06 21:30')
    chicago.unmount()
  })

  test('a wall clock with no zone is read in the person’s zone', async () => {
    const chicago = await commit('2026-09-07 07:30', 'America/Chicago')

    expect(chicago.emitted).toEqual(['2026-09-07T12:30:00Z'])
    chicago.unmount()
  })

  test('the same text crosses a different day boundary per zone', async () => {
    const chicago = await commit('2026-09-06 21:30', 'America/Chicago')
    const tokyo = await commit('2026-09-06 21:30', 'Asia/Tokyo')

    expect(chicago.emitted).toEqual(['2026-09-07T02:30:00Z'])
    expect(tokyo.emitted).toEqual(['2026-09-06T12:30:00Z'])
    chicago.unmount()
    tokyo.unmount()
  })

  test('a relative offset counts from now and is rewritten as the date it meant', async () => {
    const emitted: (string | null)[] = []
    const mounted = mountComponent(DsDateTimeInput, {
      timezone: 'America/Chicago',
      modelValue: '2026-09-07T02:30:00Z',
      'onUpdate:modelValue': (value: string | null) => emitted.push(value),
    })
    const input = mounted.host.querySelector('input')! as HTMLInputElement

    expect(input.value).toBe('2026-09-06 21:30')
    await type(input, '-1d')
    keydown(input, 'Enter')
    await nextTick()

    // `-1d` is a day before NOW, not a day before whatever the field is
    // showing. A calendar day, so a daylight-saving change makes it 23 or 25
    // hours rather than exactly 24.
    expect(emitted).toHaveLength(1)
    const hoursBack = (Date.now() - Date.parse(emitted[0]!)) / 3_600_000
    expect(hoursBack).toBeGreaterThan(22.9)
    expect(hoursBack).toBeLessThan(25.1)
    // The shorthand is gone from the field, replaced by the instant it meant
    // (seconds shown when they are not zero, so the field holds the instant).
    expect(input.value).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/)

    mounted.unmount()
  })

  test('unreadable text emits nothing and marks the field invalid', async () => {
    const attempt = await commit('sometime tuesday', 'America/Chicago')

    expect(attempt.emitted).toEqual([])
    expect(attempt.host.querySelector('input')!.getAttribute('aria-invalid')).toBe('true')
    expect(attempt.host.textContent).toContain('Not a time.')
    attempt.unmount()
  })

  test('an emptied field clears the value', async () => {
    const attempt = await commit('', 'America/Chicago', { modelValue: '2026-09-07T02:30:00Z' })

    expect(attempt.emitted).toEqual([null])
    attempt.unmount()
  })

  test('a blur with no edit keeps the stored seconds', async () => {
    const emitted: (string | null)[] = []
    const mounted = mountComponent(DsDateTimeInput, {
      timezone: 'America/Chicago',
      modelValue: '2026-09-07T12:30:45Z',
      'onUpdate:modelValue': (value: string | null) => emitted.push(value),
    })
    const input = mounted.host.querySelector('input')! as HTMLInputElement

    expect(input.value).toBe('2026-09-07 07:30:45')
    input.dispatchEvent(new Event('blur', { bubbles: true }))
    await nextTick()

    expect(emitted).toEqual([])
    mounted.unmount()
  })

  test('a blur with no edit keeps the second pass of a fall-back hour', async () => {
    const emitted: (string | null)[] = []
    const mounted = mountComponent(DsDateTimeInput, {
      timezone: 'America/Chicago',
      // 01:30 CST, the second 01:30 of 2026-11-01.
      modelValue: '2026-11-01T07:30:00Z',
      'onUpdate:modelValue': (value: string | null) => emitted.push(value),
    })
    const input = mounted.host.querySelector('input')! as HTMLInputElement

    expect(input.value).toBe('2026-11-01 01:30')
    input.dispatchEvent(new Event('blur', { bubbles: true }))
    await nextTick()

    expect(emitted).toEqual([])
    mounted.unmount()
  })

  test('a zone change reformats the field, so a blur does not shift the instant', async () => {
    const emitted: (string | null)[] = []
    const props = reactive<Record<string, unknown>>({
      timezone: 'America/Chicago',
      modelValue: '2026-09-07T12:30:00Z',
      'onUpdate:modelValue': (value: string | null) => emitted.push(value),
    })
    const mounted = mountComponent(DsDateTimeInput, props)
    const input = mounted.host.querySelector('input')! as HTMLInputElement

    props.timezone = 'Asia/Tokyo'
    await nextTick()
    expect(input.value).toBe('2026-09-07 21:30')
    input.dispatchEvent(new Event('blur', { bubbles: true }))
    await nextTick()

    expect(emitted).toEqual([])
    mounted.unmount()
  })

  test('a zone change keeps text typed but not committed', async () => {
    const emitted: (string | null)[] = []
    const props = reactive<Record<string, unknown>>({
      timezone: 'UTC',
      modelValue: null,
      'onUpdate:modelValue': (value: string | null) => emitted.push(value),
    })
    const mounted = mountComponent(DsDateTimeInput, props)
    const input = mounted.host.querySelector('input')! as HTMLInputElement

    await type(input, '2026-09-07 07:30')
    props.timezone = 'America/Chicago'
    await nextTick()
    expect(input.value).toBe('2026-09-07 07:30')
    input.dispatchEvent(new Event('blur', { bubbles: true }))
    await nextTick()

    expect(emitted).toEqual(['2026-09-07T12:30:00Z'])
    mounted.unmount()
  })

  test('the hint names the weekday and the zone, so a wrong day is visible', async () => {
    const mounted = mountComponent(DsDateTimeInput, {
      timezone: 'America/Chicago',
      modelValue: '2026-09-07T02:30:00Z',
    })

    // 02:30 UTC on the 7th is Sunday evening in Chicago, not Monday.
    expect(mounted.host.textContent).toContain('Sun · America/Chicago')

    mounted.unmount()
  })

  test('the now button emits the current instant as ISO UTC', async () => {
    const emitted: (string | null)[] = []
    const mounted = mountComponent(DsDateTimeInput, {
      timezone: 'America/Chicago',
      'onUpdate:modelValue': (value: string | null) => emitted.push(value),
    })

    mounted.host
      .querySelector('button[aria-label="Set to now"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()

    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)

    mounted.unmount()
  })

  test('focus then blur with no edit leaves the value alone', async () => {
    // A value with non-zero seconds, and the second 01:30 of a fall-back night.
    for (const modelValue of ['2026-09-07T07:30:45Z', '2026-11-01T07:30:00Z']) {
      const emitted: (string | null)[] = []
      const mounted = mountComponent(DsDateTimeInput, {
        timezone: 'America/Chicago',
        modelValue,
        'onUpdate:modelValue': (value: string | null) => emitted.push(value),
      })
      const input = mounted.host.querySelector('input')! as HTMLInputElement
      input.focus()
      input.dispatchEvent(new Event('blur'))
      await nextTick()

      expect(emitted).toEqual([])
      mounted.unmount()
    }
  })

  test('blur on the empty field still clears a stored value it cannot read', async () => {
    const emitted: (string | null)[] = []
    const mounted = mountComponent(DsDateTimeInput, {
      timezone: 'America/Chicago',
      modelValue: 'not a timestamp',
      'onUpdate:modelValue': (value: string | null) => emitted.push(value),
    })
    const input = mounted.host.querySelector('input')! as HTMLInputElement
    expect(input.value).toBe('')
    input.focus()
    input.dispatchEvent(new Event('blur'))
    await nextTick()

    expect(emitted).toEqual([null])
    mounted.unmount()
  })

  test('leaving an untouched field in the repeated fall-back hour keeps the instant', async () => {
    // 07:30:15Z is the second 01:30 in Chicago (CST). Its wall clock is ambiguous,
    // and reading it back picks the first one, an hour earlier.
    const emitted: (string | null)[] = []
    const mounted = mountComponent(DsDateTimeInput, {
      timezone: 'America/Chicago',
      modelValue: '2026-11-01T07:30:15Z',
      'onUpdate:modelValue': (value: string | null) => emitted.push(value),
    })
    const input = mounted.host.querySelector('input')! as HTMLInputElement
    expect(input.value).toBe('2026-11-01 01:30:15')

    input.dispatchEvent(new Event('blur', { bubbles: true }))
    keydown(input, 'Enter')
    await nextTick()

    expect(emitted).toEqual([])
    expect(input.getAttribute('aria-invalid')).toBe('false')

    mounted.unmount()
  })
})

describe('DsDateTimeInput — what it tells the host', () => {
  function mountHeld(extra: Record<string, unknown> = {}) {
    const said: boolean[] = []
    const props: Record<string, unknown> = reactive({
      timezone: 'America/Chicago',
      modelValue: '2026-09-07T02:30:00Z',
      ...extra,
    })
    props['onUpdate:modelValue'] = (value: string | null) => (props.modelValue = value)
    props.onUnreadable = (left: boolean) => said.push(left)
    const mounted = mountComponent(DsDateTimeInput, props)
    return { said, props, mounted, input: mounted.host.querySelector('input')! as HTMLInputElement }
  }

  test('each commit says whether it left text that reads as no time', async () => {
    const { said, mounted, input } = mountHeld()
    await type(input, 'sometime')
    keydown(input, 'Enter')
    expect(said).toEqual([true])
    await type(input, '2026-09-07 07:30')
    keydown(input, 'Enter')
    await nextTick()
    expect(said).toEqual([true, false])
    await type(input, '')
    keydown(input, 'Enter')
    await nextTick()
    expect(said).toEqual([true, false, false])
    mounted.unmount()
  })

  test('"Set to now" and a new value from the host replace unreadable text', async () => {
    const { said, props, mounted, input } = mountHeld()
    await type(input, 'sometime')
    keydown(input, 'Enter')
    mounted.host.querySelector('button')!.click()
    await nextTick()
    expect(input.value).toBe(input.value.match(/^\d{4}-\d{2}-\d{2} [\d:]+$/)?.[0])
    expect(said).toEqual([true, false])

    await type(input, 'sometime')
    keydown(input, 'Enter')
    props.modelValue = '2026-09-07T02:30:00Z'
    await nextTick()
    expect(input.value).toBe('2026-09-06 21:30')
    expect(input.getAttribute('aria-invalid')).toBe('false')
    expect(said).toEqual([true, false, true, false])
    mounted.unmount()
  })

  test('the host can mark it invalid and point it at an error text', () => {
    const { mounted, input } = mountHeld({ invalid: true, describedby: 'taken-error' })
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toBe('taken-error')
    // The field's own message is for text it cannot read.
    expect(mounted.host.textContent).not.toContain('Not a time.')
    mounted.unmount()
  })
})
