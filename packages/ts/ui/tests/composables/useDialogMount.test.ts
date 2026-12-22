/**
 * A dialog's modal exists from opening to the end of its leave animation, so one opened over another
 * is teleported after it and sits above it, whichever component mounted first.
 */
import { describe, expect, test } from 'vitest'
import { nextTick, ref } from 'vue'

import { useDialogMount } from '../../app/composables/useDialogMount'

describe('useDialogMount', () => {
  test('a dialog that starts closed is not mounted until it opens', async () => {
    const open = ref(false)
    const { mounted } = useDialogMount(() => open.value)
    expect(mounted.value).toBe(false)

    open.value = true
    await nextTick()
    expect(mounted.value).toBe(true)
  })

  test('it stays mounted through the leave, and goes when the leave ends', async () => {
    const open = ref(true)
    const { mounted, afterLeave } = useDialogMount(() => open.value)
    expect(mounted.value).toBe(true)

    open.value = false
    await nextTick()
    expect(mounted.value).toBe(true)

    afterLeave()
    expect(mounted.value).toBe(false)
  })

  test('a leave that ends after the dialog opened again does not unmount it', async () => {
    const open = ref(true)
    const { mounted, afterLeave } = useDialogMount(() => open.value)
    open.value = false
    await nextTick()
    open.value = true
    await nextTick()

    afterLeave()
    expect(mounted.value).toBe(true)
  })
})
