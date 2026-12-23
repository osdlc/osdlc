/** What `createTerminalModule` registers with its host frame. */
import { expect, test } from 'vitest'
import {
  createTerminalModule,
  type TerminalFrameHost,
  type TerminalModuleContext,
} from '../src/module/index.ts'
import type { TerminalTransport } from '../src/core/transport.ts'

type MenuItems = Parameters<TerminalModuleContext['registerContextMenu']>[1]

test('"Open in Terminal" is hidden for a subject with no directory', () => {
  const menus = new Map<string, MenuItems>()
  const transport = {} as TerminalTransport
  const host: TerminalFrameHost = {
    panelRegion: () => null,
    commands: () => [],
    holds: () => true,
    mac: () => false,
    matches: () => false,
    windowKey: () => 'w',
  }
  const context = {
    effect: () => () => {},
    registerCommand: () => () => {},
    registerContextKey: () => ({ set() {} }),
    registerPanel: () => () => {},
    registerSettings: () => () => {},
    registerContextMenu(targetType: string, items: MenuItems) {
      menus.set(targetType, items)
      return () => {}
    },
    provide: () => () => {},
    use: () => transport,
  } as unknown as TerminalModuleContext
  createTerminalModule({
    keys: { service: { name: 'service' }, transport: { name: 'transport' } },
    host,
    panel: {},
    openIn: [{ targetType: 'folder', cwd: (s) => (s as { path?: string }).path }],
  }).setup(context)

  const [item] = menus.get('folder')!
  expect(item!.when?.({ path: '/work' })).toBe(true)
  expect(item!.when?.({})).toBe(false)
})
