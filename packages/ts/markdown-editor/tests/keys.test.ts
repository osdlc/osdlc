/** Chord tests: toCodeMirrorKey, keymapFromCommands, editorDefaultKeymap and toChordRows. */

import { defaultKeymap } from '@codemirror/commands'
import { keymap } from '@codemirror/view'
import { describe, expect, test } from 'vitest'
import { saveDocument, toggleBold } from '../src/commands.ts'
import type { EditorCommand } from '../src/commands/catalogue.ts'
import { editorDefaultKeymap, keymapFromCommands, toCodeMirrorKey } from '../src/keys.ts'
import { toChordRows } from '../src/commands/contributions.ts'
import { compilePlugins } from '../src/plugin.ts'
import { BUILTIN_PLUGINS } from '../src/plugins/index.ts'
import { NOTE_FIND_CHORDS } from '../src/search.ts'
import { makeState } from './helpers.ts'

describe('toCodeMirrorKey', () => {
  test('maps the app chord spelling to CodeMirror', () => {
    expect(toCodeMirrorKey('mod+b')).toBe('Mod-b')
    expect(toCodeMirrorKey('mod+shift+k')).toBe('Mod-Shift-k')
    expect(toCodeMirrorKey('ctrl+alt+delete')).toBe('Ctrl-Alt-Delete')
    expect(toCodeMirrorKey('meta+enter')).toBe('Meta-Enter')
  })

  test('modifiers are case-insensitive', () => {
    expect(toCodeMirrorKey('MOD+SHIFT+B')).toBe('Mod-Shift-b')
    expect(toCodeMirrorKey('Ctrl+I')).toBe('Ctrl-i')
  })

  test('single letters lowercase; named keys get their DOM key spelling', () => {
    expect(toCodeMirrorKey('B')).toBe('b')
    expect(toCodeMirrorKey('mod+F3')).toBe('Mod-F3')
    expect(toCodeMirrorKey('shift+tab')).toBe('Shift-Tab')
    expect(toCodeMirrorKey('mod+enter')).toBe('Mod-Enter')
    expect(toCodeMirrorKey('alt+arrowup')).toBe('Alt-ArrowUp')
    expect(toCodeMirrorKey('mod+pagedown')).toBe('Mod-PageDown')
  })

  test('the plus and minus keys are keys, not separators', () => {
    expect(toCodeMirrorKey('mod++')).toBe('Mod-+')
    expect(toCodeMirrorKey('mod+shift++')).toBe('Mod-Shift-+')
    expect(toCodeMirrorKey('+')).toBe('+')
    expect(toCodeMirrorKey('mod+-')).toBe('Mod--')
  })
})

describe('keymapFromCommands', () => {
  const bold: EditorCommand = {
    id: 'format.bold',
    label: 'Bold',
    keybinding: 'mod+b',
    group: 'format',
    run: toggleBold,
  }
  const chordless: EditorCommand = {
    id: 'x.none',
    label: 'None',
    group: 'editor',
    run: () => true,
  }
  const saveCmd: EditorCommand = {
    id: 'editor.save',
    label: 'Save',
    keybinding: 'mod+s',
    preventDefault: true,
    group: 'editor',
    run: saveDocument,
  }

  test('one binding per command with a keybinding, in CodeMirror spelling', () => {
    const bindings = keymapFromCommands([bold, chordless, saveCmd])
    expect(bindings).toHaveLength(2)
    expect(bindings[0]).toMatchObject({ key: 'Mod-b', run: toggleBold })
    expect(bindings[1]).toMatchObject({ key: 'Mod-s', run: saveDocument })
  })

  test('preventDefault carries over exactly when set', () => {
    const bindings = keymapFromCommands([bold, saveCmd])
    expect(bindings[0]?.preventDefault).toBeUndefined()
    expect(bindings[1]?.preventDefault).toBe(true)
  })
})

describe('editorDefaultKeymap', () => {
  test("is CodeMirror's defaultKeymap without Mod-/", () => {
    expect(defaultKeymap.some((binding) => binding.key === 'Mod-/')).toBe(true)
    expect(editorDefaultKeymap.some((binding) => binding.key === 'Mod-/')).toBe(false)
    expect(editorDefaultKeymap).toHaveLength(defaultKeymap.length - 1)
  })

  test('the markdown editor binds nothing to Mod-/', () => {
    const state = makeState('', { overrides: { onFind: () => {} } })
    const claims = state
      .facet(keymap)
      .flat()
      .filter((binding) => binding.key === 'Mod-/')
    expect(claims).toEqual([])
  })
})

describe('toChordRows', () => {
  const commands = compilePlugins(BUILTIN_PLUGINS).commands

  test('one row per catalogue command with a chord, in catalogue order', () => {
    const rows = toChordRows(commands)
    expect(rows.map((row) => row.id)).toEqual(
      commands.filter((command) => command.keybinding).map((command) => command.id),
    )
    expect(rows).toContainEqual({ id: 'format.bold', title: 'Bold', keybinding: 'mod+b' })
  })

  test('the find chords join only for a host with a find bar', () => {
    expect(toChordRows(commands).some((row) => row.id === 'find')).toBe(false)
    expect(toChordRows(commands, { find: true }).at(-1)).toEqual({
      id: 'find',
      title: 'Find in note',
      keybinding: NOTE_FIND_CHORDS,
    })
  })
})
