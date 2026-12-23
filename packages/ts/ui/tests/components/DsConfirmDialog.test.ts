/**
 * The mount-once confirm modal: it names the dialog after the question, and it
 * keeps showing that question while it closes. The `UModal` stub renders
 * `#content` whether or not the modal is open, which is what the real modal
 * does for the length of its leave animation.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import { h, nextTick } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import { mountWithModal, pressOutside } from '../setup/mountWithModal'
import DsConfirmDialog from '../../app/components/DsConfirmDialog.vue'
import { useDsConfirm } from '../../app/composables/useDsConfirm'
import { useDsConfirmPreference } from '../../app/composables/useDsConfirmPreference'

afterEach(() => {
  useDsConfirm().handleCancel()
})

describe('DsConfirmDialog', () => {
  test('the modal is named after the question', async () => {
    const mounted = mountComponent(DsConfirmDialog)
    void useDsConfirm().confirm({ title: 'Delete note?', message: 'It goes to the trash.' })
    await nextTick()

    expect(mounted.host.firstElementChild!.getAttribute('aria-label')).toBe('Delete note?')

    mounted.unmount()
  })

  test.each([
    ['danger', 'error'],
    ['primary', 'primary'],
    ['warning', 'warning'],
  ] as const)('the %s question confirms with the %s button', async (intent, color) => {
    const mounted = mountComponent(DsConfirmDialog)
    void useDsConfirm().confirm({ message: 'Sure?', confirmLabel: 'Go', intent })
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
    const mounted = mountComponent(DsConfirmDialog)
    document.body.append(mounted.host)
    void useDsConfirm().confirm({ message: 'Sure?', intent })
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
    const mounted = mountComponent(DsConfirmDialog)
    void useDsConfirm().confirm({ message: 'Sure?', intent: 'warning' })
    await nextTick()

    expect(mounted.host.querySelector('[aria-hidden="true"]')?.textContent?.trim()).toBe('!')

    mounted.unmount()
  })

  test('a warning question shows the amber badge, not the danger one', async () => {
    const mounted = mountComponent(DsConfirmDialog)
    void useDsConfirm().confirm({
      title: 'Replace Plan.md?',
      message: 'Your current version is saved first.',
      confirmLabel: 'Replace file',
      intent: 'warning',
    })
    await nextTick()

    expect(mounted.host.innerHTML).toContain('--ds-status-warning')
    expect(mounted.host.innerHTML).not.toContain('--ds-status-error')
    expect(mounted.host.textContent).toContain('Replace file')

    mounted.unmount()
  })

  test('the question stays on screen while the modal closes', async () => {
    const mounted = mountComponent(DsConfirmDialog)
    const { confirm, handleCancel } = useDsConfirm()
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
    const mounted = mountComponent(DsConfirmDialog)
    const answer = useDsConfirm().confirm({ message: 'Sure?' })
    await nextTick()

    made.at(-1)!.onclose!()
    expect(await answer).toBe(false)

    mounted.unmount()
    vi.unstubAllGlobals()
  })
})

describe('DsConfirmDialog — one question replacing another', () => {
  test('a tick on the first is not carried to the second', async () => {
    const preference = useDsConfirmPreference()
    preference.resetAll()
    const mounted = mountComponent(DsConfirmDialog)
    const { confirm, state } = useDsConfirm()
    void confirm({ message: 'First?', rememberKey: 'first' })
    await nextTick()
    const box = () => mounted.host.querySelector<HTMLInputElement>('input[type=checkbox]')!
    box().checked = true
    box().dispatchEvent(new Event('change'))
    await nextTick()

    void confirm({ message: 'Second?', rememberKey: 'second', confirmLabel: 'Go' })
    await nextTick()
    await nextTick()
    expect(box().checked).toBe(false)
    const go = [...mounted.host.querySelectorAll('button')].at(-1)!
    go.click()
    expect(state.value.open).toBe(false)
    expect(preference.hiddenKeys.value).toEqual([])
    mounted.unmount()
  })
})

describe('DsConfirmDialog — what the modal reports', () => {
  test('a press on a toast is not a press outside; one elsewhere is', async () => {
    const mounted = mountWithModal(() => h(DsConfirmDialog))
    void useDsConfirm().confirm({ message: 'Sure?' })
    await nextTick()
    const card = document.createElement('div')
    card.setAttribute('data-ds-toast', '')
    card.append(document.createElement('button'))
    document.body.append(card)
    const { onPointerDownOutside } = mounted.modal('Confirm').content

    const onToast = pressOutside(card.firstElementChild!)
    onPointerDownOutside!(onToast)
    const elsewhere = pressOutside(document.body)
    onPointerDownOutside!(elsewhere)

    expect([onToast.defaultPrevented, elsewhere.defaultPrevented]).toEqual([true, false])
    card.remove()
    mounted.unmount()
  })

  test('an Escape is left to an active close watcher, which answers it once', async () => {
    const made: { onclose: (() => void) | null; destroyed: boolean }[] = []
    vi.stubGlobal(
      'CloseWatcher',
      class {
        onclose: (() => void) | null = null
        oncancel = null
        destroyed = false
        constructor() {
          made.push(this)
        }
        destroy() {
          this.destroyed = true
        }
      },
    )
    window.matchMedia = (() => ({ matches: true })) as never
    const { confirm, state } = useDsConfirm()
    const mounted = mountWithModal(() => h(DsConfirmDialog))
    const answer = confirm({ message: 'Sure?' })
    await nextTick()

    // The key reaches the modal first; its watcher must live on to take the browser's close request.
    const modal = mounted.modal('Confirm')
    modal.content.onEscapeKeyDown!()
    modal.dismiss()
    await nextTick()
    expect(state.value.open).toBe(true)
    expect(made.at(-1)!.destroyed).toBe(false)
    made.at(-1)!.onclose!()
    expect(await answer).toBe(false)

    // A press on the scrim is not left to the watcher.
    const second = confirm({ message: 'Again?' })
    await nextTick()
    mounted.modal('Confirm').dismiss()
    expect(await second).toBe(false)

    mounted.unmount()
    vi.unstubAllGlobals()
  })

  test('with no close watcher an Escape answers no at once', async () => {
    const mounted = mountWithModal(() => h(DsConfirmDialog))
    const answer = useDsConfirm().confirm({ message: 'Sure?' })
    await nextTick()
    const modal = mounted.modal('Confirm')
    modal.content.onEscapeKeyDown!()
    modal.dismiss()
    expect(await answer).toBe(false)
    mounted.unmount()
  })
})
