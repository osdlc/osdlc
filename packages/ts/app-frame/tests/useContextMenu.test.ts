import { afterEach, describe, expect, test, vi } from 'vitest'
import { ref } from 'vue'
import {
  contextMenuGroupsFor,
  registerContextMenu,
  registerContextMenuGroup,
  resolveContextMenuGroup,
  useContextMenu,
} from '../app/composables/useContextMenu'
import type { ContextMenuGroupDecl } from '../app/composables/useContributions'
import { chordHint } from '@osdlc/ui/app/utils/chords'

/**
 * The context menu's DYNAMIC groups — rows nobody can know until the menu is
 * open, e.g. the installed apps that can open the file under the cursor.
 *
 * Most of this drives what `openFor` composes — which groups a subject is
 * eligible for, in what order, and what a group answers — the same split
 * `useOpenIn.test.ts` makes between the capability and the chrome. `openFor`
 * reads `useDsOs()`, a Nuxt auto-import this package ships no runtime for, so
 * the suites that call it stub that global.
 */

/** A group that answers a fixed list and records what it was asked. */
function fake(
  id: string,
  rows: Array<{ id: string; label: string }> = [{ id: 'vscode', label: 'VS Code' }],
): { decl: ContextMenuGroupDecl; asked: unknown[]; ran: Array<[unknown, string]> } {
  const asked: unknown[] = []
  const ran: Array<[unknown, string]> = []
  return {
    decl: {
      id,
      label: 'Open in',
      list: async (subject) => {
        asked.push(subject)
        return rows
      },
      run: (subject, rowId) => {
        ran.push([subject, rowId])
      },
    },
    asked,
    ran,
  }
}

describe('group registration', () => {
  test('a target type with nothing registered has no groups', () => {
    expect(contextMenuGroupsFor('nothing.registered', {})).toEqual([])
  })

  test('groups accumulate across calls and come back in `order`', () => {
    const target = 'test.accumulate'
    registerContextMenuGroup(target, [{ ...fake('b').decl, order: 20 }])
    registerContextMenuGroup(target, [{ ...fake('a').decl, order: 10 }])

    expect(contextMenuGroupsFor(target, {}).map((g) => g.id)).toEqual(['a', 'b'])
  })

  test('`when` decides per subject, so one target type can carry both', () => {
    const target = 'test.when'
    registerContextMenuGroup(target, [
      { ...fake('files').decl, when: (s) => (s as { kind: string }).kind === 'file' },
      { ...fake('folders').decl, when: (s) => (s as { kind: string }).kind === 'folder' },
    ])

    expect(contextMenuGroupsFor(target, { kind: 'file' }).map((g) => g.id)).toEqual(['files'])
    expect(contextMenuGroupsFor(target, { kind: 'folder' }).map((g) => g.id)).toEqual(['folders'])
  })
})

describe('resolving a group', () => {
  test('the subject reaches `list`, and its rows come back verbatim', async () => {
    const { decl, asked } = fake('shell.openIn')
    const subject = { scopeItem: 'v1', path: 'Notes/a.md' }

    expect(await resolveContextMenuGroup(decl, subject)).toEqual([
      { id: 'vscode', label: 'VS Code' },
    ])
    expect(asked).toEqual([subject])
  })

  test('a `list` that rejects is the empty list, never a throw', async () => {
    const decl: ContextMenuGroupDecl = {
      id: 'shell.openIn',
      list: () => Promise.reject(new Error('the host is gone')),
      run: () => {},
    }

    expect(await resolveContextMenuGroup(decl, {})).toEqual([])
  })

  test('`run` is handed the bare row id, not the key the menu drew it under', () => {
    const { decl, ran } = fake('shell.openIn')
    decl.run({ path: 'a.md' }, 'vscode')

    expect(ran).toEqual([[{ path: 'a.md' }, 'vscode']])
  })
})

describe('dispatch', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    useContextMenu().state.open = false
  })

  test('a slow row settling after a second right-click leaves the newer menu open', async () => {
    vi.stubGlobal('useDsOs', () => ({ os: ref('mac') }))
    let settle!: () => void
    const disposeFile = registerContextMenu('dispatch-file', [
      {
        id: 'open-in',
        label: 'Open in',
        run: () => new Promise<void>((resolve) => (settle = resolve)),
      },
    ])
    const disposeFolder = registerContextMenu('dispatch-folder', [
      { id: 'copy-path', label: 'Copy path', run: () => {} },
    ])
    const menu = useContextMenu()

    menu.openFor('dispatch-file', 'a.md', 0, 0)
    const running = menu.dispatch('open-in')
    // DsContextMenu closes itself on select, before the row's run settles.
    menu.state.open = false
    menu.openFor('dispatch-folder', 'dir', 10, 10)
    settle()
    await running

    expect(menu.state.open, 'the folder menu is still on screen').toBe(true)
    expect(menu.state.groups[0]?.items.map((i) => i.label)).toEqual(['Copy path'])
    disposeFile()
    disposeFolder()
  })
})

describe('keybinding hints', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
    useContextMenu().state.open = false
  })

  test('a row whose keybinding is a map hints the chord for this runtime', () => {
    vi.stubGlobal('useDsOs', () => ({ os: ref('mac') }))
    vi.stubGlobal('chordHint', chordHint)
    const dispose = registerContextMenu('hint-tab', [
      { id: 'close', label: 'Close', keybinding: { desktop: 'mod+w' }, run: () => {} },
      {
        id: 'pin',
        label: 'Pin',
        keybinding: { web: 'mod+p', desktop: 'mod+shift+p' },
        run: () => {},
      },
    ])
    const menu = useContextMenu()
    const hints = () => menu.state.groups[0]?.items.map((i) => i.trailingHint)

    menu.openFor('hint-tab', 'a', 0, 0)
    expect(hints(), 'web').toEqual([undefined, '⌘P'])

    ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}
    menu.openFor('hint-tab', 'a', 0, 0)
    expect(hints(), 'desktop').toEqual(['⌘W', '⇧⌘P'])
    dispose()
  })

  test('a row that names a command hints that command’s chord in this window', () => {
    vi.stubGlobal('useDsOs', () => ({ os: ref('mac') }))
    vi.stubGlobal('chordHint', chordHint)
    vi.stubGlobal('useWindowCommands', () =>
      ref([{ id: 'tab.left', keybinding: 'mod+u' }, { id: 'tab.unbound' }]),
    )
    const row = (id: string, command: string) => ({
      id,
      label: id,
      keybinding: 'mod+shift+left',
      command,
      run: () => {},
    })
    const dispose = registerContextMenu('hint-command', [
      row('changed', 'tab.left'),
      row('unbound', 'tab.unbound'),
      row('absent', 'tab.elsewhere'),
    ])
    const menu = useContextMenu()
    menu.openFor('hint-command', 'a', 0, 0)
    expect(menu.state.groups[0]?.items.map((i) => i.trailingHint)).toEqual(['⌘U', undefined, '⇧⌘←'])
    dispose()
  })
})
