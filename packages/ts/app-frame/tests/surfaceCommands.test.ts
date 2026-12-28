/**
 * The frame's surface verbs (`shell.openSettings`, `shell.openHelp`) exist in
 * every window except the surface's own.
 *
 * The native menu is app-global, so the Help > Manual row and App > Settings
 * are on screen whichever window is in front, and the menu bridge runs the
 * command only if `useWindowCommands()` resolves it there. A settings window
 * must still open the manual, and a help or detached-view window must still
 * open Settings. Only "open Settings" inside Settings, and "open Help" inside
 * Help, are absent. So are both in a BROWSER surface window (a web detached-view
 * popup): it has no other window to hand a surface to, so the presentation
 * middleware bounces the push back and the chord would do nothing.
 *
 * The plugin reaches its collaborators as Nuxt auto-imports, installed on
 * `globalThis`.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { CommandContribution } from '../app/composables/useContributions'
import {
  followSurfaceQuery,
  ownSurface,
  registerSurface,
  resetSurfaces,
} from '../app/composables/useSurfaces'
import {
  resolveWindowCommands,
  shellWindowId,
  type ShellWindowContext,
} from '../app/composables/useShellWindow'
import { viewItem } from '../app/utils/detachedView'

let desktop: boolean
vi.mock('../app/utils/runtime', () => ({ isDesktopRuntime: () => desktop }))
vi.mock('../app/components/SettingsSurface.vue', () => ({ default: {} }))
vi.mock('../app/components/HelpSurface.vue', () => ({ default: {} }))

const globals = globalThis as Record<string, unknown>
globals.defineNuxtPlugin = (fn: () => void) => fn
const plugin = (await import('../app/plugins/surfaces.client')).default as unknown as () => void

let pushed: string[]
let commands: CommandContribution[]
let windowContext: ShellWindowContext
let hidden: string[]

const surfaceWindow = (item: string): ShellWindowContext => ({
  id: shellWindowId('surface', item),
  mode: 'surface',
  item,
})

beforeEach(() => {
  desktop = true
  resetSurfaces()
  pushed = []
  commands = []
  hidden = []
  globals.useHiddenSettings = () => ({ value: hidden })
  globals.useRouter = () => ({ push: async (to: string) => pushed.push(to) })
  globals.usePlatform = () => ({ commands })
  globals.registerSurface = registerSurface
  globals.ownSurface = ownSurface
  globals.followSurfaceQuery = followSurfaceQuery
  globals.useShellWindow = () => ({ value: windowContext })
})

/** Install the plugin in a window, and run the command by id as the menu bridge would. */
async function runIn(context: ShellWindowContext, id: string): Promise<boolean> {
  windowContext = context
  plugin()
  const command = resolveWindowCommands(commands, context, { runtime: 'web', os: 'mac' }).find(
    (c) => c.id === id,
  )
  if (!command) return false
  void command.run()
  return true
}

describe('surface verbs', () => {
  test('the settings window opens the manual', async () => {
    expect(await runIn(surfaceWindow('shell.settings'), 'shell.openHelp')).toBe(true)
    expect(pushed).toEqual(['/help'])
  })

  test('the help window opens Settings', async () => {
    expect(await runIn(surfaceWindow('shell.help'), 'shell.openSettings')).toBe(true)
    expect(pushed).toEqual(['/settings'])
  })

  test('the shortcuts verb opens its section, and is absent where a product hides it', async () => {
    const main: ShellWindowContext = { id: 'main', mode: 'workbench' }
    expect(await runIn(main, 'shell.openKeyboardShortcuts')).toBe(true)
    expect(pushed).toEqual(['/settings?section=shell.keybindings'])
    resetSurfaces()
    commands = []
    hidden = ['shell.keybindings']
    expect(await runIn(main, 'shell.openKeyboardShortcuts')).toBe(false)
  })

  test('a detached-view window opens both', async () => {
    const view = surfaceWindow(viewItem('notes.outline'))
    await runIn(view, 'shell.openSettings')
    resetSurfaces()
    commands = []
    await runIn(view, 'shell.openHelp')
    expect(pushed).toEqual(['/settings', '/help'])
  })

  test('a surface window does not offer to reopen itself', async () => {
    // Absent, not a no-op: a palette row or chord that resolves and then does
    // nothing is worse than no row.
    expect(await runIn(surfaceWindow('shell.settings'), 'shell.openSettings')).toBe(false)
    resetSurfaces()
    commands = []
    expect(await runIn(surfaceWindow('shell.help'), 'shell.openHelp')).toBe(false)
    expect(pushed).toEqual([])
  })

  test('a browser surface window offers neither', async () => {
    desktop = false
    const view = surfaceWindow(viewItem('notes.outline'))
    expect(await runIn(view, 'shell.openSettings')).toBe(false)
    resetSurfaces()
    commands = []
    expect(await runIn(view, 'shell.openHelp')).toBe(false)
  })

  test('the browser workbench opens both', async () => {
    desktop = false
    const main: ShellWindowContext = { id: 'main', mode: 'workbench' }
    expect(await runIn(main, 'shell.openSettings')).toBe(true)
    resetSurfaces()
    commands = []
    expect(await runIn(main, 'shell.openHelp')).toBe(true)
  })

  test('the workbench opens both', async () => {
    const main: ShellWindowContext = { id: 'main', mode: 'workbench' }
    await runIn(main, 'shell.openSettings')
    resetSurfaces()
    commands = []
    await runIn(main, 'shell.openHelp')
    expect(pushed).toEqual(['/settings', '/help'])
  })
})
