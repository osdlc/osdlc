/**
 * Settings ▸ Keyboard shortcuts mounted into jsdom over the real registry,
 * overrides and recorder: what it lists, and that a recorded chord applies.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue'

import * as chords from '@osdlc/ui/app/utils/chords'
import { useChordRecorder } from '@osdlc/ui/app/composables/useChordRecorder'
import SettingsKeybindingsSection from '../app/components/SettingsKeybindingsSection.vue'
import {
  disposeModules,
  registerModule,
  useContributions,
} from '../app/composables/useContributions'
import {
  resetKeybindingOverrides,
  useKeybindingOverrides,
} from '../app/composables/useKeybindingOverrides'
import { registerSettings } from '../app/composables/useSettings'
import { useShellWindow, useWindowCommands } from '../app/composables/useShellWindow'
import { provideTransport } from '../app/composables/useTransport'

const globals = globalThis as Record<string, unknown>
let app: App | null = null
let host: HTMLElement
let mode: string

beforeEach(async () => {
  mode = 'workbench'
  let json = '{}'
  const transport = {
    settingGetNamespace: async () => ({ values_json: json }),
    settingSetNamespace: async (input: { values_json: string }) => {
      json = input.values_json
      return { ok: true }
    },
  }
  provideTransport({ createIpcTransport: () => transport, createHttpTransport: () => transport })
  Object.assign(globals, {
    ...chords,
    useChordRecorder,
    registerSettings,
    registerContextMenu: () => () => {},
    registerDeepLink: () => () => {},
    usePlatform: useContributions,
    // `useShellWindow()` keeps the window's identity in here.
    useState: () => ref({ id: mode === 'surface' ? 'surface-x' : 'main', mode }),
    useShellWindow,
    useWindowCommands,
    useDsOs: () => ({ os: ref('mac') }),
  })
  registerModule({
    id: 'notes',
    title: 'Notes',
    contributes: {
      commands: [
        { id: 'notes.new', title: 'New note', keybinding: ['mod+u', 'mod+i'], run: () => {} },
        { id: 'notes.find', title: 'Find', when: "activeModule == 'notes'", run: () => {} },
        { id: 'notes.sync', title: 'Sync', windows: ['workbench'], run: () => {} },
      ],
    },
  })
})
afterEach(() => {
  app?.unmount()
  host.remove()
  app = null
  disposeModules()
  resetKeybindingOverrides()
})

const button = defineComponent({
  props: ['icon', 'ariaLabel', 'disabled'],
  setup: (props) => () =>
    h('button', { 'aria-label': props.ariaLabel, disabled: props.disabled === true }),
})
const slot = (tag: string) =>
  defineComponent({
    setup:
      (_, { slots }) =>
      () =>
        h(tag, slots.default?.()),
  })
const input = defineComponent({
  props: ['modelValue'],
  emits: ['update:modelValue'],
  setup:
    (props, { emit }) =>
    () =>
      h('input', {
        value: props.modelValue,
        onInput: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).value),
      }),
})

async function mount() {
  host = document.createElement('div')
  document.body.append(host)
  app = createApp({ render: () => h(SettingsKeybindingsSection) })
  app.component('DsInput', input)
  app.component('DsKbd', slot('kbd'))
  app.component('DsBadge', slot('b'))
  app.component('DsIconButton', button)
  app.mount(host)
  await nextTick()
}

const row = (id: string) => host.querySelector<HTMLElement>(`[data-shortcut-row="${id}"]`)!
const chordsOf = (id: string) => [...row(id).querySelectorAll('kbd')].map((el) => el.textContent)
const click = async (id: string, action: string) => {
  row(id).querySelector<HTMLElement>(`[data-shortcut-${action}]`)!.click()
  await nextTick()
}
const press = async (init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  document.body.dispatchEvent(event)
  await nextTick()
  return event
}

describe('Settings ▸ Keyboard shortcuts', () => {
  test('lists every command with its chords and where it works', async () => {
    await mount()
    expect(chordsOf('notes.new')).toEqual(['⌘U', '⌘I'])
    expect(row('notes.new').textContent).toContain('Global')
    expect(row('notes.find').textContent).toContain('Notes')
    expect(row('notes.find').textContent).toContain('None')
  })

  test('Change takes the next press, applies it, and Reset goes back', async () => {
    await mount()
    await click('notes.new', 'change')
    expect(row('notes.new').textContent).toContain('Press the keys')
    // The press is the recorder's: no command runs from it.
    const later = vi.fn()
    window.addEventListener('keydown', later)
    const event = await press({ key: 'j', code: 'KeyJ', metaKey: true, shiftKey: true })
    window.removeEventListener('keydown', later)
    expect(event.defaultPrevented).toBe(true)
    expect(later).not.toHaveBeenCalled()

    await vi.waitFor(() => expect(chordsOf('notes.new')).toEqual(['⇧⌘J']))
    await click('notes.new', 'reset')
    await vi.waitFor(() => expect(chordsOf('notes.new')).toEqual(['⌘U', '⌘I']))
    expect(row('notes.new').querySelector('[data-shortcut-reset]')).toBeNull()
  })

  test('Add keeps the others, and Remove leaves none', async () => {
    await mount()
    await click('notes.new', 'add')
    await press({ key: 'j', code: 'KeyJ', metaKey: true })
    await vi.waitFor(() => expect(chordsOf('notes.new')).toEqual(['⌘U', '⌘I', '⌘J']))
    await click('notes.new', 'remove')
    await vi.waitFor(() => expect(chordsOf('notes.new')).toEqual([]))
  })

  test('two chords added before the first is saved are both kept', async () => {
    await mount()
    for (const [key, code] of [
      ['j', 'KeyJ'],
      ['b', 'KeyB'],
    ]) {
      row('notes.new').querySelector<HTMLElement>('[data-shortcut-add]')!.click()
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, code, metaKey: true }),
      )
    }
    await vi.waitFor(() => expect(chordsOf('notes.new')).toEqual(['⌘U', '⌘I', '⌘J', '⌘B']))
  })

  test('adding a press the command already has, spelled another way, keeps its place', async () => {
    const { overrides, set } = useKeybindingOverrides()
    await set('notes.sync', ['mod+shift+]', 'mod+j'])
    await mount()
    await click('notes.sync', 'add')
    await press({ key: '}', code: 'BracketRight', metaKey: true, shiftKey: true })
    await vi.waitFor(() => expect(overrides.value['notes.sync']).toEqual(['mod+shift+}', 'mod+j']))
  })

  test('a save that fails says why', async () => {
    await mount()
    await useKeybindingOverrides().set('notes.sync', ['mod+printscreen'])
    await nextTick()
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('"mod+printscreen"')
  })

  test('opening the section reads the saved shortcuts again', async () => {
    await useKeybindingOverrides().set('notes.sync', ['mod+j'])
    resetKeybindingOverrides()
    await mount()
    await vi.waitFor(() => expect(chordsOf('notes.sync')).toEqual(['⌘J']))
  })

  test('Escape cancels, and a new conflict shows at once', async () => {
    await mount()
    await click('notes.sync', 'change')
    await press({ key: 'Escape' })
    expect(row('notes.sync').textContent).not.toContain('Press the keys')
    expect(host.querySelector('[data-shortcut-conflict]')).toBeNull()

    await click('notes.sync', 'change')
    await press({ key: 'u', code: 'KeyU', metaKey: true })
    await vi.waitFor(() => expect(row('notes.sync').textContent).toContain('⌘U is also New note'))
    expect(row('notes.new').textContent).toContain('⌘U is also Sync')
  })

  test('the filter matches a title and a chord as shown', async () => {
    await mount()
    const field = host.querySelector('input')!
    const type = async (text: string) => {
      field.value = text
      field.dispatchEvent(new Event('input'))
      await nextTick()
    }
    const ids = () =>
      [...host.querySelectorAll<HTMLElement>('[data-shortcut-row]')].map(
        (el) => el.dataset.shortcutRow,
      )
    await type('find')
    expect(ids()).toEqual(['notes.find'])
    await type('⌘i')
    expect(ids()).toEqual(['notes.new'])
  })

  test('the Settings window lists the workbench’s commands', async () => {
    mode = 'surface'
    await mount()
    expect(row('notes.sync')).not.toBeNull()
  })

  test('an override for a command that is not here is listed and can be forgotten', async () => {
    const { set, overrides } = useKeybindingOverrides()
    await set('gone.command', ['mod+u'])
    await mount()
    const section = host.querySelector('[data-shortcut-unknown]')!
    expect(section.textContent).toContain('gone.command')
    section.querySelector('button')!.click()
    await vi.waitFor(() => expect(overrides.value).toEqual({}))
  })
})
