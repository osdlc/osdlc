import { describe, expect, test, vi } from 'vitest'
import { createKeyHandler } from '../src/core/keyHandler.ts'
import {
  DEFAULT_COMMANDS_TO_SKIP_SHELL,
  isSkipShell,
  platformChord,
  routeChord,
  type ChordCommand,
  type KeyPolicyConfig,
} from '../src/core/keyPolicy.ts'

const config = (patch: Partial<KeyPolicyConfig> = {}): KeyPolicyConfig => ({
  commandsToSkipShell: [],
  sendKeybindingsToShell: false,
  ...patch,
})

/** A chord matcher over a tiny vocabulary: `mod` is meta, as on mac. */
function matches(e: KeyboardEvent, chord: string): boolean {
  const parts = chord.split('+')
  const key = parts.at(-1)!
  return (
    e.key.toLowerCase() === key &&
    e.metaKey === parts.includes('mod') &&
    e.shiftKey === parts.includes('shift') &&
    e.ctrlKey === parts.includes('ctrl')
  )
}

type BoundCommand = ChordCommand & { keybinding: string }

/** The frame's selection, as a host hands it in: newest first, a holding `when` beats none. */
const pickFrom =
  (list: readonly BoundCommand[], held = true) =>
  (e: KeyboardEvent): BoundCommand | undefined => {
    const bound = list.toReversed().filter((c) => matches(e, c.keybinding))
    return (held ? bound.find((c) => c.when) : undefined) ?? bound.find((c) => !c.when)
  }

const commands: BoundCommand[] = [
  { id: 'shell.commandPalette', keybinding: 'mod+k' },
  { id: 'shell.commandPaletteCommands', keybinding: 'mod+shift+p' },
  { id: 'notes.save', keybinding: 'mod+s' },
  { id: 'terminal.clear', keybinding: 'mod+k', when: 'terminalFocus && inputFocus' },
  { id: 'terminal.split', keybinding: 'mod+d', when: 'terminalFocus' },
]

const press = (init: KeyboardEventInit) =>
  new KeyboardEvent('keydown', { cancelable: true, bubbles: true, ...init })

const route = (e: KeyboardEvent, c = config(), list = commands, held = true) =>
  routeChord(e, { pick: pickFrom(list, held), config: c, mac: true })

describe('the skip set', () => {
  test('defaults hold the palette, pane toggles, settings, tab and terminal commands', () => {
    for (const id of [
      'shell.commandPaletteCommands',
      'shell.togglePanels',
      'shell.togglePane.aux',
      'shell.openSettings',
      'shell.nextTab',
      'shell.previousTab',
      'shell.closeTab',
      'shell.reopenClosedTab',
      'shell.moveTabLeft',
      'shell.moveTabRight',
      'terminal.clear',
    ])
      expect(isSkipShell(id, config(), true), id).toBe(true)
    expect(isSkipShell('notes.save', config(), true)).toBe(false)
    expect(DEFAULT_COMMANDS_TO_SKIP_SHELL).toContain('terminal.*')
  })

  test('commandsToSkipShell adds, and a leading minus removes', () => {
    expect(isSkipShell('notes.save', config({ commandsToSkipShell: ['notes.*'] }), true)).toBe(true)
    expect(
      isSkipShell('terminal.clear', config({ commandsToSkipShell: ['-terminal.clear'] }), true),
    ).toBe(false)
  })

  test('shell.closeTab is skipped on macOS only, and commandsToSkipShell overrides either way', () => {
    expect(isSkipShell('shell.closeTab', config(), true)).toBe(true)
    expect(isSkipShell('shell.closeTab', config(), false)).toBe(false)
    expect(isSkipShell('shell.reopenClosedTab', config(), false)).toBe(true)
    const add = config({ commandsToSkipShell: ['shell.closeTab'] })
    expect(isSkipShell('shell.closeTab', add, false)).toBe(true)
    const drop = config({ commandsToSkipShell: ['-shell.closeTab'] })
    expect(isSkipShell('shell.closeTab', drop, true)).toBe(false)
  })

  test('sendKeybindingsToShell leaves only the palette', () => {
    const c = config({ sendKeybindingsToShell: true, commandsToSkipShell: ['notes.save'] })
    expect(isSkipShell('shell.commandPaletteCommands', c, true)).toBe(true)
    expect(isSkipShell('terminal.clear', c, true)).toBe(false)
    expect(isSkipShell('notes.save', c, true)).toBe(false)
  })
})

describe('routeChord', () => {
  test('ctrl+w (shell.closeTab) is the shell off macOS, the app with the override', () => {
    const list: BoundCommand[] = [{ id: 'shell.closeTab', keybinding: 'ctrl+w' }]
    const e = press({ key: 'w', ctrlKey: true })
    const r = (c: KeyPolicyConfig, mac: boolean) =>
      routeChord(e, { pick: pickFrom(list), config: c, mac })
    expect(r(config(), false).side).toBe('shell')
    expect(r(config(), true).side).toBe('app')
    expect(r(config({ commandsToSkipShell: ['shell.closeTab'] }), false).side).toBe('app')
  })

  test('a skip chord is the app command', () => {
    const r = route(press({ key: 'p', metaKey: true, shiftKey: true }))
    expect(r).toMatchObject({ side: 'app', command: { id: 'shell.commandPaletteCommands' } })
  })

  test('a chord with no app command, and one outside the skip set, is the shell', () => {
    expect(route(press({ key: 'c', ctrlKey: true })).side).toBe('shell')
    expect(route(press({ key: 's', metaKey: true })).side).toBe('shell')
  })

  test('mod+k is terminal.clear while its clause holds, the palette (not skipped) otherwise', () => {
    const k = press({ key: 'k', metaKey: true })
    expect(route(k, config(), commands, true)).toMatchObject({
      side: 'app',
      command: { id: 'terminal.clear' },
      dispatcher: true,
    })
    // Clause fails: the ungated palette command is the winner and is not in the skip set.
    expect(route(k, config(), commands, false).side).toBe('shell')
  })

  test('a gated command without inputFocus is not the dispatcher’s to run from a textarea', () => {
    expect(route(press({ key: 'd', metaKey: true }))).toMatchObject({
      side: 'app',
      dispatcher: false,
    })
  })
})

describe('createKeyHandler: a keystroke reaches exactly one side', () => {
  function setup(c = config()) {
    const run = vi.fn()
    const perform = vi.fn()
    const handler = createKeyHandler({
      pick: pickFrom(commands),
      config: () => c,
      run,
      mac: () => true,
      hasSelection: () => false,
      perform,
    })
    return { handler, run, perform }
  }

  test('a dispatcher-run skip chord: xterm ignores, the event is left to bubble', () => {
    const { handler, run } = setup()
    const e = press({ key: 'k', metaKey: true })
    const stop = vi.spyOn(e, 'stopPropagation')
    expect(handler(e)).toBe(false)
    expect(stop).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })

  test('a skip chord the dispatcher would drop is run here once, and stopped', () => {
    const { handler, run } = setup()
    const e = press({ key: 'p', metaKey: true, shiftKey: true })
    const stop = vi.spyOn(e, 'stopPropagation')
    expect(handler(e)).toBe(false)
    expect(run).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: 'shell.commandPaletteCommands' }),
    )
    expect(stop).toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(true)
  })

  test('a shell chord goes to xterm and is hidden from the window', () => {
    const { handler, run } = setup()
    const e = press({ key: 'c', ctrlKey: true })
    const stop = vi.spyOn(e, 'stopPropagation')
    expect(handler(e)).toBe(true)
    expect(stop).toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })

  test('keyup of an app chord is ignored by xterm without a second run', () => {
    const { handler, run } = setup()
    const up = new KeyboardEvent('keyup', { key: 'p', metaKey: true, shiftKey: true })
    expect(handler(up)).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  test('sendKeybindingsToShell hands terminal.clear’s chord to the shell', () => {
    const { handler } = setup(config({ sendKeybindingsToShell: true }))
    expect(handler(press({ key: 'k', metaKey: true }))).toBe(true)
  })

  test('isComposing keydowns pass through untouched, even for a skip chord', () => {
    const { handler, run, perform } = setup()
    const e = press({ key: 'p', metaKey: true, shiftKey: true, isComposing: true })
    const stop = vi.spyOn(e, 'stopPropagation')
    expect(handler(e)).toBe(true)
    expect(stop).not.toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(false)
    expect(run).not.toHaveBeenCalled()
    expect(perform).not.toHaveBeenCalled()
  })

  test('non-mac ctrl+shift+c with no selection is consumed, not sent to the shell', () => {
    const perform = vi.fn()
    const handler = createKeyHandler({
      pick: pickFrom(commands),
      config: () => config(),
      run: vi.fn(),
      mac: () => false,
      hasSelection: () => false,
      perform,
    })
    const e = press({ key: 'C', ctrlKey: true, shiftKey: true })
    expect(handler(e)).toBe(false)
    expect(e.defaultPrevented).toBe(true)
    expect(perform).toHaveBeenCalledWith({ kind: 'swallow' })
    // keyup and keypress of the same chord also stay out of the shell.
    expect(handler(new KeyboardEvent('keyup', { key: 'C', ctrlKey: true, shiftKey: true }))).toBe(
      false,
    )
  })

  test('macOS line-editing chords are sent as bytes, not typed', () => {
    const { handler, perform } = setup()
    expect(handler(press({ key: 'ArrowLeft', metaKey: true }))).toBe(false)
    expect(perform).toHaveBeenCalledWith({ kind: 'send', data: '\x01' })
  })
})

describe('platformChord', () => {
  test('Linux and Windows copy and paste use ctrl+shift', () => {
    const copy = press({ key: 'C', ctrlKey: true, shiftKey: true })
    expect(platformChord(copy, { mac: false, hasSelection: true })).toEqual({ kind: 'copy' })
    // No selection: consumed, never sent (xterm would encode it as \x03, an interrupt).
    expect(platformChord(copy, { mac: false, hasSelection: false })).toEqual({ kind: 'swallow' })
    expect(
      platformChord(press({ key: 'V', ctrlKey: true, shiftKey: true }), {
        mac: false,
        hasSelection: false,
      }),
    ).toEqual({ kind: 'paste' })
  })

  test('opt+arrows move by word on macOS', () => {
    expect(
      platformChord(press({ key: 'ArrowRight', altKey: true }), { mac: true, hasSelection: false }),
    ).toEqual({ kind: 'send', data: '\x1bf' })
  })
})
