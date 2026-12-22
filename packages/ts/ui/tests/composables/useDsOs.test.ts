/**
 * `useDsOs()` is documented as a plain accessor and is called as one — including
 * from app-frame's global keydown handler, once per keystroke. So the OS
 * stamping it installs has to be a property of the app: one watcher per app, no
 * matter how many calls, and a fresh one for a second app in the same realm.
 */
import { afterAll, describe, expect, test, vi } from 'vitest'
import { h, nextTick, ref } from 'vue'

import { mountComponent } from '../setup/mountComponent'

// Nuxt auto-imports `useState`; standing in for it here keeps this suite to the
// composable under test. One map = one app's shared state, so replacing the map
// is what "a second app instance in this realm" looks like from the composable.
//
// A plain `ref(init())`, deliberately: `ref` deep-reactivizes an object value,
// which is the shape Nuxt's own `useState` hands back — including after
// hydration, where a payload-serialized object arrives with no opt-out flag
// left on it. So the guard is exercised at its most reactive.
let states = new Map<string, unknown>()
const globals = globalThis as Record<string, unknown>
const priorUseState = globals.useState
globals.useState = <T>(key: string, init: () => T) => {
  if (!states.has(key)) states.set(key, ref(init()))
  return states.get(key)
}

// The stand-in is removed again rather than left on `globalThis`, so it cannot
// leak into an unrelated suite should the runner ever share globals across files.
afterAll(() => {
  if (priorUseState === undefined) delete globals.useState
  else globals.useState = priorUseState
})

/** Simulate a second Nuxt app in the same JS realm: new state, same module. */
function newApp() {
  states = new Map<string, unknown>()
}

// Dynamic: the stand-in above has to be in place before the module's first call.
const { useDsOs } = await import('../../app/composables/useDsOs')
const { chordHint, matchChord } = await import('../../app/utils/chords')

/** Run `read` with `navigator` reporting `userAgent` and `platform`. */
function asPlatform<T>(userAgent: string, platform: string, read: () => T): T {
  const ua = Object.getOwnPropertyDescriptor(navigator, 'userAgent')
  const pf = Object.getOwnPropertyDescriptor(navigator, 'platform')
  Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true })
  Object.defineProperty(navigator, 'platform', { value: platform, configurable: true })
  try {
    return read()
  } finally {
    if (ua) Object.defineProperty(navigator, 'userAgent', ua)
    else delete (navigator as unknown as Record<string, unknown>).userAgent
    if (pf) Object.defineProperty(navigator, 'platform', pf)
    else delete (navigator as unknown as Record<string, unknown>).platform
  }
}

/** Count `data-os` writes to `<html>` while `run` executes. */
async function countStamps(run: () => void): Promise<number> {
  const html = document.documentElement
  const original = html.setAttribute.bind(html)
  let stamps = 0
  html.setAttribute = (name: string, value: string) => {
    if (name === 'data-os') stamps += 1
    original(name, value)
  }
  try {
    run()
    await nextTick()
  } finally {
    html.setAttribute = original
  }
  return stamps
}

describe('useDsOs', () => {
  test('stamps data-os on the first call', () => {
    const { os } = useDsOs()
    // happy-dom reports an X11 Linux user agent, so this is `linux`, not `mac`.
    expect(os.value).toBe('linux')
    expect(document.documentElement.getAttribute('data-os')).toBe('linux')
  })

  test('extra calls add no extra watchers', async () => {
    const { setOs } = useDsOs()
    // What a per-keystroke caller does: five reads, five would-be watchers.
    for (let i = 0; i < 5; i += 1) useDsOs()

    const stamps = await countStamps(() => setOs('windows'))

    expect(stamps).toBe(1)
    expect(document.documentElement.getAttribute('data-os')).toBe('windows')
  })

  test('the once-per-app guard invalidates nothing that reads it', async () => {
    newApp()
    let renders = 0

    // A render function is the tracking scope the FIRST `useDsOs()` of an app
    // can land in — every host without an os.client plugin to make that call
    // earlier. Vue lets a render effect recurse, so a guard the composable
    // reads reactively and then writes THROUGH THE PROXY here invalidates the
    // dependency the read just registered, costing the host an extra render
    // pass.
    const Probe = {
      setup() {
        return () => {
          renders += 1
          useDsOs()
          return h('i')
        }
      },
    }
    const mounted = mountComponent(Probe)
    await nextTick()
    mounted.unmount()

    expect(renders).toBe(1)
  })

  test('a second app in the same realm gets its own stamping', async () => {
    newApp()
    const { setOs } = useDsOs()

    const stamps = await countStamps(() => setOs('windows'))

    expect(stamps).toBe(1)
    expect(document.documentElement.getAttribute('data-os')).toBe('windows')
  })

  test("a server render's sniff in the payload does not decide the browser's OS", () => {
    newApp()
    // What hydration hands the client after a server pass: the server's
    // detection under the key, and the stamping not yet installed (no document
    // on the server).
    states.set('ds-os-detected', ref('mac'))
    states.set('ds-os-stamped', ref({ installed: false }))
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    )
    try {
      const { os, detected } = useDsOs()

      expect(detected.value).toBe('windows')
      expect(os.value).toBe('windows')
      expect(document.documentElement.getAttribute('data-os')).toBe('windows')
    } finally {
      vi.restoreAllMocks()
    }
  })

  test('Linux is not detected as mac, so a mod chord is Control there', () => {
    newApp()
    const os = asPlatform(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36',
      'Linux x86_64',
      () => useDsOs().os.value,
    )

    expect(os).not.toBe('mac')
    const ctrlK = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true })
    expect(matchChord(ctrlK, 'mod+k', os)).toBe(true)
    expect(chordHint('mod+shift+p', os)).toBe('Ctrl+Shift+P')
  })

  test('a host that names no desktop platform keeps the mac default', () => {
    // Node 21+ and Bun define `navigator` with a runtime name for a user agent
    // and no platform; an SSR pass sees the same.
    for (const userAgent of ['Node.js/22', 'Bun/1.2.0']) {
      newApp()
      expect(asPlatform(userAgent, '', () => useDsOs().os.value)).toBe('mac')
    }
  })

  test('ChromeOS and Android are Control platforms too', () => {
    for (const userAgent of [
      'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/130.0',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0',
    ]) {
      newApp()
      expect(asPlatform(userAgent, '', () => useDsOs().os.value)).toBe('linux')
    }
  })

  test('a Mac is still detected as mac', () => {
    newApp()
    const os = asPlatform(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      'MacIntel',
      () => useDsOs().os.value,
    )

    expect(os).toBe('mac')
  })
})
