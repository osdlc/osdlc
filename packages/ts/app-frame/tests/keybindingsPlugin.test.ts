/**
 * The keybindings boot plugin reads the saved shortcuts once the app exists, and
 * again when another window saved them. It reaches Nuxt as globals.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ref } from 'vue'
import { chordHint, isValidChord, parseChord } from '@osdlc/ui/app/utils/chords'
import {
  resetKeybindingOverrides,
  useKeybindingOverrides,
} from '../app/composables/useKeybindingOverrides'
import { useCommandHint } from '../app/composables/useKeybindings'
import { provideTransport } from '../app/composables/useTransport'

type Hook = (namespace?: string) => void
const hooks = new Map<string, Hook>()
const read = vi.fn(async () => ({ values_json: '{"overrides":{"a":["mod+u"]}}' }))
const commands = ref([
  { id: 'a', keybinding: 'mod+k' },
  { id: 'a', keybinding: 'mod+j' },
  { id: 'b' },
])

beforeEach(async () => {
  Object.assign(globalThis, {
    defineNuxtPlugin: (plugin: unknown) => plugin,
    useWindowCommands: () => commands,
    useDsOs: () => ({ os: ref('mac') }),
    chordHint,
    isValidChord,
    parseChord,
  })
  const transport = { settingGetNamespace: read }
  provideTransport({
    createIpcTransport: () => transport,
    createHttpTransport: () => transport,
  } as never)
  const { default: plugin } = await import('../app/plugins/keybindings.client')
  ;(plugin as unknown as (app: { hook: (name: string, run: Hook) => void }) => void)({
    hook: (name, run) => void hooks.set(name, run),
  })
})
afterEach(() => {
  resetKeybindingOverrides()
  read.mockClear()
})

test('loads at app:created, not before', async () => {
  expect(read).not.toHaveBeenCalled()
  hooks.get('app:created')!()
  await vi.waitFor(() => expect(useKeybindingOverrides().overrides.value).toEqual({ a: ['mod+u'] }))
})

test('reads again after a save of its own namespace only', async () => {
  hooks.get('settings:saved')!('editor')
  await Promise.resolve()
  expect(read).not.toHaveBeenCalled()
  hooks.get('settings:saved')!('keybindings')
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
})

test('useCommandHint labels the latest registration, and nothing for no chord or no command', () => {
  expect(useCommandHint('a').value).toBe('⌘J')
  expect(useCommandHint('b').value).toBeUndefined()
  expect(useCommandHint('gone').value).toBeUndefined()
})
