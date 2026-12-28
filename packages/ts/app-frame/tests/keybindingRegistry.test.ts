import { beforeAll, describe, expect, test } from 'vitest'

import { isAppChord, isEditableEvent, matchChord, parseChord } from '@osdlc/ui/app/utils/chords'
import type { CommandContribution } from '../app/composables/useContributions'
import { resolveCommandKeybinding, resolveWindowCommands } from '../app/composables/useShellWindow'
import type { KeybindingOs } from '../app/utils/keybinding'
import {
  canHoldTogether,
  commandChords,
  describeConflict,
  entriesByPress,
  findChordConflicts,
  keybindingEntries,
  pickPress,
  pressesCommand,
} from '../app/utils/keybindingRegistry'

// Nuxt auto-imports, free identifiers in the modules under test.
beforeAll(() => {
  Object.assign(globalThis, { isAppChord, isEditableEvent, matchChord, parseChord })
})

type Bound = Pick<CommandContribution, 'keybinding' | 'when'>
const command = (id: string, bound: Bound): CommandContribution => ({
  id,
  title: id,
  run: () => {},
  ...bound,
})
const entriesOf = (commands: Record<string, Bound>, os: KeybindingOs = 'mac') =>
  keybindingEntries(
    Object.entries(commands).map(([id, bound]) =>
      resolveCommandKeybinding(command(id, bound), { runtime: 'desktop', os }),
    ),
  )
const conflictsOf = (commands: Record<string, Bound>, os: KeybindingOs = 'mac') =>
  findChordConflicts(entriesOf(commands, os), os).map(({ kind, chord, entries, winner }) => ({
    kind,
    chord,
    ids: entries.map((e) => e.command.id),
    winner: winner.command.id,
  }))

describe('the entries', () => {
  test('one per chord, the first primary', () => {
    const entries = entriesOf({ split: { keybinding: ['mod+d', 'mod+\\'], when: 'focus' } })
    expect(entries).toMatchObject([
      { keybinding: 'mod+d', when: 'focus', primary: true, source: 'default' },
      { keybinding: 'mod+\\', when: 'focus', primary: false, source: 'default' },
    ])
  })

  test('an override replaces every chord, and an empty one unbinds', () => {
    const commands = [command('a', { keybinding: ['mod+a', 'mod+b'] }), command('b', {})]
    const resolve = (overrides: Record<string, string[]>) =>
      resolveWindowCommands(
        commands,
        { id: 'main', mode: 'workbench' },
        { runtime: 'web', os: 'mac' },
        overrides,
      )
    const [a, b] = resolve({ a: ['mod+x'], b: ['mod+y', 'mod+z'] })
    expect(a).toMatchObject({ keybinding: 'mod+x', defaultKeybindings: ['mod+a', 'mod+b'] })
    expect(commandChords(a)).toEqual(['mod+x'])
    expect(commandChords(b)).toEqual(['mod+y', 'mod+z'])
    expect(keybindingEntries([a!])[0]!.source).toBe('user')

    const unbound = resolve({ a: [] })[0]
    expect(unbound!.keybinding).toBeUndefined()
    expect(commandChords(unbound)).toEqual([])
  })

  test('an override id that is an Object.prototype name reads no override', () => {
    const [c] = resolveWindowCommands(
      [command('toString', { keybinding: 'mod+a' })],
      { id: 'main', mode: 'workbench' },
      { runtime: 'web', os: 'mac' },
    )
    expect(c!.keybinding).toBe('mod+a')
  })
})

describe('pickPress', () => {
  const press = { editable: false, handled: false, lookup: () => undefined }

  test('any chord of a command runs it', () => {
    const entries = entriesOf({ split: { keybinding: ['mod+d', 'mod+\\'] } })
    for (const key of ['d', '\\']) {
      const event = new KeyboardEvent('keydown', { key, metaKey: true })
      expect(pickPress(entries, event, 'mac', press)?.command.id, key).toBe('split')
    }
  })

  test('a chord that names Shift as held goes first', () => {
    const entries = entriesOf({
      shifted: { keybinding: 'mod+shift+1' },
      plain: { keybinding: 'mod+1' },
    })
    const event = new KeyboardEvent('keydown', {
      key: '1',
      code: 'Digit1',
      metaKey: true,
      shiftKey: true,
    })
    expect(pickPress(entries, event, 'mac', press)?.command.id).toBe('shifted')
  })
})

describe('canHoldTogether', () => {
  test.each([
    ['a', 'b', true],
    ['a', '!a', false],
    ['a && b', 'b && !a', false],
    ["module == 'x'", "module == 'y'", false],
    ["module == 'x'", "module != 'y'", true],
    ["module != 'x'", "module != 'y'", true],
    ["module == 'x'", '!module', false],
    // `false` equals its own text and is falsy.
    ["flag == 'false'", '!flag', true],
    ['a || b', '!a', true],
  ])('%s with %s: %s', (a, b, expected) => {
    expect(canHoldTogether(a, b)).toBe(expected)
    expect(canHoldTogether(b, a)).toBe(expected)
  })

  test('too many keys to try is undecided', () => {
    const many = Array.from({ length: 15 }, (_, i) => `k${i}`).join(' && ')
    expect(canHoldTogether(many, '!k0')).toBeUndefined()
  })
})

describe('findChordConflicts', () => {
  test('two commands without a clause conflict, and the later one runs', () => {
    expect(conflictsOf({ a: { keybinding: 'mod+u' }, b: { keybinding: 'mod+u' } })).toEqual([
      { kind: 'conflict', chord: 'mod+u', ids: ['a', 'b'], winner: 'b' },
    ])
  })

  test('mod+f: Notes and a focused terminal conflict until Notes excludes the terminal', () => {
    const terminal = { keybinding: 'mod+f', when: 'terminalFocus' }
    const notes = "activeModule == 'notes'"
    expect(conflictsOf({ notes: { keybinding: 'mod+f', when: notes }, terminal })[0]).toMatchObject(
      { kind: 'conflict' },
    )
    const excluded = { keybinding: 'mod+f', when: `${notes} && !terminalFocus` }
    expect(conflictsOf({ notes: excluded, terminal })).toEqual([])
  })

  test('mod+shift+d: Polish excludes the terminal', () => {
    expect(
      conflictsOf({
        polish: { keybinding: 'mod+shift+d', when: "activeModule == 'polish' && !terminalFocus" },
        split: { keybinding: { mac: ['mod+shift+d', 'mod+shift+|'] }, when: 'terminalFocus' },
      }),
    ).toEqual([])
  })

  test('mod+k: a gated command over an ungated one is an override, whichever is later', () => {
    const palette = { keybinding: 'mod+k' }
    const clear = { keybinding: 'mod+k', when: 'terminalFocus && inputFocus' }
    for (const commands of [
      { palette, clear },
      { clear, palette },
    ]) {
      expect(conflictsOf(commands)).toMatchObject([{ kind: 'override', winner: 'clear' }])
    }
  })

  test('off macOS ctrl and mod are the same key; on macOS they are not', () => {
    const commands = { a: { keybinding: 'mod+u' }, b: { keybinding: 'ctrl+u' } }
    expect(conflictsOf(commands, 'mac')).toEqual([])
    expect(conflictsOf(commands, 'linux')).toMatchObject([{ kind: 'conflict' }])
  })

  test('a second chord conflicts too, and a repeated id does not conflict with itself', () => {
    expect(
      conflictsOf({ a: { keybinding: ['mod+u', 'mod+i'] }, b: { keybinding: 'mod+i' } }),
    ).toMatchObject([{ chord: 'mod+i' }])
    const twice = keybindingEntries([
      command('a', { keybinding: 'mod+u' }) as never,
      command('a', { keybinding: 'mod+u' }) as never,
    ])
    expect(findChordConflicts(twice, 'mac')).toEqual([])
  })

  // `mod+?` and `mod+shift+/` are one press; the spelling that names Shift goes first.
  test.each([
    [{}, {}, 'conflict', 'slash'],
    [{}, { when: 'a' }, 'conflict', 'slash'],
    [{ when: 'a' }, {}, 'override', 'slash'],
    [{ when: 'a' }, { when: 'b' }, 'conflict', 'slash'],
  ])('slash %j, question %j: %s, and %s runs as reported', (slash, question, kind, runs) => {
    const pair = {
      slash: { keybinding: 'mod+shift+/', ...slash },
      question: { keybinding: 'mod+?', ...question },
    }
    const event = new KeyboardEvent('keydown', {
      key: '?',
      code: 'Slash',
      metaKey: true,
      shiftKey: true,
    })
    const context = { editable: false, handled: false, lookup: () => true }
    for (const commands of [pair, { question: pair.question, slash: pair.slash }]) {
      expect(conflictsOf(commands)).toMatchObject([{ kind, winner: runs }])
      expect(pickPress(entriesOf(commands), event, 'mac', context)?.command.id).toBe(runs)
    }
  })

  test('a clause that does not hold leaves the press to the ungated spelling', () => {
    const entries = entriesOf({
      slash: { keybinding: 'mod+shift+/', when: 'a' },
      question: { keybinding: 'mod+?' },
    })
    const event = new KeyboardEvent('keydown', {
      key: '?',
      code: 'Slash',
      metaKey: true,
      shiftKey: true,
    })
    const context = { editable: false, handled: false, lookup: () => false }
    expect(pickPress(entries, event, 'mac', context)?.command.id).toBe('question')
  })

  test('a command that spells one press twice counts once', () => {
    const entries = entriesOf({ x: { keybinding: ['mod+?', 'mod+shift+/'] } })
    expect(findChordConflicts(entries, 'mac')).toEqual([])
    expect([...entriesByPress(entries, 'mac').values()]).toEqual([[entries[1]]])
  })

  test('the warning names both commands and the one that runs', () => {
    const entries = entriesOf({ a: { keybinding: 'mod+u' }, b: { keybinding: 'mod+u' } })
    expect(describeConflict(findChordConflicts(entries, 'mac')[0]!)).toBe(
      'a and b both claim mod+u; b runs where both can',
    )
  })

  test('an undecided pair is reported as one', () => {
    const many = Array.from({ length: 15 }, (_, i) => `k${i}`).join(' && ')
    const found = findChordConflicts(
      entriesOf({
        a: { keybinding: 'mod+u', when: many },
        b: { keybinding: 'mod+u', when: '!k0' },
      }),
      'mac',
    )
    expect(found).toMatchObject([{ kind: 'conflict', undecided: true }])
  })
})

test('pressesCommand leaves a chord that types text to a text field', () => {
  const press = (target: HTMLElement, init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, ...init })
    target.dispatchEvent(event)
    return event
  }
  const [bound] = entriesOf({ palette: { keybinding: ['/', 'mod+shift+p'] } })
  const field = document.createElement('input')
  const plain = document.createElement('div')
  const slash = { key: '/', code: 'Slash' }
  const chord = { key: 'P', code: 'KeyP', metaKey: true, shiftKey: true }
  expect(pressesCommand(press(field, slash), bound!.command, 'mac')).toBe(false)
  expect(pressesCommand(press(plain, slash), bound!.command, 'mac')).toBe(true)
  expect(pressesCommand(press(field, chord), bound!.command, 'mac')).toBe(true)
  expect(pressesCommand(press(field, chord), undefined, 'mac')).toBe(false)
})
