import { afterEach, describe, expect, test } from 'vitest'
import { useDsConfirm } from '../app/composables/useDsConfirm'
import { useDsConfirmPreference } from '../app/composables/useDsConfirmPreference'

// `useDsConfirmPreference`'s hidden-key set is module-scope shared state —
// reset it so one test's `rememberKey` cannot leak into the next.
afterEach(() => {
  useDsConfirmPreference().resetAll()
})

describe('useDsConfirm', () => {
  test('a second confirm() settles the first as cancelled instead of orphaning it', async () => {
    const { confirm, handleConfirm } = useDsConfirm()

    const first = confirm('first')
    const second = confirm('second')

    // The second dialog is still open; answering it must not affect the
    // already-settled first promise.
    handleConfirm()

    expect(await first).toBe(false)
    expect(await second).toBe(true)
  })

  test('answering the live confirmation still resolves normally', async () => {
    const { confirm, handleConfirm, handleCancel } = useDsConfirm()

    const confirmed = confirm('are you sure?')
    handleConfirm()
    expect(await confirmed).toBe(true)

    const cancelled = confirm('are you sure?')
    handleCancel()
    expect(await cancelled).toBe(false)
  })

  test('a rememberKey question with no stored preference opens normally', async () => {
    const { confirm, handleCancel } = useDsConfirm()
    const cancelled = confirm({ message: 'delete?', rememberKey: 'test.unseen' })
    handleCancel()
    expect(await cancelled).toBe(false)
  })

  test('checking remember on confirm hides the key for next time', async () => {
    const { confirm, handleConfirm } = useDsConfirm()
    const { isHidden } = useDsConfirmPreference()

    const first = confirm({ message: 'delete?', rememberKey: 'test.delete-component' })
    handleConfirm(true)
    expect(await first).toBe(true)
    expect(isHidden('test.delete-component')).toBe(true)

    // The dialog never opens the second time: no handleConfirm/handleCancel
    // call is needed to settle it.
    expect(await confirm({ message: 'delete?', rememberKey: 'test.delete-component' })).toBe(true)
  })

  test('confirming WITHOUT checking remember leaves the key visible', async () => {
    const { confirm, handleConfirm } = useDsConfirm()
    const { isHidden } = useDsConfirmPreference()

    const first = confirm({ message: 'delete?', rememberKey: 'test.leave-visible' })
    handleConfirm() // remember defaults to false
    expect(await first).toBe(true)
    expect(isHidden('test.leave-visible')).toBe(false)
  })

  test('cancelling never hides the key, even with a stray remember=true', async () => {
    const { confirm, handleCancel } = useDsConfirm()
    const { isHidden } = useDsConfirmPreference()

    const first = confirm({ message: 'delete?', rememberKey: 'test.cancel-does-not-hide' })
    handleCancel()
    expect(await first).toBe(false)
    expect(isHidden('test.cancel-does-not-hide')).toBe(false)
  })
})
