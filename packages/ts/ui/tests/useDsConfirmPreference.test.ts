import { afterEach, describe, expect, test } from 'vitest'
import { useDsConfirmPreference } from '../app/composables/useDsConfirmPreference'

// `hiddenKeys` is module-scope shared state (see the composable's own doc
// comment) — every test resets it so one test's `hide()` cannot leak into
// the next.
afterEach(() => {
  useDsConfirmPreference().resetAll()
})

describe('useDsConfirmPreference', () => {
  test('a key starts visible', () => {
    const { isHidden } = useDsConfirmPreference()
    expect(isHidden('agent-pants.delete-component')).toBe(false)
  })

  test('hide() then isHidden() agree, and a second hide() is a no-op', () => {
    const { hide, isHidden, hiddenKeys } = useDsConfirmPreference()
    hide('agent-pants.delete-component')
    expect(isHidden('agent-pants.delete-component')).toBe(true)
    hide('agent-pants.delete-component')
    expect(hiddenKeys.value).toEqual(['agent-pants.delete-component'])
  })

  test('hiding one key says nothing about another', () => {
    const { hide, isHidden } = useDsConfirmPreference()
    hide('agent-pants.delete-component')
    expect(isHidden('agent-pants.rename-component')).toBe(false)
  })

  test('show() un-hides one key and leaves the rest hidden', () => {
    const { hide, show, isHidden } = useDsConfirmPreference()
    hide('agent-pants.delete-component')
    hide('agent-pants.rename-component')
    show('agent-pants.delete-component')
    expect(isHidden('agent-pants.delete-component')).toBe(false)
    expect(isHidden('agent-pants.rename-component')).toBe(true)
  })

  test('resetAll() ("Show confirmations again") un-hides everything', () => {
    const { hide, resetAll, isHidden, hiddenKeys } = useDsConfirmPreference()
    hide('agent-pants.delete-component')
    hide('agent-pants.rename-component')
    resetAll()
    expect(hiddenKeys.value).toEqual([])
    expect(isHidden('agent-pants.delete-component')).toBe(false)
    expect(isHidden('agent-pants.rename-component')).toBe(false)
  })
})
