import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { can, provideAccess, resetAccess } from '../app/composables/useAccess'
import { dirname as pathDirname } from 'node:path'
import { fileURLToPath as urlToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  canOpenIn,
  listOpenIn,
  openIn,
  openInContextMenuGroup,
  registerOpenIn,
  useOpenInAvailable,
  useOpenInMenu,
  type OpenInApp,
} from '../app/composables/useOpenIn'

const HERE = pathDirname(urlToPath(import.meta.url))
/**
 * "Open in…" as a host capability: absence is the default and it is safe, a
 * registered provider is passed through verbatim, and a provider that throws
 * is not allowed to reach the chrome as an exception.
 *
 * The last block pins the TAB surface's end of it at the source level, the
 * same way `componentSetupBindings.test.ts` pins its `<script setup>`
 * facts. The behaviour it calls INTO is asserted for real above; the tab's own
 * menu state is mounted for real in `shellDocumentTabs.test.ts`.
 */

/** A provider that records what it was asked and answers a fixed list. */
function fake(apps: OpenInApp[] = [{ id: 'vscode', name: 'VS Code', isDefault: true }]) {
  const asked: Array<[string, string]> = []
  const opened: Array<[string, string, string | undefined]> = []
  const provider = {
    list: async (scopeItem: string, path: string) => {
      asked.push([scopeItem, path])
      return apps
    },
    open: async (scopeItem: string, path: string, appId?: string) => {
      opened.push([scopeItem, path, appId])
      return null
    },
  }
  return { provider, asked, opened }
}

// The desktop holds every permission; the web cases below say otherwise.
const win = window as unknown as Record<string, unknown>
beforeEach(() => {
  win.__TAURI_INTERNALS__ = {}
})
afterEach(() => {
  registerOpenIn(null)
  delete win.__TAURI_INTERNALS__
  resetAccess()
})

describe('with no host provider', () => {
  test('the capability reports absent, so chrome can gate on it', () => {
    expect(canOpenIn()).toBe(false)
    expect(useOpenInAvailable().value).toBe(false)
  })

  test('listing answers empty and opening answers a message, never a throw', async () => {
    expect(await listOpenIn('v1', 'Notes/a.md')).toEqual([])
    expect(await openIn('v1', 'Notes/a.md')).toBe('This app cannot open files in another app.')
  })
})

describe('for a web viewer', () => {
  beforeEach(() => {
    delete win.__TAURI_INTERNALS__
  })

  test('the capability needs launchApps, not just a provider', async () => {
    registerOpenIn(fake().provider)
    provideAccess({
      load: async () => ({ context: 'webRemote', grant: 'full', permissions: ['write'] }),
    })
    const available = useOpenInAvailable()
    await vi.waitFor(() => expect(can('write')).toBe(true))
    expect(canOpenIn()).toBe(false)

    provideAccess({
      load: async () => ({ context: 'webLocal', grant: 'full', permissions: ['launchApps'] }),
    })
    await vi.waitFor(() => expect(available.value).toBe(true))
    expect(canOpenIn()).toBe(true)
  })
})

describe('with a host provider', () => {
  test('registering makes the capability present, and the disposer removes it', () => {
    const dispose = registerOpenIn(fake().provider)
    expect(canOpenIn()).toBe(true)
    expect(useOpenInAvailable().value).toBe(true)
    dispose()
    expect(canOpenIn()).toBe(false)
  })

  test('the scope item and path travel through untouched, and the list is not reshaped', async () => {
    const { provider, asked } = fake([
      { id: 'obsidian', name: 'Obsidian' },
      { id: 'finder', name: 'Finder', isDefault: true },
    ])
    registerOpenIn(provider)
    const apps = await listOpenIn('v1', 'skills/review/check.py')
    expect(asked).toEqual([['v1', 'skills/review/check.py']])
    // Server order, default flag intact — the frame never sorts or filters.
    expect(apps.map((a) => a.id)).toEqual(['obsidian', 'finder'])
    expect(apps[1]?.isDefault).toBe(true)
  })

  test('an explicit app is passed on; absent means the host resolves the default', async () => {
    const { provider, opened } = fake()
    registerOpenIn(provider)
    expect(await openIn('v1', 'a.md', 'vscode')).toBeNull()
    expect(await openIn('v1', 'a.md')).toBeNull()
    expect(opened).toEqual([
      ['v1', 'a.md', 'vscode'],
      ['v1', 'a.md', undefined],
    ])
  })

  test("a provider's own failure is a message, not an exception the chrome must catch", async () => {
    registerOpenIn({
      list: () => Promise.reject(new Error('probe failed')),
      open: () => Promise.reject(new Error('no such app')),
    })
    // listOpenIn's own doc (useOpenIn.ts): failure and absence both render as the empty list.
    expect(await listOpenIn('v1', 'a.md')).toEqual([])
    expect(await openIn('v1', 'a.md')).toBe('no such app')
  })

  test('a refusal the host reports is returned for the caller to render', async () => {
    registerOpenIn({
      list: async () => [],
      open: async () => 'path leaves the vault: ../secret.md',
    })
    expect(await openIn('v1', '../secret.md')).toBe('path leaves the vault: ../secret.md')
  })
})

describe('the context-menu group', () => {
  const subject = { scopeItem: 'v1', path: 'a.md' }

  test('is withheld when the host has no provider', () => {
    const group = openInContextMenuGroup('x.openIn', () => {})
    expect(group.when?.(subject)).toBe(false)
    registerOpenIn(fake().provider)
    expect(group.when?.(subject)).toBe(true)
  })

  test('lists the apps with the default labelled, and opens the picked one', async () => {
    const { provider, opened } = fake([
      { id: 'obsidian', name: 'Obsidian', isDefault: true },
      { id: 'vscode', name: 'VS Code' },
    ])
    registerOpenIn(provider)
    const group = openInContextMenuGroup('x.openIn', () => {})
    expect(await group.list(subject)).toEqual([
      { id: 'obsidian', label: 'Obsidian (default)' },
      { id: 'vscode', label: 'VS Code' },
    ])
    await group.run(subject, 'vscode')
    expect(opened).toEqual([['v1', 'a.md', 'vscode']])
  })

  test("hands the host's refusal to onFailure", async () => {
    registerOpenIn({ list: async () => [], open: async () => 'refused' })
    const failures: string[] = []
    await openInContextMenuGroup('x.openIn', (m) => failures.push(m)).run(subject, 'vscode')
    expect(failures).toEqual(['refused'])
  })
})

describe('the popover menu', () => {
  test('opens the target captured when the menu opened, not a later one', async () => {
    const { provider, opened } = fake()
    registerOpenIn(provider)
    const menu = useOpenInMenu()
    await menu.toggle(true, { scopeItem: 'v1', path: 'first.md' })
    expect(menu.apps.value.map((a) => a.id)).toEqual(['vscode'])
    expect(menu.loading.value).toBe(false)
    expect(await menu.choose('vscode')).toBeNull()
    expect(menu.isOpen.value).toBe(false)
    expect(opened).toEqual([['v1', 'first.md', 'vscode']])
  })

  test('drops a list that settles after the menu closed', async () => {
    let release: (apps: OpenInApp[]) => void = () => {}
    registerOpenIn({
      list: () => new Promise((resolve) => (release = resolve)),
      open: async () => null,
    })
    const menu = useOpenInMenu()
    const pending = menu.toggle(true, { scopeItem: 'v1', path: 'a.md' })
    expect(menu.loading.value).toBe(true)
    await menu.toggle(false, null)
    release([{ id: 'late', name: 'Late' }])
    await pending
    expect(menu.apps.value).toEqual([])
    expect(menu.loading.value).toBe(false)
  })

  test('with no target, choosing opens nothing', async () => {
    const { provider, opened } = fake()
    registerOpenIn(provider)
    const menu = useOpenInMenu()
    await menu.toggle(true, null)
    expect(await menu.choose('vscode')).toBeNull()
    expect(opened).toEqual([])
  })
})

describe('the tab surface', () => {
  /** `ShellDocumentTabs.vue`'s `<script setup>` body, comments stripped. */
  const setup = (() => {
    const source = readFileSync(join(HERE, '../app/components/ShellDocumentTabs.vue'), 'utf8')
    const block = /<script setup[^>]*>([\s\S]*?)<\/script>/.exec(source)
    if (!block) throw new Error('ShellDocumentTabs.vue has no <script setup> block')
    return block[1]!.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ')
  })()

  test('a tab lists and opens through the capability, with its own scope item and path', () => {
    expect(setup).toContain('listOpenIn(tab.scopeItem, tab.path)')
    expect(setup).toContain('openIn(tab.scopeItem, tab.path, appId)')
  })

  test('the trigger is gated on the capability rather than always drawn', () => {
    expect(setup).toContain('useOpenInAvailable()')
  })
})
