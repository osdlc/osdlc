/**
 * The registry gates: a section, command, nav row and menu entry whose
 * `requires` fails never resolves, and a module's value is stamped onto what
 * it contributes.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { useAccess } from '../app/composables/useAccess'
import { provideAccess, resetAccess } from '../app/composables/useAccess'
import {
  contextMenuGroupsFor,
  contextMenuItemsFor,
  registerContextMenu,
  registerContextMenuGroup,
} from '../app/composables/useContextMenu'
import {
  defineModule,
  registerModule,
  disposeModules,
  useContributions,
  useExtensionPoint,
  useNav,
  usePanels,
  type CommandContribution,
} from '../app/composables/useContributions'
import { registerSettings, useSettingsSections } from '../app/composables/useSettings'
import {
  MAIN_SHELL_WINDOW_ID,
  registerWindowCommand,
  resetWindowCommands,
  resolveWindowCommands,
  type ShellWindowContext,
} from '../app/composables/useShellWindow'
import type { AccessState } from '../app/utils/access'

const VIEW_ONLY: AccessState = { context: 'webRemote', grant: 'read', permissions: [] }
const FULL: AccessState = { context: 'webLocal', grant: 'full', permissions: ['write'] }
const CTX: ShellWindowContext = {
  id: MAIN_SHELL_WINDOW_ID,
  mode: 'workbench',
} as ShellWindowContext

const noop = () => {}
const command = (id: string, extra: Partial<CommandContribution> = {}): CommandContribution => ({
  id,
  title: id,
  run: noop,
  ...extra,
})

/** Provide the viewer's access and wait until it has arrived. */
async function load(state: AccessState): Promise<void> {
  provideAccess({ load: async () => state })
  const access = useAccess()
  await vi.waitFor(() => expect(access.ready.value).toBe(true))
}

// `registerModule` fans out through Nuxt auto-imports, i.e. free identifiers on
// `globalThis`. The settings and menu registries have no reset, so the fixture
// registers once for the file.
const globals = globalThis as Record<string, unknown>
const autoImports = { registerSettings, registerContextMenu, registerDeepLink: () => noop }

beforeAll(() => {
  Object.assign(globals, autoImports)
  registerModule(
    defineModule({
      id: 'notes',
      title: 'Notes',
      requiresPermissions: ['write'],
      contributes: {
        nav: [{ label: 'Notes', to: '/apps/notes' }],
        commands: [command('notes.new'), command('notes.peek', { requires: [] })],
        settings: [{ id: 'notes-settings', title: 'Notes' }],
        contextMenus: {
          note: [{ id: 'note.delete', label: 'Delete', run: noop }],
        },
      },
      // Registered from `setup`, not the manifest: stamped the same way.
      setup(ctx) {
        ctx.registerCommand(command('notes.fromSetup'))
        ctx.registerSettings({ id: 'notes-setup-settings', title: 'Notes (setup)' })
        ctx.registerContextMenu('note', [{ id: 'note.fromSetup', label: 'From setup', run: noop }])
        // Panels and extension contributions carry no `requires`: their readers
        // ask whether the contributing module is permitted.
        ctx.registerPanel({ id: 'notes.panel', title: 'Notes', location: 'bottom', component: {} })
        ctx.registerExtension('notes.point', { id: 'notes.ext', component: {} })
      },
    }),
  )
  registerModule(
    defineModule({
      id: 'open',
      title: 'Open',
      contributes: {
        nav: [{ label: 'Open', to: '/apps/open' }],
        commands: [command('open.any'), command('open.edit', { requires: ['write'] })],
        settings: [{ id: 'open-settings', title: 'Open', requires: ['write'] }],
      },
    }),
  )
})

afterEach(() => {
  resetAccess()
  resetWindowCommands()
})

afterAll(() => {
  disposeModules()
  for (const name of Object.keys(autoImports)) delete globals[name]
})

const ids = (list: { id: string }[]) => list.map((c) => c.id)

describe('registry permission gates', () => {
  test('stamps the module value onto commands, and a command keeps its own', () => {
    const byId = Object.fromEntries(useContributions().commands.map((c) => [c.id, c.requires]))
    expect(byId['notes.new']).toEqual(['write'])
    expect(byId['notes.peek']).toEqual([])
    expect(byId['notes.fromSetup']).toEqual(['write'])
    expect(byId['open.any']).toBeUndefined()
    expect(byId['open.edit']).toEqual(['write'])
  })

  test('a view-only viewer loses gated commands, sections, nav and menu entries', async () => {
    await load(VIEW_ONLY)
    expect(
      ids(resolveWindowCommands(useContributions().commands, CTX, { runtime: 'web', os: 'mac' })),
    ).toEqual(['notes.peek', 'open.any'])
    expect(useNav().value.map((n) => n.label)).toEqual(['Open'])
    expect(contextMenuItemsFor('note', {})).toEqual([])
  })

  test('a full viewer keeps them', async () => {
    await load(FULL)
    expect(
      ids(resolveWindowCommands(useContributions().commands, CTX, { runtime: 'web', os: 'mac' })),
    ).toEqual(['notes.new', 'notes.peek', 'notes.fromSetup', 'open.any', 'open.edit'])
    expect(useNav().value.map((n) => n.label)).toEqual(['Notes', 'Open'])
    expect(ids(contextMenuItemsFor('note', {}))).toEqual(['note.delete', 'note.fromSetup'])
  })

  test('window-scoped commands are gated too', async () => {
    registerWindowCommand(CTX.id, command('win.edit', { requires: ['write'] }))
    registerWindowCommand(CTX.id, command('win.look'))

    await load(VIEW_ONLY)
    expect(ids(resolveWindowCommands([], CTX, { runtime: 'web', os: 'mac' }))).toEqual(['win.look'])

    await load(FULL)
    expect(ids(resolveWindowCommands([], CTX, { runtime: 'web', os: 'mac' }))).toEqual([
      'win.edit',
      'win.look',
    ])
  })

  test("a module's panels and extension contributions follow its permissions", async () => {
    const panels = usePanels('bottom')
    const extensions = useExtensionPoint('notes.point')

    await load(VIEW_ONLY)
    expect(ids(panels.value)).toEqual([])
    expect(ids(extensions.value)).toEqual([])

    await load(FULL)
    expect(ids(panels.value)).toEqual(['notes.panel'])
    expect(ids(extensions.value)).toEqual(['notes.ext'])
  })

  test('settings sections and menu groups follow the same rule', async () => {
    registerContextMenuGroup('note', [
      { id: 'open-in', requires: ['write'], list: async () => [], run: noop },
      { id: 'info', list: async () => [], run: noop },
    ])
    const sections = useSettingsSections()

    await load(VIEW_ONLY)
    expect(ids(sections.value)).toEqual([])
    expect(ids(contextMenuGroupsFor('note', {}))).toEqual(['info'])

    await load(FULL)
    expect(ids(sections.value).sort()).toEqual([
      'notes-settings',
      'notes-setup-settings',
      'open-settings',
    ])
    expect(ids(contextMenuGroupsFor('note', {}))).toEqual(['open-in', 'info'])
  })
})
