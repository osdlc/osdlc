/**
 * The shortcuts panel's model: active-versus-elsewhere against a snapshot of the
 * context keys, the dispatcher's precedence on a shared chord, and display-only
 * rows staying out of the palette and the dispatcher.
 */
import { computed, ref } from 'vue'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

vi.mock('vue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue')>()),
  onMounted: (fn: () => void) => fn(),
  onUnmounted: () => {},
}))

import {
  chordHint,
  isAppChord,
  isEditableEvent,
  matchChord,
  parseChord,
} from '@osdlc/ui/app/utils/chords'
import {
  disposeModules,
  registerModule,
  useContributions,
  type CommandContribution,
} from '../app/composables/useContributions'
import {
  resolveCommandKeybinding,
  resolveWindowCommands,
  resetWindowCommands,
} from '../app/composables/useShellWindow'
import type { KeybindingEnv } from '../app/utils/keybinding'
import { resetContextKeys, useContextKeys } from '../app/composables/useContextKeys'
import { useKeybindings } from '../app/composables/useKeybindings'
import {
  registerShortcuts,
  resetShortcuts,
  toggleShortcutsPanel,
  useShortcuts,
  useShortcutsPanel,
} from '../app/composables/useShortcuts'
import { resetCapture, trackSurfaceOpen, useCapture } from '../app/composables/useCapture'
import {
  buildShortcutSheet,
  clauseContext,
  filterSheet,
  readableClause,
  snapshotContext,
  type ContextNames,
} from '../app/utils/shortcutSheet'
import { parseWhen, type ContextValue } from '../app/utils/when'

const windowCommands = () =>
  resolveWindowCommands(
    useContributions().commands,
    { id: 'main', mode: 'workbench' } as never,
    WEB_MAC,
  )

let listener: ((e: KeyboardEvent) => void) | undefined

beforeAll(() => {
  Object.assign(globalThis, {
    registerSettings: () => () => {},
    registerContextMenu: () => () => {},
    registerDeepLink: () => () => {},
    matchChord,
    isAppChord,
    isEditableEvent,
    parseChord,
    useDsOs: () => ({ os: ref('mac') }),
    useWindowCommands: () => computed(windowCommands),
  })
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, fn: never) => {
    if (type === 'keydown') listener = fn
    else add(type, fn)
  }) as never)
  useKeybindings()
})

afterEach(() => {
  disposeModules()
  resetWindowCommands()
  resetContextKeys()
  resetShortcuts()
})

const ran: string[] = []
function cmd(id: string, keybinding: string, when?: string): CommandContribution {
  return {
    id,
    title: id,
    keybinding,
    ...(when ? { when } : {}),
    run: () => void ran.push(id),
  }
}

const names: ContextNames = {
  module: (id) => ({ notes: 'Notes', terminal: 'Terminal' })[id],
  keyOwner: (key) => (key === 'terminalFocus' ? 'terminal' : undefined),
  panel: (id) => (id === 'outline' ? 'Outline' : undefined),
}

const WEB_MAC: KeybindingEnv = { runtime: 'web', os: 'mac' }

function sheet(
  commands: CommandContribution[],
  snapshot: Record<string, ContextValue>,
  shortcuts: Parameters<typeof buildShortcutSheet>[0]['shortcuts'] = [],
  env: KeybindingEnv = WEB_MAC,
) {
  return buildShortcutSheet({
    commands: commands.map((command) => resolveCommandKeybinding(command, env)),
    shortcuts,
    env,
    snapshot: (key) => snapshot[key],
    names,
  })
}

const ids = (rows: readonly { key: string }[]) => rows.map((r) => r.key)
const flat = (groups: readonly { rows: readonly { key: string }[] }[]) =>
  groups.flatMap((g) => ids(g.rows))

describe('active versus elsewhere', () => {
  const commands = [
    cmd('palette', 'mod+k'),
    cmd('notes.new', 'mod+n', "activeModule == 'notes'"),
    cmd('terminal.kill', 'mod+shift+w', 'terminalFocus'),
    cmd('outline.next', 'mod+j', 'panelFocus.outline'),
    cmd('rename', 'f2', '!inputFocus'),
    cmd('odd', 'mod+u', 'flag && !other'),
  ]

  test('in notes with focus on the page', () => {
    const s = sheet(commands, { activeModule: 'notes', inputFocus: false })
    expect(flat(s.active)).toEqual(['notes.new', 'palette', 'rename'])
    expect(s.active.map((g) => g.label)).toEqual(['Notes', 'Global', 'Other'])
    expect(s.elsewhere.map((g) => [g.label, ids(g.rows)])).toEqual([
      ['Outline', ['outline.next']],
      ['Terminal', ['terminal.kill']],
      ['Other', ['odd']],
    ])
    expect(s.elsewhere.at(-1)!.rows[0]!.note).toBe('flag and not other')
  })

  test('the snapshot decides, so a text field drops bare chords and a terminal adds its own', () => {
    const s = sheet(commands, { inputFocus: true, terminalFocus: true })
    expect(flat(s.active)).toEqual(['terminal.kill', 'palette'])
    const labels = s.elsewhere.map((g) => g.label)
    expect(labels).toContain('Notes')
    // `rename` is a bare chord and `!inputFocus`, so it is not active from a text field.
    expect(s.elsewhere.find((g) => g.label === 'Other')!.rows.map((r) => r.key)).toEqual([
      'odd',
      'rename',
    ])
  })

  test('one press spelled two ways: a command does not take it from itself, and Shift goes first', () => {
    const run = () => {}
    const twice = sheet([{ id: 'x', title: 'X', keybindings: ['mod+?', 'mod+shift+/'], run }], {})
    expect(flat(twice.active)).toEqual(['x'])
    expect(twice.elsewhere).toEqual([])
    const two = sheet(
      [
        { id: 'slash', title: 'Slash', keybinding: 'mod+shift+/', run },
        { id: 'question', title: 'Question', keybinding: 'mod+?', run },
      ],
      {},
    )
    expect(flat(two.active)).toEqual(['slash'])
    expect(two.elsewhere[0]!.rows[0]).toMatchObject({
      key: 'question',
      note: 'Taken here by Slash',
    })
  })

  test('display-only rows land under their declared context', () => {
    const s = sheet([], {}, [
      { from: 'notes', id: 'bold', title: 'Bold', keybinding: 'mod+b', context: 'Editor' },
      { from: 'notes', id: 'find', title: 'Find', keybinding: ['mod+f', 'f3'], context: 'Editor' },
    ])
    expect(s.elsewhere).toEqual([])
    expect(s.active).toEqual([
      {
        label: 'Editor',
        rows: [
          { key: 'notes/bold', title: 'Bold', chords: ['mod+b'] },
          { key: 'notes/find', title: 'Find', chords: ['mod+f', 'f3'] },
        ],
      },
    ])
  })

  test('a display-only row is active while its when holds, and always without one', () => {
    const rows = [
      {
        from: 'notes',
        id: 'bold',
        title: 'Bold',
        keybinding: 'mod+b',
        context: 'Editor',
        when: 'notesEditorFocus',
      },
      { from: 'notes', id: 'find', title: 'Find', keybinding: 'mod+f', context: 'Editor' },
    ]
    const inEditor = sheet([], { notesEditorFocus: true }, rows)
    expect(inEditor.active.map((g) => [g.label, ids(g.rows)])).toEqual([
      ['Editor', ['notes/bold', 'notes/find']],
    ])
    expect(inEditor.elsewhere).toEqual([])
    const outside = sheet([], {}, rows)
    expect(flat(outside.active)).toEqual(['notes/find'])
    expect(flat(outside.elsewhere)).toEqual(['notes/bold'])
  })

  test('snapshotContext reads the keys of display-only rows too', () => {
    const snap = snapshotContext([], (key) => (key === 'notesEditorFocus' ? true : undefined), [
      {
        id: 'bold',
        title: 'Bold',
        keybinding: 'mod+b',
        context: 'Editor',
        when: 'notesEditorFocus',
      },
    ])
    expect(Object.fromEntries(snap)).toEqual({ notesEditorFocus: true })
  })

  test('a command registered twice is listed once, under its winning section', () => {
    const toggle = cmd('terminal.toggle', 'ctrl+`')
    const s = sheet([toggle, { ...toggle }], {})
    const all = [...flat(s.active), ...flat(s.elsewhere)]
    expect(all).toEqual(['terminal.toggle'])
  })

  test('an active display-only row takes its chord from a command', () => {
    const find = cmd('notes.find', 'mod+f', "activeModule == 'notes'")
    const row = {
      id: 'find',
      title: 'Find in note',
      keybinding: 'Mod+F',
      context: 'Editor',
      when: 'notesEditorFocus',
    }
    const inEditor = sheet([find], { activeModule: 'notes', notesEditorFocus: true }, [
      { ...row, from: 'notes' },
    ])
    expect(flat(inEditor.active)).toEqual(['notes/find'])
    expect(inEditor.elsewhere).toEqual([
      {
        label: 'Notes',
        rows: [
          {
            key: 'notes.find',
            title: 'notes.find',
            chords: ['mod+f'],
            note: 'Taken here by Find in note',
          },
        ],
      },
    ])
    // Out of the editor the row is inactive and the command is active again.
    const outside = sheet([find], { activeModule: 'notes', notesEditorFocus: false }, [
      { ...row, from: 'notes' },
    ])
    expect(flat(outside.active)).toEqual(['notes.find'])
  })

  test('snapshotContext keeps every key a clause reads, plus inputFocus', () => {
    const live = new Map<string, ContextValue>([
      ['activeModule', 'notes'],
      ['terminalFocus', true],
      ['inputFocus', true],
      ['unrelated', 'x'],
    ])
    const snap = snapshotContext(commands, (key) => live.get(key))
    expect(Object.fromEntries(snap)).toEqual({
      activeModule: 'notes',
      terminalFocus: true,
      inputFocus: true,
    })
    // A copy: later focus changes do not reach it.
    live.set('inputFocus', false)
    expect(snap.get('inputFocus')).toBe(true)
  })
})

describe('precedence on a shared chord', () => {
  test('only the winner is active; the loser says what takes its chord', () => {
    const s = sheet(
      [cmd('global', 'mod+e'), cmd('notes.toggle', 'mod+e', "activeModule == 'notes'")],
      { activeModule: 'notes' },
    )
    expect(flat(s.active)).toEqual(['notes.toggle'])
    const global = s.elsewhere.find((g) => g.label === 'Global')!.rows[0]!
    expect(global).toMatchObject({ key: 'global', note: 'Taken here by notes.toggle' })
  })

  test('among equals the later registration wins, as in the dispatcher', () => {
    const s = sheet([cmd('first', 'mod+e'), cmd('second', 'shift+mod+e')], {})
    // Different chords: both active.
    expect(flat(s.active)).toEqual(['first', 'second'])
    const shared = sheet([cmd('first', 'mod+shift+e'), cmd('second', 'shift+mod+e')], {})
    expect(flat(shared.active)).toEqual(['second'])
  })
})

describe('display-only rows', () => {
  test('reach neither the window command list nor the dispatcher', () => {
    registerShortcuts('notes', [
      { id: 'bold', title: 'Bold', keybinding: 'mod+b', context: 'Editor' },
    ])
    expect(useShortcuts().value).toHaveLength(1)
    expect(windowCommands()).toEqual([])
    ran.length = 0
    const e = new KeyboardEvent('keydown', { key: 'b', metaKey: true, cancelable: true })
    listener!(e)
    expect(e.defaultPrevented).toBe(false)
    expect(ran).toEqual([])
  })

  test('a module registers them from setup and they leave with it', () => {
    const handle = registerModule({
      id: 'notes',
      title: 'Notes',
      setup: (ctx) => {
        ctx.registerShortcuts([
          { id: 'bold', title: 'Bold', keybinding: 'mod+b', context: 'Editor' },
        ])
      },
    })
    expect(useShortcuts().value.map((r) => `${r.from}/${r.id}`)).toEqual(['notes/bold'])
    handle.unregister()
    expect(useShortcuts().value).toEqual([])
  })

  test('a duplicate id from one module is ignored', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const row = { id: 'bold', title: 'Bold', keybinding: 'mod+b', context: 'Editor' }
    registerShortcuts('notes', [row])
    const dispose = registerShortcuts('notes', [row])
    expect(useShortcuts().value).toHaveLength(1)
    dispose()
    expect(useShortcuts().value).toHaveLength(1)
    warn.mockRestore()
  })
})

describe('runtime-specific chords', () => {
  const closeTab: CommandContribution = {
    id: 'shell.closeTab',
    title: 'Close Tab',
    keybinding: { desktop: 'mod+w' },
    when: 'tabSource.close || isDesktop',
    run: () => {},
  }

  test('on the web a desktop-only chord is listed with its desktop hint', () => {
    const s = sheet([closeTab], { 'tabSource.close': true })
    expect(s.active).toEqual([])
    expect(s.elsewhere).toEqual([
      {
        label: 'Tabs',
        rows: [
          {
            key: 'shell.closeTab',
            title: 'Close Tab',
            chords: [],
            otherRuntime: { runtime: 'desktop', chord: 'mod+w' },
          },
        ],
      },
    ])
  })

  test('on the desktop it is an ordinary chord with no hint', () => {
    const s = sheet([closeTab], { isDesktop: true }, [], { runtime: 'desktop', os: 'mac' })
    expect(s.active).toEqual([
      {
        label: 'Tabs',
        rows: [{ key: 'shell.closeTab', title: 'Close Tab', chords: ['mod+w'] }],
      },
    ])
  })

  test('a chord that differs by runtime hints the other one', () => {
    const s = sheet([{ ...closeTab, keybinding: { desktop: 'mod+w', web: 'alt+w' } }], {
      'tabSource.close': true,
    })
    expect(s.active[0]?.rows[0]).toMatchObject({
      chords: ['alt+w'],
      otherRuntime: { runtime: 'desktop', chord: 'mod+w' },
    })
  })

  test('display-only rows resolve a map, and drop out where unbound', () => {
    const s = sheet([], {}, [
      {
        from: 'a',
        id: 'x',
        title: 'X',
        keybinding: { web: 'mod+x' },
        context: 'Editor',
        when: 'editorFocus',
      },
      {
        from: 'a',
        id: 'y',
        title: 'Y',
        keybinding: { desktop: 'mod+y' },
        context: 'Editor',
        when: 'editorFocus',
      },
    ])
    expect(s.elsewhere).toEqual([
      { label: 'Editor', rows: [{ key: 'a/x', title: 'X', chords: ['mod+x'] }] },
    ])
  })

  test("the filter matches the other runtime's chord", () => {
    const s = sheet([closeTab], { 'tabSource.close': true })
    const hint = (c: string) => chordHint(c, 'mac')
    expect(flat(filterSheet(s, '⌘W', hint).elsewhere)).toEqual(['shell.closeTab'])
    expect(filterSheet(s, '⌘Q', hint)).toEqual({ active: [], elsewhere: [] })
  })

  test('window commands carry the resolved chord and the declared map', () => {
    registerModule({ id: 'tabs', title: 'Tabs', contributes: { commands: [closeTab] } })
    const ctx = { id: 'main', mode: 'workbench' } as never
    const [desktop] = resolveWindowCommands(useContributions().commands, ctx, {
      runtime: 'desktop',
      os: 'linux',
    })
    expect(desktop).toMatchObject({ keybinding: 'mod+w', keybindingMap: { desktop: 'mod+w' } })
    const [web] = resolveWindowCommands(useContributions().commands, ctx, WEB_MAC)
    expect(web!.keybinding).toBeUndefined()
  })
})

describe('labels and filtering', () => {
  test('clauseContext names the module, the panel, or the key owner', () => {
    expect(clauseContext(parseWhen("activeModule == 'notes' && !x"), names)).toBe('Notes')
    expect(clauseContext(parseWhen("'notes' == activeModule"), names)).toBe('Notes')
    expect(clauseContext(parseWhen('panelFocus.outline'), names)).toBe('Outline')
    expect(clauseContext(parseWhen('terminalFocus && inputFocus'), names)).toBe('Terminal')
    expect(clauseContext(parseWhen("activeModule != 'notes'"), names)).toBeUndefined()
  })

  test('clauseContext groups the frame tabSource keys under Tabs', () => {
    expect(clauseContext(parseWhen('tabSource'), names)).toBe('Tabs')
    expect(clauseContext(parseWhen('tabSource.move && !inputFocus'), names)).toBe('Tabs')
    expect(clauseContext(parseWhen('tabSourceX'), names)).toBeUndefined()
  })

  test('readableClause keeps != and words the rest', () => {
    expect(readableClause("!a && (b || c != 'x')")).toBe("not a and (b or c != 'x')")
  })

  test('the filter matches title, chord hint and group', () => {
    const s = sheet(
      [cmd('palette', 'mod+k'), cmd('notes.new', 'mod+n', "activeModule == 'notes'")],
      {},
    )
    const hint = (c: string) => chordHint(c, 'mac')
    expect(flat(filterSheet(s, 'palette', hint).active)).toEqual(['palette'])
    expect(filterSheet(s, '⌘N', hint).elsewhere.map((g) => g.label)).toEqual(['Notes'])
    expect(filterSheet(s, 'notes', hint).active).toEqual([])
    expect(filterSheet(s, 'zzz', hint)).toEqual({ active: [], elsewhere: [] })
  })
})

describe('opening the panel from the ⌘K palette', () => {
  afterEach(() => {
    resetCapture()
    useShortcutsPanel().open.value = false
  })

  test('uses the context from before the palette took focus', () => {
    const keys = useContextKeys()
    const capture = useCapture()
    const rows = [
      {
        id: 'bold',
        title: 'Bold',
        keybinding: 'mod+b',
        context: 'Editor',
        when: 'notesEditorFocus',
      },
    ]
    const take = () => snapshotContext([], (key) => keys.get(key), rows)
    const surface = trackSurfaceOpen(take)

    keys.set('notesEditorFocus', true)
    capture.open({ mode: 'commands' })
    // The palette's input takes focus.
    keys.set('notesEditorFocus', undefined)
    keys.set('inputFocus', true)
    toggleShortcutsPanel(take, surface.current())

    const { open, snapshot } = useShortcutsPanel()
    expect(open.value).toBe(true)
    expect(Object.fromEntries(snapshot.value)).toEqual({ notesEditorFocus: true })
    surface.stop()
  })

  test('with the palette closed, the context is read at the press', () => {
    const keys = useContextKeys()
    const capture = useCapture()
    const take = () => snapshotContext([], (key) => keys.get(key))
    const surface = trackSurfaceOpen(take)

    capture.open({ mode: 'commands' })
    capture.close()
    keys.set('inputFocus', true)
    expect(surface.current()).toBeNull()
    toggleShortcutsPanel(take, surface.current())

    expect(Object.fromEntries(useShortcutsPanel().snapshot.value)).toEqual({ inputFocus: true })
    surface.stop()
  })
})

describe('several chords', () => {
  const env: KeybindingEnv = { runtime: 'desktop', os: 'mac' }
  const names = { module: () => undefined, keyOwner: () => undefined, panel: () => undefined }
  const resolve = (command: Partial<CommandContribution>, override?: string[]) =>
    resolveCommandKeybinding(
      { id: 'x', title: 'X', run: () => {}, ...command } as CommandContribution,
      env,
      override,
    )
  const sheetOf = (commands: ReturnType<typeof resolve>[]) =>
    buildShortcutSheet({ commands, shortcuts: [], env, snapshot: () => undefined, names })

  test('share the command’s row', () => {
    const sheet = sheetOf([resolve({ keybinding: ['mod+d', 'mod+u'] })])
    expect(sheet.active).toMatchObject([{ rows: [{ key: 'x', chords: ['mod+d', 'mod+u'] }] }])
  })

  test('split when another command takes one of them', () => {
    const sheet = sheetOf([
      resolve({ keybinding: ['mod+d', 'mod+u'] }),
      resolve({ id: 'y', title: 'Y', keybinding: 'mod+u' }),
    ])
    expect(sheet.active[0]!.rows.map((r) => [r.key, r.chords])).toEqual([
      ['x', ['mod+d']],
      ['y', ['mod+u']],
    ])
    expect(sheet.elsewhere[0]!.rows).toMatchObject([
      { key: 'x', chords: ['mod+u'], note: 'Taken here by Y' },
    ])
  })

  test('chosen by the person show no chord for the other runtime', () => {
    const command = { keybinding: { desktop: 'mod+w', web: 'mod+e' } }
    expect(sheetOf([resolve(command)]).active[0]!.rows[0]!.otherRuntime).toBeDefined()
    expect(sheetOf([resolve(command, ['mod+u'])]).active[0]!.rows[0]).toEqual({
      key: 'x',
      title: 'X',
      chords: ['mod+u'],
    })
  })
})
