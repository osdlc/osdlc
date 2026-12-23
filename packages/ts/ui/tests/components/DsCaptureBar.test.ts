/**
 * The capture bar's whole contract is the keyboard: which keys it claims,
 * which it leaves to the text field, and what it emits when it takes one.
 * The component never interprets the text, so these events are the only
 * thing a host can be wrong about.
 */
import { describe, expect, test } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import DsCaptureBar from '../../app/components/DsCaptureBar.vue'

interface Emitted {
  submit: number
  submitStay: number
  escape: number
  cycle: number[]
  tab: number
  text: string[]
}

function mountBar(withProposal = false) {
  const seen: Emitted = { submit: 0, submitStay: 0, escape: 0, cycle: [], tab: 0, text: [] }
  const mounted = mountComponent(
    DsCaptureBar,
    {
      onSubmit: () => (seen.submit += 1),
      onSubmitStay: () => (seen.submitStay += 1),
      onEscape: () => (seen.escape += 1),
      onCycle: (step: number) => seen.cycle.push(step),
      onTab: () => (seen.tab += 1),
      'onUpdate:modelValue': (value: string) => seen.text.push(value),
    },
    withProposal ? { proposal: () => h('div', 'Back Squat 3x5') } : {},
  )
  return { seen, mounted, input: mounted.host.querySelector('input')! as HTMLInputElement }
}

function keydown(target: Element, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

describe('DsCaptureBar keyboard', () => {
  test('Enter commits, ⌘Enter and ⌃Enter commit and stay', () => {
    const { seen, mounted, input } = mountBar()

    keydown(input, 'Enter')
    keydown(input, 'Enter', { metaKey: true })
    keydown(input, 'Enter', { ctrlKey: true })

    expect(seen.submit).toBe(1)
    expect(seen.submitStay).toBe(2)
    mounted.unmount()
  })

  test('a held Enter commits once — auto-repeat is ignored', () => {
    const { seen, mounted, input } = mountBar()

    keydown(input, 'Enter')
    const held = keydown(input, 'Enter', { repeat: true })
    keydown(input, 'Enter', { repeat: true, metaKey: true })

    expect(seen.submit).toBe(1)
    expect(seen.submitStay).toBe(0)
    expect(held.defaultPrevented).toBe(true)
    mounted.unmount()
  })

  test('Escape leaves as an event — the bar clears nothing itself', () => {
    const { seen, mounted, input } = mountBar()
    input.value = 'ran 5k'
    input.dispatchEvent(new Event('input', { bubbles: true }))

    const event = keydown(input, 'Escape')

    expect(seen.escape).toBe(1)
    expect(input.value).toBe('ran 5k')
    // …and it leaves the EVENT alone too. A dismissable layer above the bar —
    // `DsDialogBlur`, `UModal` — closes only on an unprevented Escape, so
    // taking this one would disarm Escape for the whole dialog.
    expect(event.defaultPrevented).toBe(false)
    mounted.unmount()
  })

  test('unmodified arrows cycle the alternatives, modified ones do not', () => {
    const { seen, mounted, input } = mountBar()

    keydown(input, 'ArrowDown')
    keydown(input, 'ArrowUp')
    keydown(input, 'ArrowDown', { metaKey: true })
    keydown(input, 'ArrowUp', { shiftKey: true })
    keydown(input, 'ArrowDown', { altKey: true })

    expect(seen.cycle).toEqual([1, -1])
    mounted.unmount()
  })

  test('a keydown still feeding the IME is not a command', () => {
    const { seen, mounted, input } = mountBar(true)

    keydown(input, 'Enter', { isComposing: true })
    // `compositionstart` can land AFTER the keydown that opened the IME; on
    // that event `isComposing` is false and `keyCode` is still 229.
    keydown(input, 'Enter', { keyCode: 229 })
    keydown(input, 'Escape', { isComposing: true })
    keydown(input, 'ArrowDown', { isComposing: true })
    keydown(input, 'Tab', { isComposing: true })

    expect(seen).toMatchObject({ submit: 0, submitStay: 0, escape: 0, cycle: [], tab: 0 })
    mounted.unmount()
  })

  test('an Escape that cancels a composition does not reach a dialog around the bar', () => {
    const { mounted, input } = mountBar()
    const seen: string[] = []
    const onKeydown = (event: KeyboardEvent) => seen.push(event.key)
    window.addEventListener('keydown', onKeydown)

    keydown(input, 'Escape', { isComposing: true })
    keydown(input, 'Enter', { isComposing: true })
    keydown(input, 'Escape')

    window.removeEventListener('keydown', onKeydown)
    expect(seen).toEqual(['Enter', 'Escape'])
    mounted.unmount()
  })

  test('the busy spinner is a named image', () => {
    const mounted = mountComponent(DsCaptureBar, { busy: true })
    expect(mounted.host.querySelector('[aria-label="Interpreting"]')!.getAttribute('role')).toBe(
      'img',
    )
    mounted.unmount()
  })

  test('Tab is taken only when a proposal is on screen', () => {
    const withSlot = mountBar(true)
    const taken = keydown(withSlot.input, 'Tab')
    expect(withSlot.seen.tab).toBe(1)
    expect(taken.defaultPrevented).toBe(true)
    withSlot.mounted.unmount()

    const without = mountBar()
    const left = keydown(without.input, 'Tab')
    expect(without.seen.tab).toBe(0)
    expect(left.defaultPrevented).toBe(false)
    without.mounted.unmount()
  })

  test('⇧Tab is left alone even with a proposal — `tab` carries no direction', () => {
    const { seen, mounted, input } = mountBar(true)

    const event = keydown(input, 'Tab', { shiftKey: true })

    expect(seen.tab).toBe(0)
    expect(event.defaultPrevented).toBe(false)
    mounted.unmount()
  })

  test('Ctrl+Tab and Alt+Tab are left alone even with a proposal', () => {
    const { seen, mounted, input } = mountBar(true)

    const ctrl = keydown(input, 'Tab', { ctrlKey: true })
    const alt = keydown(input, 'Tab', { altKey: true })

    expect(seen.tab).toBe(0)
    expect(ctrl.defaultPrevented).toBe(false)
    expect(alt.defaultPrevented).toBe(false)
    mounted.unmount()
  })

  test('typing updates the model', async () => {
    const { seen, mounted, input } = mountBar()

    input.value = 'bench 3x5 @ 60kg'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    expect(seen.text).toEqual(['bench 3x5 @ 60kg'])
    mounted.unmount()
  })
})

describe('DsCaptureBar readout', () => {
  test('confidence reads as a word and the number to two places', async () => {
    const mounted = mountComponent(DsCaptureBar, { confidence: 0.5 })
    expect(mounted.host.textContent).toContain('likely')
    expect(mounted.host.textContent).toContain('0.50')
    mounted.unmount()

    const unsure = mountComponent(DsCaptureBar, { confidence: 0.49 })
    expect(unsure.host.textContent).toContain('unsure')
    unsure.unmount()

    const sure = mountComponent(DsCaptureBar, { confidence: 0.85 })
    expect(sure.host.textContent).toContain('sure')
    expect(sure.host.textContent).not.toContain('unsure')
    expect(sure.host.textContent).not.toContain('likely')
    sure.unmount()
  })

  test('no confidence renders no readout, and `busy` replaces it', () => {
    const idle = mountComponent(DsCaptureBar, {})
    for (const word of ['unsure', 'likely', 'sure']) {
      expect(idle.host.textContent).not.toContain(word)
    }
    expect(idle.host.textContent).not.toMatch(/\d/)
    expect(idle.host.querySelector('i')).toBeNull()
    idle.unmount()

    const busy = mountComponent(DsCaptureBar, { busy: true, confidence: 0.9 })
    expect(busy.host.querySelector('i')).not.toBeNull()
    expect(busy.host.textContent).not.toContain('sure')
    expect(busy.host.textContent).not.toContain('0.90')
    busy.unmount()
  })

  test('the default hints are the keyboard contract, and can be replaced', () => {
    const standard = mountComponent(DsCaptureBar, {})
    const keys = [...standard.host.querySelectorAll('kbd')].map((el) => el.textContent)
    // No proposal slot, so Tab is not claimed and its hint is left out.
    expect(keys).toEqual(['⏎', '⌘⏎', '↑↓', '⎋'])
    standard.unmount()

    const proposing = mountBar(true)
    const all = [...proposing.mounted.host.querySelectorAll('kbd')].map((el) => el.textContent)
    expect(all).toEqual(['⏎', '⌘⏎', '⇥', '↑↓', '⎋'])
    proposing.mounted.unmount()

    // A caller's own hints are shown as given, `⇥` included.
    const custom = mountComponent(DsCaptureBar, { hints: [{ keys: '⇥', label: 'next' }] })
    expect(custom.host.querySelectorAll('kbd').length).toBe(1)
    custom.unmount()

    const bare = mountComponent(DsCaptureBar, { hints: [] })
    expect(bare.host.querySelectorAll('kbd').length).toBe(0)
    bare.unmount()
  })

  test('a hint with several keys is one label with a chip per key', () => {
    const bar = mountComponent(DsCaptureBar, {
      hints: [{ keys: ['>', '⌘⇧P'], label: 'commands' }],
    })
    const keys = [...bar.host.querySelectorAll('kbd')].map((el) => el.textContent)
    expect(keys).toEqual(['>', '⌘⇧P'])
    // One label, not one per key — the repeated label is what crowded the row.
    expect(bar.host.textContent?.match(/commands/g)).toHaveLength(1)
    bar.unmount()
  })
})

describe('DsCaptureBar focus and leading slot', () => {
  test('focus() puts the caret in the field', () => {
    const bar = ref<{ focus: () => void } | null>(null)
    const mounted = mountComponent(DsCaptureBar, { ref: bar })
    const input = mounted.host.querySelector('input')!

    expect(document.activeElement).not.toBe(input)
    bar.value!.focus()
    expect(document.activeElement).toBe(input)
    mounted.unmount()
  })

  test('the leading slot renders before the field', () => {
    const mounted = mountComponent(DsCaptureBar, {}, { leading: () => h('b', 'lead') })
    const lead = mounted.host.querySelector('b')!
    expect(lead).not.toBeNull()
    expect(lead.compareDocumentPosition(mounted.host.querySelector('input')!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    mounted.unmount()
  })
})

describe('DsCaptureBar proposal slot that changes after mount', () => {
  function mountToggled(initial: boolean) {
    const proposing = ref(initial)
    let tabs = 0
    const host = document.createElement('div')
    document.body.appendChild(host)
    const app = createApp({
      render: () =>
        h(
          DsCaptureBar,
          { onTab: () => (tabs += 1) },
          proposing.value ? { proposal: () => h('div', 'Back Squat') } : {},
        ),
    })
    app.component('UKbd', { render: (ctx: any) => h('kbd', ctx.$slots.default?.()) })
    app.mount(host)
    const chips = () => [...host.querySelectorAll('kbd')].map((el) => el.textContent)
    return {
      proposing,
      host,
      chips,
      tabs: () => tabs,
      unmount: () => (app.unmount(), host.remove()),
    }
  }

  test('a slot added later shows the ⇥ chip and claims Tab', async () => {
    const m = mountToggled(false)
    expect(m.chips()).not.toContain('⇥')

    m.proposing.value = true
    await nextTick()

    expect(m.chips()).toContain('⇥')
    const event = keydown(m.host.querySelector('input')!, 'Tab')
    expect(m.tabs()).toBe(1)
    expect(event.defaultPrevented).toBe(true)
    m.unmount()
  })

  test('a slot removed later drops the chip and releases Tab', async () => {
    const m = mountToggled(true)
    expect(m.chips()).toContain('⇥')

    m.proposing.value = false
    await nextTick()

    expect(m.chips()).not.toContain('⇥')
    const event = keydown(m.host.querySelector('input')!, 'Tab')
    expect(m.tabs()).toBe(0)
    expect(event.defaultPrevented).toBe(false)
    m.unmount()
  })
})
