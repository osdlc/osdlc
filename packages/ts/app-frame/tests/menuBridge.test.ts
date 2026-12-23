/**
 * The native-menu bridge runs a menu click in the FOCUSED window only.
 *
 * Rust sends the click with `emit_to(<focused label>, "menu", id)`. Tauri
 * delivers an `emit_to` to every JS handler whose target is `Any`, whatever the
 * filter says (`match_any_or_filter` in tauri's `event/listener.rs`), and the
 * global `listen` from `@tauri-apps/api/event` registers exactly that target.
 * Only a listener scoped to this webview window is skipped by an `emit_to`
 * aimed at another window. The fake bus below models that routing.
 *
 * The plugin reaches its collaborators as Nuxt auto-imports, installed on
 * `globalThis`.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest'

type Handler = (event: { payload: string }) => void

/** Handlers registered with the global `listen`: target `Any`. */
let anyTarget: Handler[]
/** Handlers registered on a webview window, by its label. */
let windowTarget: Map<string, Handler[]>

/** Tauri's `emit_to(label, event, payload)`, as the menu event is sent. */
function emitTo(label: string, payload: string): void {
  for (const handler of anyTarget) handler({ payload })
  for (const handler of windowTarget.get(label) ?? []) handler({ payload })
}

const THIS_WINDOW = 'focus-V'

vi.mock('../app/utils/runtime', () => ({ isDesktopRuntime: () => true }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (_event: string, handler: Handler) => {
    anyTarget.push(handler)
    return () => {}
  },
}))
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({
    label: THIS_WINDOW,
    listen: async (_event: string, handler: Handler) => {
      windowTarget.set(THIS_WINDOW, [...(windowTarget.get(THIS_WINDOW) ?? []), handler])
      return () => {}
    },
  }),
}))

const globals = globalThis as Record<string, unknown>
globals.defineNuxtPlugin = (fn: () => void) => fn

let runs: number
let gatedRuns: number
let keys: Record<string, boolean>
let editable: boolean

beforeEach(() => {
  anyTarget = []
  windowTarget = new Map()
  runs = 0
  gatedRuns = 0
  keys = {}
  editable = false
  globals.useWindowCommands = () => ({
    value: [
      { id: 'shell.commandPalette', run: () => (runs += 1) },
      {
        id: 'notes.new',
        when: "activeModule == 'notes' && !inputFocus",
        run: () => (gatedRuns += 1),
      },
    ],
  })
  globals.isEditableTarget = () => editable
})

vi.mock('../app/composables/useContextKeys', () => ({
  useContextKeys: () => ({
    get: (key: string) => (key === 'activeModule' ? (keys.notes ? 'notes' : 'fitness') : undefined),
  }),
}))

async function installPlugin(): Promise<void> {
  const plugin = (await import('../app/plugins/menu-bridge.client'))
    .default as unknown as () => void
  plugin()
  await vi.waitFor(() => {
    if (anyTarget.length + (windowTarget.get(THIS_WINDOW)?.length ?? 0) === 0) {
      throw new Error('the menu bridge never registered a listener')
    }
  })
}

describe('menu bridge', () => {
  test('a menu click sent to this window runs the command', async () => {
    await installPlugin()
    emitTo(THIS_WINDOW, 'shell.commandPalette')
    expect(runs).toBe(1)
  })

  test('a menu click sent to another window does not run the command here', async () => {
    await installPlugin()
    emitTo('main', 'shell.commandPalette')
    expect(runs).toBe(0)
  })

  test('a command whose `when` fails does not run', async () => {
    await installPlugin()
    emitTo(THIS_WINDOW, 'notes.new')
    expect(gatedRuns).toBe(0)
  })

  test('a command whose `when` holds runs', async () => {
    keys.notes = true
    await installPlugin()
    emitTo(THIS_WINDOW, 'notes.new')
    expect(gatedRuns).toBe(1)
  })

  test('inputFocus is read from the focused element', async () => {
    keys.notes = true
    editable = true
    await installPlugin()
    emitTo(THIS_WINDOW, 'notes.new')
    expect(gatedRuns).toBe(0)
  })
})
