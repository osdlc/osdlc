import { describe, expect, test, vi } from 'vitest'

import { matchBinding, pickBinding, type Keybinding, type KeyPress } from '../src/index.ts'
import { body, editor, input, press } from './press.ts'

describe('pickBinding', () => {
  const plain = { chord: 'mod+k' }
  const gated = { chord: 'mod+k', when: 'open' }
  const open = (key: string) => key === 'open'

  test('a binding whose condition holds beats one without a condition, in either order', () => {
    for (const candidates of [
      [plain, gated],
      [gated, plain],
    ]) {
      expect(pickBinding(candidates, { editable: false, lookup: open })).toBe(gated)
      expect(pickBinding(candidates, { editable: false })).toBe(plain)
    }
    expect(pickBinding([gated], { editable: false })).toBeNull()
  })

  test('among equals the last one wins', () => {
    const later = { ...gated }
    expect(pickBinding([gated, later], { editable: false, lookup: open })).toBe(later)
    const laterPlain = { ...plain }
    expect(pickBinding([plain, laterPlain], { editable: false })).toBe(laterPlain)
  })

  test('in a text field a plain key needs inputFocus in its condition, or inTextField', () => {
    const inField = (binding: Keybinding) =>
      pickBinding([binding], { editable: true, lookup: () => true }) !== null
    expect(inField({ chord: 'j' })).toBe(false)
    expect(inField({ chord: 'j', when: 'open' })).toBe(false)
    expect(inField({ chord: 'j', when: 'open && inputFocus' })).toBe(true)
    expect(inField({ chord: 'j', inTextField: true })).toBe(true)
    expect(inField({ chord: 'mod+k' })).toBe(true)
    expect(inField({ chord: 'mod+k', inTextField: false })).toBe(false)
    expect(inField({ chord: 'mod+k', when: 'inputFocus', inTextField: false })).toBe(false)
  })

  test('a press the text field took is left for bindings that ask for text fields', () => {
    const press = { editable: true, handled: true }
    expect(pickBinding([plain], press)).toBeNull()
    const asks = { chord: 'mod+k', when: 'inputFocus' }
    expect(pickBinding([plain, asks], press)).toBe(asks)
  })

  test('inputFocus is where the press landed, whatever the lookup says', () => {
    const outside = { chord: 'mod+k', when: '!inputFocus' }
    const at = (editable: boolean) => pickBinding([outside], { editable, lookup: () => !editable })
    expect(at(false)).toBe(outside)
    expect(at(true)).toBeNull()
  })
})

describe('matchBinding', () => {
  const BINDINGS = [
    { chord: 'mod+k', id: 'all', notInside: '.cm-editor' },
    { chord: 'mod+shift+p', id: 'commands' },
    { chord: '/', id: 'records' },
  ]
  const idOf = (event: KeyPress, target = body) =>
    matchBinding({ ...event, target }, BINDINGS)?.id ?? null

  test('mod+k works with ⌘ or Ctrl, in a text field too, but not inside the editor', () => {
    expect(idOf(press('k', { metaKey: true }))).toBe('all')
    expect(idOf(press('K', { ctrlKey: true }), input)).toBe('all')
    expect(idOf(press('k', { ctrlKey: true }), editor)).toBeNull()
  })

  test('/ is text in a text field, and is not taken with a modifier', () => {
    expect(idOf(press('/'))).toBe('records')
    expect(matchBinding(press('/'), BINDINGS)?.id).toBe('records')
    expect(idOf(press('/'), input)).toBeNull()
    expect(idOf(press('/'), editor)).toBeNull()
    for (const held of ['ctrlKey', 'metaKey', 'altKey'])
      expect(idOf(press('/', { [held]: true }))).toBeNull()
  })

  test('nothing matches during composition, on repeat, or once another handler took the key', () => {
    for (const extra of [
      { isComposing: true },
      { keyCode: 229 },
      { repeat: true },
      { defaultPrevented: true },
    ])
      expect(idOf(press('k', { metaKey: true, ...extra }))).toBeNull()
  })

  test('an invalid binding is skipped and reported once, and the others still work', () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const good = { chord: 'mod+k' }
    const bindings = [good, { chord: 'cmd+k' }, { chord: 'mod+k', when: 'a &' }]
    const event = press('k', { metaKey: true })
    expect([matchBinding(event, bindings), matchBinding(event, bindings)]).toEqual([good, good])
    expect(report.mock.calls.map(([message]) => message)).toEqual([
      expect.stringContaining('"cmd+k"'),
      expect.stringContaining('"a &"'),
    ])
    report.mockRestore()
  })

  test('the platform and the lookup reach the choice', () => {
    const bindings = [{ chord: 'mod+k', when: "mode == 'edit'" }]
    const event = press('k', { metaKey: true })
    const lookup = () => 'edit'
    expect(matchBinding(event, bindings, { platform: 'mac', lookup })).toBe(bindings[0])
    expect(matchBinding(event, bindings, { platform: 'windows', lookup })).toBeNull()
    expect(matchBinding(event, bindings, { platform: 'mac' })).toBeNull()
  })
})
