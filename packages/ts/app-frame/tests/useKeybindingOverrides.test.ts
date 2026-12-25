import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { isValidChord, parseChord } from '@osdlc/ui/app/utils/chords'
import {
  KEYBINDINGS_NAMESPACE,
  loadKeybindingOverrides,
  parseKeybindingOverrides,
  resetKeybindingOverrides,
  useKeybindingOverrides,
} from '../app/composables/useKeybindingOverrides'
import { SETTINGS_SAVED_TOPIC } from '../app/composables/useSettingsSection'
import {
  createMemoryBackend,
  resetShellChannel,
  setShellChannelBackend,
} from '../app/composables/useShellChannel'
import { provideTransport } from '../app/composables/useTransport'

beforeAll(() => {
  Object.assign(globalThis, { isValidChord, parseChord })
})

/** What the host holds, by namespace. */
let saved: Record<string, string>
let failing: boolean
beforeEach(() => {
  saved = {}
  failing = false
  const transport = {
    settingGetNamespace: async (namespace: string) => ({ values_json: saved[namespace] }),
    settingSetNamespace: async (input: { namespace: string; values_json: string }) => {
      if (failing) throw new Error('disk full')
      saved[input.namespace] = input.values_json
      return { ok: true }
    },
  }
  provideTransport({ createIpcTransport: () => transport, createHttpTransport: () => transport })
})
afterEach(() => {
  resetKeybindingOverrides()
  resetShellChannel()
})

const store = () => JSON.parse(saved[KEYBINDINGS_NAMESPACE]!) as unknown

describe('useKeybindingOverrides', () => {
  test('set saves and applies, and a reload reads it back', async () => {
    const { overrides, set } = useKeybindingOverrides()
    expect(await set('notes.new', ['mod+u'])).toBe(true)
    expect(overrides.value).toEqual({ 'notes.new': ['mod+u'] })
    expect(store()).toEqual({ overrides: { 'notes.new': ['mod+u'] } })

    resetKeybindingOverrides()
    expect(overrides.value).toEqual({})
    await loadKeybindingOverrides()
    expect(overrides.value).toEqual({ 'notes.new': ['mod+u'] })
  })

  test('an empty list is kept, and reset drops the entry', async () => {
    const { overrides, set, reset } = useKeybindingOverrides()
    await set('a', [])
    expect(overrides.value).toEqual({ a: [] })
    await reset('a')
    expect(overrides.value).toEqual({})
    expect(store()).toEqual({ overrides: {} })
  })

  test('two changes at once both stay, and another window’s change is kept', async () => {
    const { overrides, set } = useKeybindingOverrides()
    saved[KEYBINDINGS_NAMESPACE] = JSON.stringify({ overrides: { other: ['mod+o'] } })
    await Promise.all([set('a', ['mod+u']), set('b', ['mod+i'])])
    expect(overrides.value).toEqual({ other: ['mod+o'], a: ['mod+u'], b: ['mod+i'] })
  })

  test('a save tells the other windows which namespace to read again', async () => {
    const backend = createMemoryBackend()
    setShellChannelBackend(backend)
    const seen: unknown[] = []
    backend.subscribe((message) => void seen.push([message.topic, message.value]))
    await useKeybindingOverrides().set('a', ['mod+u'])
    expect(seen).toEqual([[SETTINGS_SAVED_TOPIC, KEYBINDINGS_NAMESPACE]])
  })

  test('a failed save changes nothing and says why; the next one clears it', async () => {
    const { overrides, error, set } = useKeybindingOverrides()
    failing = true
    expect(await set('a', ['mod+u'])).toBe(false)
    expect(overrides.value).toEqual({})
    expect(error.value).toBeInstanceOf(Error)
    failing = false
    expect(await set('a', ['mod+u'])).toBe(true)
    expect(error.value).toBeNull()
  })

  test('a chord that names no key is refused before anything is saved', () => {
    expect(() => useKeybindingOverrides().set('a', ['mod+'])).toThrow('not a keyboard shortcut')
    expect(saved).toEqual({})
  })

  test('an unreadable store is reported, and does not lose what this window has', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { overrides, set } = useKeybindingOverrides()
    await set('a', ['mod+u'])
    saved[KEYBINDINGS_NAMESPACE] = '{'
    expect(await loadKeybindingOverrides()).toBe(false)
    expect(overrides.value).toEqual({ a: ['mod+u'] })
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

test('parseKeybindingOverrides keeps only lists of chords', () => {
  expect(
    parseKeybindingOverrides({
      overrides: { a: ['mod+u'], b: 'mod+u', c: ['mod+'], d: [1], e: [] },
    }),
  ).toEqual({ a: ['mod+u'], e: [] })
  for (const value of [undefined, null, {}, { overrides: [] }, { overrides: 'x' }]) {
    expect(parseKeybindingOverrides(value)).toEqual({})
  }
})
