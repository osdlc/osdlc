/**
 * A declarative Settings section persists a switch on change; the `auto-save`
 * note in `SettingsZodSection.vue` says why.
 *
 * Mounts the real `SettingsZodSection`, `ShellConfigNoteForm` and
 * `useSettingsSection` over a fake settings transport. The UI kit is stubbed:
 * a switch is a button that flips its value, Save is a button.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import {
  computed,
  createApp,
  defineComponent,
  h,
  nextTick,
  onMounted,
  reactive,
  ref,
  watch,
  type App,
} from 'vue'
import { z } from 'zod'
import SettingsZodSection from '../app/components/SettingsZodSection.vue'
import ShellConfigNoteForm from '../app/components/ShellConfigNoteForm.vue'
import { useSettingsSection } from '../app/composables/useSettingsSection'

const EDITOR_SCHEMA = z.object({
  vimMode: z.boolean().default(false),
  showToolbar: z.boolean().default(true),
})

const MIXED_SCHEMA = z.object({
  compact: z.boolean().default(false),
  label: z.string().optional(),
})

const globals = globalThis as Record<string, unknown>
let stored: Record<string, Record<string, unknown>>
let hooks: string[]
const installed: Record<string, unknown> = {
  computed,
  reactive,
  ref,
  watch,
  onMounted,
  useSettingsSection,
  useTransport: () => ({
    settingGetNamespace: async (namespace: string) => ({
      values_json: JSON.stringify(stored[namespace] ?? {}),
    }),
    settingSetNamespace: async (input: { namespace: string; values_json: string }) => {
      stored[input.namespace] = JSON.parse(input.values_json)
    },
  }),
  useNuxtApp: () => ({
    callHook: (_name: string, namespace: string) => void hooks.push(namespace),
  }),
  publishShell: () => {},
  subscribeShell: () => () => {},
}

const Passthrough = defineComponent({
  setup:
    (_p, { slots }) =>
    () =>
      h('div', slots.default?.()),
})

const SwitchStub = defineComponent({
  props: { modelValue: Boolean, disabled: Boolean },
  emits: ['update:modelValue'],
  setup:
    (props, { emit }) =>
    () =>
      h('button', {
        type: 'button',
        'data-switch': '',
        'aria-checked': String(props.modelValue),
        disabled: props.disabled,
        onClick: () => emit('update:modelValue', !props.modelValue),
      }),
})

const InputStub = defineComponent({
  props: { modelValue: String },
  emits: ['update:modelValue'],
  setup:
    (props, { emit }) =>
    () =>
      h('input', {
        'data-input': '',
        value: props.modelValue ?? '',
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value),
      }),
})

const ButtonStub = defineComponent({
  props: { type: String, label: String },
  setup: (props) => () => h('button', { type: props.type, 'data-save': '' }, props.label),
})

/** `DsDataState`'s contract: the form renders once the section has loaded. */
const DataStateStub = defineComponent({
  props: { status: String },
  setup:
    (props, { slots }) =>
    () =>
      h('div', props.status === 'success' ? slots.default?.() : []),
})

let app: App | null = null
let host: HTMLElement | null = null

function install(next: App): HTMLElement {
  app = next
  host = document.createElement('div')
  document.body.appendChild(host)
  app.component('DsDataState', DataStateStub)
  app.component('ShellConfigNoteForm', ShellConfigNoteForm)
  app.component('UFormField', Passthrough)
  app.component('USwitch', SwitchStub)
  app.component('UInput', InputStub)
  app.component('UButton', ButtonStub)
  app.mount(host)
  return host
}

/** The Settings section over `namespace`, as the Settings surface mounts it. */
function mountSection(namespace: string, schema: unknown): HTMLElement {
  return install(createApp(SettingsZodSection, { namespace, schema }))
}

/** The bare form with one switch and no `autoSave`, as other callers mount it. */
function mountForm(): HTMLElement {
  return install(
    createApp(() =>
      h(ShellConfigNoteForm, {
        fields: [{ key: 'compact', label: 'Compact', kind: 'boolean' }],
        modelValue: {},
        onSubmit: () => void hooks.push('submit'),
        onChange: () => void hooks.push('change'),
      }),
    ),
  )
}

function unmount() {
  app?.unmount()
  host?.remove()
  app = host = null
}

const switches = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[data-switch]')]

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  throw new Error(`timed out waiting for ${what}`)
}

beforeEach(() => {
  stored = {}
  hooks = []
  Object.assign(globals, installed)
})

afterEach(() => {
  unmount()
  for (const name of Object.keys(installed)) delete globals[name]
})

describe('a declarative section saves a switch on change', () => {
  test('Editor > vim mode persists without Save and reads back on reopen', async () => {
    let root = mountSection('editor', EDITOR_SCHEMA)
    await until(() => switches(root).length === 2, 'the editor switches')
    expect(switches(root)[0]!.getAttribute('aria-checked')).toBe('false')
    // Both fields are switches, so there is nothing for Save to do.
    expect(root.querySelector('[data-save]')).toBeNull()

    switches(root)[0]!.click()
    await until(() => stored.editor?.vimMode === true, 'the write to reach the transport')
    expect(stored.editor).toEqual({ vimMode: true })
    // This window's `useEditorSettings` reloads on the hook.
    expect(hooks).toEqual(['editor'])

    // Close and reopen Settings.
    unmount()
    root = mountSection('editor', EDITOR_SCHEMA)
    await until(
      () => switches(root)[0]?.getAttribute('aria-checked') === 'true',
      'the reopened form to show vim on',
    )
  })

  test('a switch saves only itself; an unsaved typed edit stays pending in the form', async () => {
    stored.mixed = { label: 'x' }
    const root = mountSection('mixed', MIXED_SCHEMA)
    await until(() => switches(root).length === 1, 'the switch')
    expect(root.querySelector('[data-save]')).not.toBeNull()

    const input = root.querySelector<HTMLInputElement>('[data-input]')!
    input.value = 'half-typed'
    input.dispatchEvent(new Event('input'))
    await nextTick()

    switches(root)[0]!.click()
    await until(() => stored.mixed?.compact === true, 'the switch to save')
    expect(stored.mixed).toEqual({ label: 'x', compact: true })
    await nextTick()
    expect(root.querySelector<HTMLInputElement>('[data-input]')!.value).toBe('half-typed')
    expect(switches(root)[0]!.getAttribute('aria-checked')).toBe('true')

    // Save still writes the typed edit.
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await until(() => stored.mixed?.label === 'half-typed', 'Save to write the typed edit')
    expect(stored.mixed).toEqual({ label: 'half-typed', compact: true })
  })

  test('a form without auto-save still waits for Save', async () => {
    const root = mountForm()
    await nextTick()
    switches(root)[0]!.click()
    await nextTick()
    expect(hooks).toEqual([])
    expect(root.querySelector('[data-save]')).not.toBeNull()
  })
})
