/**
 * `DsCommandPalette` mounted for real through the `.vue` preload, so the two
 * activation arms are exercised as the component actually wires them: the
 * pointer arm through `DsMenuRow`'s native `<button :disabled>`, the keyboard
 * arm through the Enter handler bound to the filter input.
 *
 * The Nuxt UI pieces the palette hosts (`UModal`, `UInput`) are stand-ins,
 * because what is under test is the palette's own logic, not theirs. Both
 * keep the contract the palette relies on: the modal renders its `#content`
 * slot only while open, and the input is a real `<input>` that the
 * fallthrough `@keydown` binds to.
 */
import { afterEach, describe, expect, test } from 'vitest'
import { createApp, defineComponent, h, ref, type App } from 'vue'

const DsCommandPalette = (await import('../app/components/DsCommandPalette.vue')).default

const UModalStub = defineComponent({
  name: 'UModal',
  props: { open: { type: Boolean, default: false }, ui: { type: Object, default: undefined } },
  emits: ['update:open'],
  setup(props, { slots }) {
    return () => (props.open ? h('div', slots.content?.() ?? []) : null)
  },
})

const UInputStub = defineComponent({
  name: 'UInput',
  props: {
    modelValue: { type: String, default: '' },
    placeholder: { type: String, default: '' },
    size: { type: String, default: '' },
    autofocus: { type: Boolean, default: false },
  },
  emits: ['update:modelValue'],
  setup() {
    // Single root: the palette's `@keydown` arrives as a fallthrough attr.
    return () => h('input')
  },
})

let mounted: { app: App; host: HTMLElement } | null = null

afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
})

/** Poll for `read()` to go truthy; throws naming what never arrived. */
async function until<T>(what: string, read: () => T | null | undefined): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const value = read()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${what}`)
}

interface Item {
  key: string
  label: string
  disabled?: boolean
}

/** Mount the palette closed, then open it, as a host that keeps it mounted does. */
async function openPalette(items: Item[]) {
  const selected: string[] = []
  const open = ref(false)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () =>
      h(DsCommandPalette, {
        modelValue: open.value,
        groups: [{ items }],
        'onUpdate:modelValue': (value: boolean) => {
          open.value = value
        },
        onSelect: (key: string) => selected.push(key),
      }),
  })
  app.component('UModal', UModalStub)
  app.component('UInput', UInputStub)
  app.config.warnHandler = () => {}
  app.mount(host)
  mounted = { app, host }

  open.value = true
  const input = await until('the palette input', () => host.querySelector('input'))
  return { host, input, open, selected }
}

const pressEnter = (input: Element) =>
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

describe('DsCommandPalette activation', () => {
  test('Enter takes the first row that is not disabled', async () => {
    const { host, input, open, selected } = await openPalette([
      { key: 'delete-workspace', label: 'Delete Workspace…', disabled: true },
      { key: 'new-task', label: 'New Task' },
    ])

    // The pointer arm is closed off, and the keyboard arm passes over the row too.
    const row = host.querySelectorAll('button')[0]
    expect(row?.hasAttribute('disabled')).toBe(true)

    expect(host.querySelector('[data-active]')?.textContent).toContain('New Task')

    pressEnter(input)
    await until('the select emit', () => selected.length > 0 || null)

    expect(selected).toEqual(['new-task'])
    expect(open.value).toBe(false)
  })

  test('Enter does nothing when every row is disabled', async () => {
    const { host, input, open, selected } = await openPalette([
      { key: 'delete-workspace', label: 'Delete Workspace…', disabled: true },
    ])
    expect(host.querySelector('[data-active]')).toBeNull()

    pressEnter(input)
    // Nothing should arrive; a fixed drain is right where the assertion is
    // that no emit happens.
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(selected).toEqual([])
    expect(open.value).toBe(true)
  })

  test('Enter still activates an enabled active row', async () => {
    const { input, open, selected } = await openPalette([
      { key: 'new-task', label: 'New Task' },
      { key: 'delete-workspace', label: 'Delete Workspace…', disabled: true },
    ])

    pressEnter(input)
    await until('the select emit', () => selected.length > 0 || null)

    expect(selected).toEqual(['new-task'])
    expect(open.value).toBe(false)
  })
})
