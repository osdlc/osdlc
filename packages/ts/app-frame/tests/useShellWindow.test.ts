/**
 * Window identity, and the registry that is scoped to it.
 *
 * The registry is keyed by window id, so two windows stay isolated within one
 * realm and a unit test can show it; the module doc of
 * `app/composables/useShellWindow.ts` says why.
 *
 * Everything here is pure or registry-level. `useShellWindow()` itself reads
 * Nuxt's `useState` and is exercised in the browser instead
 * ; its
 * parsing half is `parseShellWindowContext`, which is pure and is asserted
 * below.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { computed } from 'vue'
import {
  MAIN_SHELL_WINDOW_ID,
  commandVisibleInWindow,
  parseShellWindowContext,
  registerWindowCommand,
  resetWindowCommands,
  resolveWindowCommands,
  shellWindowId,
  shellWindowUrl,
  windowScopedCommands,
  type ShellWindowContext,
} from '../app/composables/useShellWindow'
import {
  moduleVisibleInWindow,
  registerModule,
  disposeModules,
  useNav,
  useOwnedNav,
  usePlatform,
  type CommandContribution,
} from '../app/composables/useContributions'

const noop = () => {}

const command = (id: string, windows?: CommandContribution['windows']): CommandContribution => ({
  id,
  title: id,
  run: noop,
  ...(windows ? { windows } : {}),
})

const WORKBENCH: ShellWindowContext = { id: MAIN_SHELL_WINDOW_ID, mode: 'workbench' }
const FOCUSED: ShellWindowContext = { id: 'focus-v1', mode: 'focused', item: 'v1' }

beforeEach(() => {
  disposeModules()
  resetWindowCommands()
})
afterEach(() => {
  disposeModules()
  resetWindowCommands()
})

describe('window identity is derived, not minted', () => {
  test('the workbench is `main` — Tauri’s own default label for the first window', () => {
    expect(shellWindowId('workbench')).toBe(MAIN_SHELL_WINDOW_ID)
    // A workbench window has no item, and an item cannot make it one.
    expect(shellWindowId('workbench', 'v1')).toBe(MAIN_SHELL_WINDOW_ID)
  })

  test('a focused window’s id is a function of its item, so opening twice is idempotent', () => {
    expect(shellWindowId('focused', 'v1')).toBe('focus-v1')
    expect(shellWindowId('focused', 'v1')).toBe(shellWindowId('focused', 'v1'))
    expect(shellWindowId('focused', 'v2')).not.toBe(shellWindowId('focused', 'v1'))
  })

  test('a uuid — what a host typically mints — passes through untouched', () => {
    const uuid = '2f5a9c1e-7b3d-4a6f-9c2e-1d8b0a4f6e37'
    expect(shellWindowId('focused', uuid)).toBe(`focus-${uuid}`)
  })

  test('characters a Tauri label forbids are folded, not passed through to fail later', () => {
    expect(shellWindowId('focused', 'a b/c:d_e.f')).toBe('focus-a_b/c:d_e_f')
  })

  test('a focused window with no item is not a focused window', () => {
    // Degrading to the full shell beats rendering a shell with no identity.
    expect(parseShellWindowContext('?win=focused')).toEqual(WORKBENCH)
    expect(parseShellWindowContext('?item=v1')).toEqual(WORKBENCH)
    expect(parseShellWindowContext('')).toEqual(WORKBENCH)
    expect(parseShellWindowContext('?win=nonsense&item=v1')).toEqual(WORKBENCH)
  })

  test('the pair round-trips through the URL the opener builds', () => {
    const url = shellWindowUrl('focused', 'v1')
    expect(url).toBe('/?win=focused&item=v1')
    expect(parseShellWindowContext(url.slice(url.indexOf('?')))).toEqual(FOCUSED)
  })

  test('an item id that needs escaping survives the round trip verbatim', () => {
    const id = 'a b&c=d'
    const url = shellWindowUrl('focused', id)
    expect(url).toContain('item=a+b%26c%3Dd')
    expect(parseShellWindowContext(url.slice(url.indexOf('?'))).item).toBe(id)
  })

  test('a workbench window boots at the bare path — no query to strip', () => {
    expect(shellWindowUrl('workbench')).toBe('/')
    expect(shellWindowUrl('focused', 'v1', '/apps/checks')).toBe('/apps/checks?win=focused&item=v1')
  })
})

describe('absence is “every window”', () => {
  test('a command that declares nothing exists in both modes', () => {
    const c = command('x')
    expect(commandVisibleInWindow(c, 'workbench')).toBe(true)
    expect(commandVisibleInWindow(c, 'focused')).toBe(true)
  })

  test('a declaration is exact — it admits the modes it names and no others', () => {
    expect(commandVisibleInWindow(command('x', ['workbench']), 'focused')).toBe(false)
    expect(commandVisibleInWindow(command('x', ['focused']), 'workbench')).toBe(false)
    expect(commandVisibleInWindow(command('x', ['workbench', 'focused']), 'focused')).toBe(true)
  })

  test('a module that declares nothing exists in both modes', () => {
    expect(moduleVisibleInWindow({ id: 'm', title: 'M' }, 'focused')).toBe(true)
    expect(moduleVisibleInWindow({ id: 'm', title: 'M', windows: ['workbench'] }, 'focused')).toBe(
      false,
    )
  })

  test('the surface mode is a third mode, and every existing declaration excludes it', () => {
    // `surface` is a third window mode: an existing declaration naming
    // workbench/focused does not reach it, which keeps a workbench verb (and
    // the host's whole vault manager) out of a window that is one form.
    // Absence still means every mode, so a registration that says nothing is
    // unchanged.
    expect(commandVisibleInWindow(command('x'), 'surface')).toBe(true)
    expect(commandVisibleInWindow(command('x', ['workbench']), 'surface')).toBe(false)
    expect(commandVisibleInWindow(command('x', ['workbench', 'focused']), 'surface')).toBe(false)
    expect(commandVisibleInWindow(command('x', ['surface']), 'workbench')).toBe(false)
    expect(moduleVisibleInWindow({ id: 'm', title: 'M', windows: ['workbench'] }, 'surface')).toBe(
      false,
    )
  })
})

describe('two window contexts, one realm', () => {
  test('a window-local command resolves in its own window and NOWHERE else', () => {
    registerWindowCommand(WORKBENCH.id, command('workbench.only'))
    registerWindowCommand(FOCUSED.id, command('focused.only'))

    expect(
      resolveWindowCommands([], WORKBENCH, { runtime: 'web', os: 'mac' }).map((c) => c.id),
    ).toEqual(['workbench.only'])
    expect(
      resolveWindowCommands([], FOCUSED, { runtime: 'web', os: 'mac' }).map((c) => c.id),
    ).toEqual(['focused.only'])
  })

  test('the two resolutions are computed from the same global list and still differ', () => {
    // This is the shape the palette actually sees: ONE registry of globals, two
    // windows reading it. If scoping were left to each webview having its own
    // module singleton there would be nothing here to assert.
    const globals = [
      command('always'),
      command('workbench.verb', ['workbench']),
      command('focused.verb', ['focused']),
    ]
    registerWindowCommand(FOCUSED.id, command('focused.local'))

    expect(
      resolveWindowCommands(globals, WORKBENCH, { runtime: 'web', os: 'mac' }).map((c) => c.id),
    ).toEqual(['always', 'workbench.verb'])
    expect(
      resolveWindowCommands(globals, FOCUSED, { runtime: 'web', os: 'mac' }).map((c) => c.id),
    ).toEqual(['always', 'focused.verb', 'focused.local'])
  })

  test('globals come first, then the window’s own — a stable order for the palette', () => {
    registerWindowCommand(WORKBENCH.id, command('local'))
    expect(
      resolveWindowCommands([command('global')], WORKBENCH, { runtime: 'web', os: 'mac' }).map(
        (c) => c.id,
      ),
    ).toEqual(['global', 'local'])
  })

  test('the returned disposer takes back exactly what it registered', () => {
    const dispose = registerWindowCommand(WORKBENCH.id, command('temp'))
    registerWindowCommand(WORKBENCH.id, command('kept'))
    expect(windowScopedCommands(WORKBENCH.id).map((c) => c.id)).toEqual(['temp', 'kept'])

    dispose()
    expect(windowScopedCommands(WORKBENCH.id).map((c) => c.id)).toEqual(['kept'])
    // Idempotent: disposing twice must not remove the neighbour.
    dispose()
    expect(windowScopedCommands(WORKBENCH.id).map((c) => c.id)).toEqual(['kept'])
  })

  test('every registration AND every disposal reaches a computed reading the registry', () => {
    // Pins the `??=` trap described in `registerWindowCommand`: on broken code
    // the first registration still lands, so this registers and disposes twice.
    const view = computed(() =>
      resolveWindowCommands([], WORKBENCH, { runtime: 'web', os: 'mac' }).map((c) => c.id),
    )
    expect(view.value).toEqual([])

    const disposeFirst = registerWindowCommand(WORKBENCH.id, command('first'))
    expect(view.value).toEqual(['first'])

    const disposeSecond = registerWindowCommand(WORKBENCH.id, command('second'))
    expect(view.value, 'the SECOND push is the one a raw array drops').toEqual(['first', 'second'])

    disposeFirst()
    expect(view.value).toEqual(['second'])
    disposeSecond()
    expect(view.value).toEqual([])
  })

  test('a command id registered twice in one window warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    registerWindowCommand(WORKBENCH.id, command('twice'))
    registerWindowCommand(FOCUSED.id, command('twice'))
    expect(warn).not.toHaveBeenCalled()
    registerWindowCommand(WORKBENCH.id, command('twice'))
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('command twice is already registered'),
    )
    warn.mockRestore()
  })

  test('an unknown window id resolves to the globals it admits, not to a crash', () => {
    const globals = [command('always'), command('wb', ['workbench'])]
    const stranger: ShellWindowContext = { id: 'focus-never-opened', mode: 'focused' }
    expect(
      resolveWindowCommands(globals, stranger, { runtime: 'web', os: 'mac' }).map((c) => c.id),
    ).toEqual(['always'])
  })
})

describe('a module’s declaration reaches its commands', () => {
  const vaults = {
    id: 'vaults',
    title: 'Vaults',
    windows: ['workbench'] as const,
    contributes: {
      nav: [{ label: 'Home', to: '/apps/vaults' }],
      commands: [command('vaults.open')],
    },
  }
  const checks = {
    id: 'checks',
    title: 'Checks',
    contributes: {
      nav: [{ label: 'Checks', to: '/apps/checks' }],
      commands: [command('checks.scan')],
    },
  }

  test('a workbench-only module contributes no nav row to a focused window', () => {
    registerModule(vaults)
    registerModule(checks)
    expect(useNav('workbench').value.map((r) => r.to)).toEqual(['/apps/vaults', '/apps/checks'])
    expect(useNav('focused').value.map((r) => r.to)).toEqual(['/apps/checks'])
    // No argument means "everything registered".
    expect(useNav().value.map((r) => r.to)).toEqual(['/apps/vaults', '/apps/checks'])
  })

  test('and no strip entry, which reads the owned rows', () => {
    registerModule(vaults)
    registerModule(checks)
    expect(useOwnedNav('focused').value.map((r) => r.moduleId)).toEqual(['checks'])
    expect(useOwnedNav().value.map((r) => r.moduleId)).toEqual(['vaults', 'checks'])
  })

  test('the module’s window declaration is STAMPED onto its commands', () => {
    // The two levels cannot drift: filtering the nav but leaving the command
    // would leave the vault manager one ⌘K away from a focused window.
    registerModule(vaults)
    registerModule(checks)
    const globals = usePlatform().commands
    expect(
      resolveWindowCommands(globals, FOCUSED, { runtime: 'web', os: 'mac' }).map((c) => c.id),
    ).toEqual(['checks.scan'])
    expect(
      resolveWindowCommands(globals, WORKBENCH, { runtime: 'web', os: 'mac' }).map((c) => c.id),
    ).toEqual(['vaults.open', 'checks.scan'])
  })

  test('a command that declares its own windows wins over its module’s', () => {
    registerModule({
      id: 'mixed',
      title: 'Mixed',
      windows: ['workbench'],
      contributes: { commands: [command('mixed.everywhere', ['workbench', 'focused'])] },
    })
    expect(
      resolveWindowCommands(usePlatform().commands, FOCUSED, { runtime: 'web', os: 'mac' }).map(
        (c) => c.id,
      ),
    ).toEqual(['mixed.everywhere'])
  })

  test('stamping does not mutate the caller’s own manifest object', () => {
    const manifest = {
      id: 'stamped',
      title: 'Stamped',
      windows: ['workbench'] as const,
      contributes: { commands: [command('stamped.verb')] },
    }
    registerModule(manifest)
    expect(manifest.contributes.commands[0]!.windows).toBeUndefined()
    expect(usePlatform().commands[0]!.windows).toEqual(['workbench'])
  })
})
