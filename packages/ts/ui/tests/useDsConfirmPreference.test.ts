import { afterEach, describe, expect, test, vi } from 'vitest'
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

describe('a set another tab has written since', () => {
  const KEY = 'osdlc-ui.confirm-hidden'
  const stored = () => JSON.parse(localStorage.getItem(KEY)!)
  afterEach(() => vi.restoreAllMocks())

  test('hide() adds to it', () => {
    const { hide, isHidden } = useDsConfirmPreference()
    localStorage.setItem(KEY, '["other-tab"]')
    hide('mine')
    expect(stored()).toEqual(['other-tab', 'mine'])
    expect(isHidden('other-tab')).toBe(true)
  })

  test('hide() stores a key this tab holds and the other tab brought back', () => {
    const { hide } = useDsConfirmPreference()
    hide('mine')
    localStorage.setItem(KEY, '[]')
    hide('mine')
    expect(stored()).toEqual(['mine'])
  })

  test('show() removes from it', () => {
    const { hide, show } = useDsConfirmPreference()
    hide('mine')
    localStorage.setItem(KEY, '["mine","other-tab"]')
    show('mine')
    expect(stored()).toEqual(['other-tab'])
  })

  test('keys hidden while storage refuses writes last until the tab closes', () => {
    const { hide, hiddenKeys } = useDsConfirmPreference()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    hide('a')
    hide('b')
    expect(hiddenKeys.value).toEqual(['a', 'b'])
  })
})
