/**
 * The toast stack's two input rules: Esc dismisses the newest toast only when
 * nothing else on the page already took that Esc, and a toast's countdown stays
 * stopped while EITHER the pointer is over it OR focus is inside it. The holds
 * are tracked per source in `useDsToast` (docs/guide/notifications.md § Timing), so a
 * caller's own pause is a third, independent hold.
 *
 * Fake timers drive the countdown, so "the timer would have fired" is a clock
 * advance rather than a wait.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { nextTick } from 'vue'

import { mountComponent, type MountedComponent } from '../setup/mountComponent'
import DsToast from '../../app/components/DsToast.vue'
import { useDsToast } from '../../app/composables/useDsToast'

const toast = useDsToast()
let mounted: MountedComponent | null = null

function escape(target: EventTarget, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
    ...init,
  })
  target.dispatchEvent(event)
  return event
}

function card(): HTMLElement {
  const found = document.body.querySelector<HTMLElement>('[role="status"], [role="alert"]')
  if (!found) throw new Error('no toast card rendered')
  return found
}

const DURATION = 200

beforeEach(() => {
  vi.useFakeTimers()
  mounted = mountComponent(DsToast)
})

afterEach(() => {
  toast.clear()
  mounted?.unmount()
  mounted = null
  vi.useRealTimers()
})

describe('DsToast Escape', () => {
  test('an unhandled Esc dismisses the newest toast', async () => {
    toast.error('Save failed', undefined, { action: { label: 'Retry', onSelect: () => {} } })
    await nextTick()

    escape(document.body)

    expect(toast.items.value).toHaveLength(0)
  })

  test('an Esc another control already handled leaves the toast up', async () => {
    toast.error('Save failed', undefined, { action: { label: 'Retry', onSelect: () => {} } })
    await nextTick()

    // Stands in for a picker that used the Esc to clear its own field.
    const field = document.createElement('input')
    document.body.appendChild(field)
    field.addEventListener('keydown', (event) => event.preventDefault())

    const event = escape(field)
    field.remove()

    expect(event.defaultPrevented).toBe(true)
    expect(toast.items.value).toHaveLength(1)
  })

  test('an Esc that ends an IME composition leaves the toast up', async () => {
    toast.error('Save failed')
    await nextTick()

    escape(document.body, { isComposing: true })

    expect(toast.items.value).toHaveLength(1)
  })
})

describe('DsToast pause', () => {
  test('the pointer leaving does not restart the timer while focus is inside', async () => {
    toast.success('Saved', undefined, { duration: 200 })
    await nextTick()

    const el = card()
    el.querySelector('button')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    el.dispatchEvent(new MouseEvent('mouseenter'))
    el.dispatchEvent(new MouseEvent('mouseleave'))
    vi.advanceTimersByTime(300)

    expect(toast.items.value).toHaveLength(1)

    // Focus leaving the page too: now nothing holds it, and the time left runs out.
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    vi.advanceTimersByTime(300)

    expect(toast.items.value).toHaveLength(0)
  })

  test('focus leaving does not restart the timer while the pointer is over it', async () => {
    toast.success('Saved', undefined, { duration: 200 })
    await nextTick()

    const el = card()
    el.dispatchEvent(new MouseEvent('mouseenter'))
    el.querySelector('button')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    vi.advanceTimersByTime(300)

    expect(toast.items.value).toHaveLength(1)

    el.dispatchEvent(new MouseEvent('mouseleave'))
    vi.advanceTimersByTime(300)

    expect(toast.items.value).toHaveLength(0)
  })
})

describe('useDsToast holds', () => {
  test('the composable resumes only once every pause source has let go', () => {
    const toast = useDsToast()
    const id = toast.success('Saved', undefined, { duration: 1000 })

    toast.pause(id, 'focus')
    toast.pause(id, 'hover')
    toast.resume(id, 'hover')
    vi.advanceTimersByTime(5000)
    expect(toast.items.value.map((item) => item.id)).toContain(id)

    toast.resume(id, 'focus')
    vi.advanceTimersByTime(1000)
    expect(toast.items.value.map((item) => item.id)).not.toContain(id)
  })

  test('a caller that names no source holds the toast until its own resume', () => {
    const toast = useDsToast()
    const id = toast.success('Saved', undefined, { duration: 1000 })

    toast.pause(id)
    toast.pause(id, 'hover')
    toast.resume(id, 'hover')
    vi.advanceTimersByTime(5000)
    expect(toast.items.value.map((item) => item.id)).toContain(id)

    toast.resume(id)
    vi.advanceTimersByTime(1000)
    expect(toast.items.value.map((item) => item.id)).not.toContain(id)
  })

  test('a mouseleave does not restart the countdown while focus is inside the toast', async () => {
    const toast = useDsToast()
    toast.success('Exported', 'Your file is ready', {
      duration: 1000,
      secondary: { label: 'Show details', onSelect: () => {} },
    })
    await nextTick()

    const card = document.body.querySelector('[role="status"]') as HTMLElement
    const button = [...card.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Show details'),
    )!

    // Tab onto the secondary button, then the pointer passes over and off.
    button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    card.dispatchEvent(new MouseEvent('mouseenter'))
    card.dispatchEvent(new MouseEvent('mouseleave'))
    vi.advanceTimersByTime(5000)
    expect(toast.items.value).toHaveLength(1)

    // Focus leaves the toast: now nothing holds it.
    button.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    vi.advanceTimersByTime(1000)
    expect(toast.items.value).toHaveLength(0)
  })
})

async function showToast(): Promise<{ id: string; card: HTMLElement; button: HTMLButtonElement }> {
  const id = useDsToast().success('Saved', 'Two rows changed', {
    duration: DURATION,
    secondary: { label: 'Show details', onSelect: () => {} },
  })
  await nextTick()
  const card = document.body.querySelector<HTMLElement>('[role="status"]')
  if (!card) throw new Error('the toast card never rendered')
  const button = card.querySelector('button')
  if (!button) throw new Error('the toast rendered no button')
  return { id, card, button }
}

function isShown(id: string): boolean {
  return useDsToast().items.value.some((item) => item.id === id)
}

describe('DsToast pause, with real focus moves', () => {
  test('mouseleave does not restart the countdown while focus is inside the card', async () => {
    const { id, card, button } = await showToast()

    card.dispatchEvent(new MouseEvent('mouseenter'))
    button.focus()
    card.dispatchEvent(new MouseEvent('mouseleave'))

    vi.advanceTimersByTime(DURATION * 2)
    expect(isShown(id)).toBe(true)
  })

  test('focus leaving the card does not restart the countdown while it is hovered', async () => {
    const { id, card, button } = await showToast()

    button.focus()
    card.dispatchEvent(new MouseEvent('mouseenter'))
    button.blur()

    vi.advanceTimersByTime(DURATION * 2)
    expect(isShown(id)).toBe(true)
  })

  test('the countdown resumes once both hover and focus have left', async () => {
    const { id, card, button } = await showToast()

    card.dispatchEvent(new MouseEvent('mouseenter'))
    button.focus()
    button.blur()
    card.dispatchEvent(new MouseEvent('mouseleave'))

    vi.advanceTimersByTime(DURATION * 2)
    expect(isShown(id)).toBe(false)
  })
})

describe('DsToast under an open modal', () => {
  test('the cards take presses, are marked for the dialogs, and stay readable', async () => {
    toast.error('Save failed')
    await nextTick()
    // The modal sets `pointer-events: none` on the body, and hides from assistive tech all but
    // `[aria-live]` elements. Off: the card is the live region.
    expect(card().classList.contains('pointer-events-auto')).toBe(true)
    expect(card().hasAttribute('data-ds-toast')).toBe(true)
    expect(card().closest('[aria-live]')!.getAttribute('aria-live')).toBe('off')
  })
})
