import { beforeAll, describe, expect, test } from 'vitest'

import { isAppChord, parseChord } from '@osdlc/ui/app/utils/chords'
import { chordIdentity, pickBinding, type PressContext } from '../app/utils/keybindingPick'

// The module reads `parseChord` and `isAppChord` as Nuxt auto-imports, so they are free
// identifiers resolved off `globalThis` at call time.
beforeAll(() => {
  Object.assign(globalThis, { parseChord, isAppChord })
})

const press = (over: Partial<PressContext> = {}): PressContext => ({
  editable: false,
  handled: false,
  lookup: () => undefined,
  ...over,
})

describe('chordIdentity', () => {
  test('writes modifiers in a fixed order', () => {
    expect(chordIdentity('shift+mod+k')).toBe(chordIdentity('mod+shift+k'))
    expect(chordIdentity('mod+k')).toBe('mod+k')
  })

  test('different chords have different identities', () => {
    expect(chordIdentity('mod+k')).not.toBe(chordIdentity('mod+shift+k'))
    expect(chordIdentity('mod+/')).not.toBe(chordIdentity('mod+?'))
  })

  test.each([
    ['mod+?', 'mod+shift+/'],
    ['mod+shift+?', 'mod+shift+/'],
    ['mod+shift+%', 'mod+shift+5'],
    ['mod+shift+|', 'mod+shift+\\'],
  ])('%s and %s are one press on a US keyboard', (a, b) => {
    expect(chordIdentity(a)).toBe(chordIdentity(b))
  })
})

describe('pickBinding', () => {
  test('picks nothing from commands with no keybinding', () => {
    expect(pickBinding([{ when: 'a' }, {}], press())).toBeUndefined()
  })

  test('an ungated command wins when nothing gated holds', () => {
    const plain = { keybinding: 'mod+k' }
    const gated = { keybinding: 'mod+k', when: 'open' }
    expect(pickBinding([plain, gated], press({ lookup: () => false }))).toBe(plain)
  })

  test('a gated command whose clause holds beats an ungated one', () => {
    const plain = { keybinding: 'mod+k' }
    const gated = { keybinding: 'mod+k', when: 'open' }
    expect(pickBinding([plain, gated], press({ lookup: (key) => key === 'open' }))).toBe(gated)
  })

  test('the newest holding command wins', () => {
    const first = { keybinding: 'mod+k', when: 'open' }
    const second = { keybinding: 'mod+k', when: 'open' }
    expect(pickBinding([first, second], press({ lookup: () => true }))).toBe(second)
  })

  test('in an editable field an ungated plain key is skipped', () => {
    const plain = { keybinding: 'j' }
    expect(pickBinding([plain], press({ editable: true }))).toBeUndefined()
  })

  test('in an editable field a gated command needs inputFocus in its clause', () => {
    const gated = { keybinding: 'j', when: 'open' }
    const input = { keybinding: 'j', when: 'inputFocus' }
    expect(pickBinding([gated], press({ editable: true, lookup: () => true }))).toBeUndefined()
    expect(pickBinding([input], press({ editable: true, lookup: () => true }))).toBe(input)
  })
})
