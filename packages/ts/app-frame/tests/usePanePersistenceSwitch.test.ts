/**
 * What an experience with NO saved layout falls back to.
 *
 * The pane group is layout-hosted and never remounts, so an in-session
 * experience switch is applied to the live controller rather than rebuilt.
 * "No saved width ⇒ the declared baseline" is the documented rule, and the trap
 * is that `controller.configs` is not the declared baseline: it is the array
 * `hydrate()` produced for the experience that happened to be open at mount, so
 * a restored 500px would become every unsaved experience's default.
 */
import { describe, expect, test } from 'vitest'
import { effectScope, nextTick, reactive, ref } from 'vue'
import type { PaneConfig, PaneGroupController, PaneRuntime } from '@osdlc/panes-vue'
import {
  usePanePersistence,
  type PanePersistenceStore,
  type PaneSnapshot,
} from '../app/composables/usePanePersistence'

/** The host's declared configs — the baseline an unsaved experience resets to. */
const basePanes: PaneConfig[] = [
  { id: 'secondary', mode: 'resizable', width: 258, minWidth: 200, collapsible: true },
  { id: 'main', mode: 'flex', minWidth: 360 },
  { id: 'aux', mode: 'resizable', width: 300, minWidth: 200, collapsible: true, side: 'end' },
]

function memoryStore(seed: Record<string, PaneSnapshot> = {}): PanePersistenceStore {
  const map = new Map<string, PaneSnapshot>(Object.entries(seed))
  return {
    get: (key) => map.get(key) ?? null,
    set: (key, snapshot) => void map.set(key, snapshot),
  }
}

interface FakeController extends PaneGroupController {
  resized: { id: string; width: number }[]
  collapsed: string[]
  expanded: string[]
}

/** The subset of the controller `usePanePersistence` actually touches. */
function controllerFrom(configs: PaneConfig[]): FakeController {
  const byId: Record<string, PaneConfig> = {}
  const state = reactive<Record<string, PaneRuntime>>({})
  for (const config of configs) {
    byId[config.id] = config
    const initial = config.width ?? config.minWidth ?? 240
    state[config.id] = {
      collapsed: config.collapsed ?? false,
      width: initial,
      preferredWidth: initial,
      focused: false,
    }
  }
  const controller = {
    order: configs.map((c) => c.id),
    configs: byId,
    state,
    resized: [] as { id: string; width: number }[],
    collapsed: [] as string[],
    expanded: [] as string[],
    isResizable: (id: string) => byId[id]?.mode === 'resizable',
    resize(id: string, width: number) {
      controller.resized.push({ id, width })
      state[id]!.preferredWidth = width
      state[id]!.width = width
    },
    collapse(id: string) {
      controller.collapsed.push(id)
      state[id]!.collapsed = true
    },
    expand(id: string) {
      controller.expanded.push(id)
      state[id]!.collapsed = false
    },
  } as unknown as FakeController
  return controller
}

describe('switching to an experience with no saved layout', () => {
  test('resets to the DECLARED base config, not the mount-time restored layout', async () => {
    // `notes` was resized to 500 and had `aux` collapsed in an earlier session.
    const store = memoryStore({
      notes: { secondary: { width: 500, collapsed: false }, aux: { collapsed: true } },
    })
    const experienceId = ref('notes')
    const scope = effectScope()

    let controller: FakeController | null = null
    const persistence = scope.run(() =>
      usePanePersistence(
        () => controller,
        experienceId,
        store,
        // Long enough that no debounced write-back fires inside the test.
        { debounceMs: 10_000 },
      ),
    )!

    // The layout hydrates once, at mount, for whichever experience is current —
    // and hands the RESULT to <PaneGroup>, which is what becomes
    // `controller.configs`.
    const hydrated = persistence.hydrate(basePanes)
    expect(hydrated.find((c) => c.id === 'secondary')?.width).toBe(500)
    controller = controllerFrom(hydrated)

    // `checks` has never been laid out, so it must come up at the baseline.
    experienceId.value = 'checks'
    await nextTick()

    expect(controller.resized).toContainEqual({ id: 'secondary', width: 258 })
    expect(controller.resized).not.toContainEqual({ id: 'secondary', width: 500 })
    expect(controller.state.secondary!.preferredWidth).toBe(258)
    // `aux` is declared expanded; only `notes` had it collapsed.
    expect(controller.state.aux!.collapsed).toBe(false)

    scope.stop()
  })

  test('a saved layout still wins over the declared base', async () => {
    const store = memoryStore({
      notes: { secondary: { width: 500 } },
      checks: { secondary: { width: 320, collapsed: true } },
    })
    const experienceId = ref('notes')
    const scope = effectScope()

    let controller: FakeController | null = null
    const persistence = scope.run(() =>
      usePanePersistence(() => controller, experienceId, store, { debounceMs: 10_000 }),
    )!
    controller = controllerFrom(persistence.hydrate(basePanes))

    experienceId.value = 'checks'
    await nextTick()

    expect(controller.resized).toContainEqual({ id: 'secondary', width: 320 })
    expect(controller.state.secondary!.collapsed).toBe(true)

    scope.stop()
  })

  // `hydrate` records the declared baseline as a SIDE EFFECT, so a second call
  // has to replace what the first recorded, not add to it. Merging would make
  // a pane the host has stopped declaring a permanent baseline that no
  // declaration backs any more.
  test('a second hydrate() replaces the declared base rather than adding to it', async () => {
    // `notes` remembers a 480px `aux`, so the mount-time hydrate — and with it
    // `controller.configs` — carries 480 while the FIRST declaration says 300.
    const store = memoryStore({ notes: { aux: { width: 480 } } })
    const experienceId = ref('notes')
    const scope = effectScope()

    let controller: FakeController | null = null
    const persistence = scope.run(() =>
      usePanePersistence(() => controller, experienceId, store, { debounceMs: 10_000 }),
    )!
    controller = controllerFrom(persistence.hydrate(basePanes))

    // The host re-declares, and no longer declares `aux` at all.
    persistence.hydrate([
      { id: 'secondary', mode: 'resizable', width: 258, minWidth: 200, collapsible: true },
      { id: 'main', mode: 'flex', minWidth: 360 },
    ])

    experienceId.value = 'checks'
    await nextTick()

    // Nothing declares `aux`, so the live config is the only baseline left —
    // not the 300 the superseded declaration used to say.
    expect(controller.resized).toContainEqual({ id: 'aux', width: 480 })
    expect(controller.resized).not.toContainEqual({ id: 'aux', width: 300 })

    scope.stop()
  })

  test('with no hydrate() call there is no declared base, and the live config stands', async () => {
    // The documented order is hydrate-then-switch. A consumer that seeds
    // <PaneGroup> itself gets the controller's own configs as the fallback —
    // there is nothing else to fall back to, and it must not throw.
    const store = memoryStore()
    const experienceId = ref('notes')
    const scope = effectScope()

    const controller = controllerFrom(basePanes)
    scope.run(() =>
      usePanePersistence(() => controller, experienceId, store, { debounceMs: 10_000 }),
    )

    experienceId.value = 'checks'
    await nextTick()

    expect(controller.resized).toContainEqual({ id: 'secondary', width: 258 })
    scope.stop()
  })
})
