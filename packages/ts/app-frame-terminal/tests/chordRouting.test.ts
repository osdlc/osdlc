/**
 * The window dispatcher and the terminal's key routing choose with one function,
 * `pickPress`. This holds them to the same command on shared chords, for the
 * real terminal module's commands, with the person's own chords included.
 */
import { beforeAll, describe, expect, test, vi } from 'vitest'

import type { CommandContribution } from '@osdlc/app-frame/app/composables/useContributions'
import { resolveWindowCommands } from '@osdlc/app-frame/app/composables/useShellWindow'
import type { KeybindingOs } from '@osdlc/app-frame/app/utils/keybinding'
import {
  commandChords,
  findChordConflicts,
  keybindingEntries,
  pickPress,
} from '@osdlc/app-frame/app/utils/keybindingRegistry'
import { createKeyHandler } from '@osdlc/terminal-vue/core'
import { createTerminalModule, type TerminalFrameHost } from '@osdlc/terminal-vue/module'
import { isAppChord, matchChord, parseChord } from '@osdlc/ui/app/utils/chords'
import { terminalCommandPicker } from '../app/utils/pickTerminalCommand.ts'

beforeAll(() => {
  Object.assign(globalThis, { isAppChord, matchChord, parseChord })
})

/** The commands the terminal module registers. */
function terminalCommands(): CommandContribution[] {
  const commands: CommandContribution[] = []
  const host: TerminalFrameHost = {
    panelRegion: () => null,
    pickCommand: () => undefined,
    mac: () => false,
    windowKey: () => 'w',
  }
  createTerminalModule({
    keys: { service: { name: 'service' }, transport: { name: 'transport' } },
    host,
    panel: {},
  }).setup({
    effect: () => () => {},
    registerCommand: (command: CommandContribution) => {
      commands.push(command)
      return () => {}
    },
    registerContextKey: () => ({ set() {} }),
    registerPanel: () => () => {},
    registerSettings: () => () => {},
    registerContextMenu: () => () => {},
    provide: () => () => {},
    use: () => ({}),
  } as never)
  return commands
}

const frame: CommandContribution[] = [
  { id: 'shell.commandPalette', title: 'Palette', keybinding: 'mod+k', run: () => {} },
  {
    id: 'shell.commandPaletteCommands',
    title: 'Commands',
    keybinding: 'mod+shift+p',
    run: () => {},
  },
  // Shares terminal.find's chord by mistake, registered later.
  { id: 'terminal.x', title: 'X', keybinding: 'mod+f', when: 'inputFocus', run: () => {} },
]

const resolve = (os: KeybindingOs, overrides: Record<string, string[]> = {}) =>
  resolveWindowCommands(
    [...terminalCommands(), ...frame],
    { id: 'main', mode: 'workbench' },
    { runtime: 'desktop', os },
    overrides,
  )

/** Press `init` in a focused terminal; what the key handler ran and what the dispatcher runs. */
function pressInTerminal(
  os: KeybindingOs,
  init: KeyboardEventInit,
  overrides?: Record<string, string[]>,
) {
  const entries = keybindingEntries(resolve(os, overrides))
  const held: Record<string, boolean> = { terminalFocus: true, inputFocus: true }
  const pickCommand = terminalCommandPicker(
    () => entries,
    () => os,
    () => undefined,
  )
  const dispatch = (event: KeyboardEvent) =>
    pickPress(entries, event, os, {
      editable: true,
      handled: event.defaultPrevented,
      lookup: (key) => held[key],
    })?.command
  const run = vi.fn()
  const handler = createKeyHandler({
    pick: (event) => pickCommand(event, held),
    config: () => ({ commandsToSkipShell: [], sendKeybindingsToShell: false }),
    run: (command) => run(command.id),
    mac: () => os === 'mac',
    hasSelection: () => false,
    perform: () => {},
  })
  const event = new KeyboardEvent('keydown', { cancelable: true, bubbles: true, ...init })
  const stop = vi.spyOn(event, 'stopPropagation')
  const toShell = handler(event)
  const dispatched = stop.mock.calls.length === 0 ? dispatch(event)?.id : undefined
  return { toShell, handler: run.mock.calls[0]?.[0] as string | undefined, dispatched }
}

describe('a press in a focused terminal', () => {
  test.each([
    ['mac', { key: 'k', metaKey: true }, 'terminal.clear'],
    ['mac', { key: 'f', metaKey: true }, 'terminal.x'],
    ['mac', { key: 'd', metaKey: true }, 'terminal.split'],
    ['mac', { key: '\\', metaKey: true }, 'terminal.split'],
    ['mac', { key: 'D', metaKey: true, shiftKey: true }, 'terminal.splitDown'],
    ['mac', { key: '|', code: 'Backslash', metaKey: true, shiftKey: true }, 'terminal.splitDown'],
    ['mac', { key: 'P', metaKey: true, shiftKey: true }, 'shell.commandPaletteCommands'],
    ['linux', { key: '%', code: 'Digit5', ctrlKey: true, shiftKey: true }, 'terminal.split'],
  ] as const)('%s %j runs %s on exactly one side', (os, init, id) => {
    const { toShell, handler, dispatched } = pressInTerminal(os, init)
    expect(toShell).toBe(false)
    expect([handler, dispatched].filter((ran) => ran !== undefined)).toEqual([id])
  })

  test('ctrl+k stays the shell’s off macOS', () => {
    expect(pressInTerminal('linux', { key: 'k', ctrlKey: true })).toEqual({
      toShell: true,
      handler: undefined,
      dispatched: undefined,
    })
  })

  test('the person’s own chord applies, and the declared one goes to the shell', () => {
    const overrides = { 'terminal.split': ['mod+u'] }
    expect(pressInTerminal('mac', { key: 'u', metaKey: true }, overrides).handler).toBe(
      'terminal.split',
    )
    expect(pressInTerminal('mac', { key: 'd', metaKey: true }, overrides).toShell).toBe(true)
  })
})

test('the splits show their first chord, and the module’s commands do not conflict', () => {
  for (const os of ['mac', 'windows', 'linux'] as const) {
    const own = resolve(os).filter((c) => c.id.startsWith('terminal.') && c.id !== 'terminal.x')
    expect(findChordConflicts(keybindingEntries(own), os), os).toEqual([])
  }
  const mac = resolve('mac')
  const split = mac.find((c) => c.id === 'terminal.split')
  expect(split!.keybinding).toBe('mod+d')
  expect(commandChords(split)).toEqual(['mod+d', 'mod+\\'])
  expect(resolve('linux').find((c) => c.id === 'terminal.splitDown')!.keybinding).toBeUndefined()
})
