/**
 * The strip position is per WINDOW — which means the key has to be too.
 *
 * `useExperienceStrip` keys both its `useState` slot and its stored value by
 * window id precisely so a focused window's "put it on the rail" cannot follow
 * the workbench home. The identity is already available (`useShellWindow`), so
 * a caller should not have to know to pass it, and the in-repo call sites call
 * it bare.
 *
 * Each test below boots at a DIFFERENT window id on purpose: the composable's
 * `wired` set (one persistence watcher per key, ever) is module-scope and has no
 * reset hook, so two tests sharing a key would leave the second one unwatched.
 *
 * `useState` and `watch` reach the composable as Nuxt auto-imports — free
 * identifiers resolved off `globalThis` at call time — so they are installed
 * here and the composable runs unmodified.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { nextTick, ref, watch, type Ref } from 'vue'
import {
  experienceStripKey,
  setExperienceStripStore,
  useExperienceStrip,
  type ExperienceStripStore,
} from '../app/composables/useExperienceStrip'

const globals = globalThis as Record<string, unknown>
let stored: Map<string, string>

function fakeStore(): ExperienceStripStore {
  return {
    get: (key) => stored.get(key) ?? null,
    set: (key, value) => void stored.set(key, value),
  }
}

/** Boot this "window" at a URL, the one place window identity comes from. */
function atSearch(search: string): void {
  globals.window = { location: { search } }
}

beforeEach(() => {
  stored = new Map()
  const slots = new Map<string, Ref<unknown>>()
  globals.useState = (key: string, init: () => unknown) => {
    let slot = slots.get(key)
    if (!slot) {
      slot = ref(init())
      slots.set(key, slot)
    }
    return slot
  }
  globals.watch = watch
  setExperienceStripStore(fakeStore())
})

afterEach(() => {
  setExperienceStripStore(null)
  delete globals.useState
  delete globals.watch
  delete globals.window
})

describe('useExperienceStrip keys by the window it is running in', () => {
  test('a focused window reads its OWN stored placement, not the workbench one', () => {
    stored.set(experienceStripKey('main'), 'top')
    stored.set(experienceStripKey('focus-item-42'), 'rail')
    atSearch('?win=focused&item=item-42')

    expect(useExperienceStrip().value).toBe('rail')
  })

  test('a focused window writes its placement under its own key, leaving the workbench alone', async () => {
    stored.set(experienceStripKey('main'), 'top')
    atSearch('?win=focused&item=item-99')

    const position = useExperienceStrip()
    position.value = 'rail'
    await nextTick()

    expect(stored.get(experienceStripKey('focus-item-99'))).toBe('rail')
    expect(stored.get(experienceStripKey('main'))).toBe('top')
  })

  test('a surface window is its own window here too', async () => {
    atSearch('?win=surface&item=shell.settings')

    const position = useExperienceStrip()
    position.value = 'rail'
    await nextTick()

    expect(stored.get(experienceStripKey('surface-shell_settings'))).toBe('rail')
    expect(stored.has(experienceStripKey('main'))).toBe(false)
  })

  test('the workbench still keys as `main`', async () => {
    atSearch('')

    const position = useExperienceStrip()
    position.value = 'rail'
    await nextTick()

    expect(stored.get(experienceStripKey('main'))).toBe('rail')
  })

  // The in-memory slot and the stored value must name the same window, or a
  // read and a write disagree about whose position this is.
  test('the ambient id and the same id spelled out share one state slot', () => {
    atSearch('?win=focused&item=item-5')

    const ambient = useExperienceStrip()
    const explicit = useExperienceStrip('focus-item-5')
    ambient.value = 'rail'

    expect(explicit.value).toBe('rail')
  })

  test('an explicit window id still wins over the ambient one', async () => {
    atSearch('?win=focused&item=item-7')

    const position = useExperienceStrip('other-window')
    position.value = 'rail'
    await nextTick()

    expect(stored.get(experienceStripKey('other-window'))).toBe('rail')
    expect(stored.has(experienceStripKey('focus-item-7'))).toBe(false)
  })
})
