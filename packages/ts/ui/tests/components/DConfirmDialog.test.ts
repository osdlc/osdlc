/**
 * The mount-once confirm modal: it names the dialog after the question, and it
 * keeps showing that question while it closes. The `UModal` stub renders
 * `#content` whether or not the modal is open, which is what the real modal
 * does for the length of its leave animation.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import { nextTick } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import DConfirmDialog from '../../app/components/DConfirmDialog.vue'
import { useDConfirm } from '../../app/composables/useDConfirm'

afterEach(() => {
  useDConfirm().handleCancel()
})

describe('DConfirmDialog', () => {
  test('the modal is named after the question', async () => {
    const mounted = mountComponent(DConfirmDialog)
    void useDConfirm().confirm({ title: 'Delete note?', message: 'It goes to the trash.' })
    await nextTick()

    expect(mounted.host.firstElementChild!.getAttribute('aria-label')).toBe('Delete note?')

    mounted.unmount()
  })

  test.each([
    ['danger', 'error'],
    ['primary', 'primary'],
    ['warning', 'warning'],
  ] as const)('the %s question confirms with the %s button', async (intent, color) => {
    const mounted = mountComponent(DConfirmDialog)
    void useDConfirm().confirm({ message: 'Sure?', confirmLabel: 'Go', intent })
    await nextTick()

    const buttons = [...mounted.host.querySelectorAll('button')]
    const go = buttons.find((b) => b.textContent?.trim() === 'Go')!
    expect(go.getAttribute('color')).toBe(color)
    expect(go.getAttribute('variant')).toBe('solid')
    const cancel = buttons.find((b) => b.textContent?.trim() === 'Cancel')!
    expect(cancel.getAttribute('color')).toBe('neutral')

    mounted.unmount()
  })

  test.each([
    ['warning', true],
    ['danger', true],
    ['primary', false],
  ] as const)('the %s question moves focus to Cancel: %s', async (intent, focuses) => {
    const mounted = mountComponent(DConfirmDialog)
    document.body.append(mounted.host)
    void useDConfirm().confirm({ message: 'Sure?', intent })
    await nextTick()

    // The stub's plain `div` hyphenates the `onOpenAutoFocus` listener's event name.
    const event = new Event('open-auto-focus', { cancelable: true })
    mounted.host.firstElementChild!.dispatchEvent(event)
    const cancel = [...mounted.host.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Cancel',
    )!

    expect(event.defaultPrevented).toBe(focuses)
    expect(document.activeElement === cancel).toBe(focuses)

    mounted.host.remove()
    mounted.unmount()
  })

  test('the badge is hidden from assistive tech', async () => {
    const mounted = mountComponent(DConfirmDialog)
    void useDConfirm().confirm({ message: 'Sure?', intent: 'warning' })
    await nextTick()

    expect(mounted.host.querySelector('[aria-hidden="true"]')?.textContent?.trim()).toBe('!')

    mounted.unmount()
  })

  test('a warning question shows the amber badge, not the danger one', async () => {
    const mounted = mountComponent(DConfirmDialog)
    void useDConfirm().confirm({
      title: 'Replace Plan.md?',
      message: 'Your current version is saved first.',
      confirmLabel: 'Replace file',
      intent: 'warning',
    })
    await nextTick()

    expect(mounted.host.innerHTML).toContain('--d-status-warning')
    expect(mounted.host.innerHTML).not.toContain('--d-status-error')
    expect(mounted.host.textContent).toContain('Replace file')

    mounted.unmount()
  })

  test('the question stays on screen while the modal closes', async () => {
    const mounted = mountComponent(DConfirmDialog)
    const { confirm, handleCancel } = useDConfirm()
    void confirm({
      title: 'Reset the log?',
      message: 'Every set goes.',
      confirmLabel: 'Reset the log',
      intent: 'primary',
    })
    await nextTick()
    const asked = mounted.host.textContent
    expect(asked).toBe('Reset the log?Every set goes.CancelReset the log')

    handleCancel()
    await nextTick()

    expect(mounted.host.textContent).toBe(asked)

    mounted.unmount()
  })

  test('the back gesture answers no', async () => {
    const made: { onclose: (() => void) | null; destroy: () => void }[] = []
    vi.stubGlobal(
      'CloseWatcher',
      class {
        onclose: (() => void) | null = null
        oncancel = null
        constructor() {
          made.push(this)
        }
        destroy() {}
      },
    )
    window.matchMedia = (() => ({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    })) as never
    const mounted = mountComponent(DConfirmDialog)
    const answer = useDConfirm().confirm({ message: 'Sure?' })
    await nextTick()

    made.at(-1)!.onclose!()
    expect(await answer).toBe(false)

    mounted.unmount()
    vi.unstubAllGlobals()
  })
})
