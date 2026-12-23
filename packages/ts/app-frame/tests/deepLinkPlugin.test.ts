/**
 * The deep-link boot plugin resolves each OS link once, in the workbench only.
 * Why each guard exists is in the header of `app/plugins/deep-link.client.ts`.
 *
 * The plugin reaches its collaborators as Nuxt auto-imports, installed on
 * `globalThis`.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { parseShellWindowContext, type ShellWindowContext } from '../app/composables/useShellWindow'

let current: string[] | null
let openUrlHandlers: ((urls: string[]) => void)[]
let getCurrentCalls: number
let failing: boolean

vi.mock('../app/utils/runtime', () => ({ isDesktopRuntime: () => true }))
vi.mock('@tauri-apps/plugin-deep-link', () => ({
  getCurrent: async () => {
    getCurrentCalls += 1
    if (failing) throw new Error('deep-link IPC refused')
    return current
  },
  onOpenUrl: async (handler: (urls: string[]) => void) => {
    openUrlHandlers.push(handler)
    return () => {}
  },
}))

const globals = globalThis as Record<string, unknown>
globals.defineNuxtPlugin = (fn: () => void) => fn

let resolved: string[]
let windowContext: ShellWindowContext

beforeEach(() => {
  current = null
  openUrlHandlers = []
  getCurrentCalls = 0
  failing = false
  resolved = []
  windowContext = parseShellWindowContext('')
  sessionStorage.clear()
  globals.useDeepLinks = () => ({ resolve: (url: string) => resolved.push(url) })
  globals.useShellWindow = () => ({ value: windowContext })
})

async function plugin(): Promise<() => void> {
  return (await import('../app/plugins/deep-link.client')).default as unknown as () => void
}

/** One page load of the plugin. Resolves once it has subscribed to new links. */
async function load(): Promise<void> {
  const install = await plugin()
  const before = openUrlHandlers.length
  install()
  await vi.waitFor(() => {
    if (openUrlHandlers.length === before)
      throw new Error('the plugin never subscribed to onOpenUrl')
  })
}

/** The OS opening a link while the app runs. */
function open(url: string): void {
  current = [url]
  for (const handler of openUrlHandlers) handler([url])
}

describe('deep-link plugin', () => {
  test('a cold-start link is resolved', async () => {
    current = ['myapp://vaults']
    await load()
    expect(resolved).toEqual(['myapp://vaults'])
  })

  test('a reload does not resolve the cold-start link again', async () => {
    current = ['myapp://vaults']
    await load()
    // `window.location.reload()`: same webview, same sessionStorage, and
    // `getCurrent()` still answers the same link.
    openUrlHandlers = []
    await load()
    expect(resolved).toEqual(['myapp://vaults'])
  })

  test('a reload does not resolve the last link opened while running', async () => {
    await load()
    open('myapp://notes')
    await vi.waitFor(() => {
      if (resolved.length === 0) throw new Error('the new link was never resolved')
    })
    expect(resolved).toEqual(['myapp://notes'])
    openUrlHandlers = []
    await load()
    expect(resolved).toEqual(['myapp://notes'])
  })

  test('a window that is not the workbench resolves no link', async () => {
    windowContext = parseShellWindowContext('?win=focused&item=V')
    current = ['myapp://vaults']
    ;(await plugin())()
    // Nothing should arrive; a fixed drain is the right wait for "nothing".
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(getCurrentCalls).toBe(0)
    expect(openUrlHandlers).toEqual([])
    expect(resolved).toEqual([])
  })

  test('a failed subscription is reported, not left unhandled', async () => {
    failing = true
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      ;(await plugin())()
      await vi.waitFor(() => {
        if (errors.mock.calls.length === 0) throw new Error('the failure was never reported')
      })
      expect(String(errors.mock.calls[0])).toContain('deep-link IPC refused')
    } finally {
      errors.mockRestore()
    }
  })
})
