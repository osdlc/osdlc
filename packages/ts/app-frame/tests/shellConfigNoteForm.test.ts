/**
 * The json field's local draft, and when it has to stop winning.
 *
 * The draft exists so half-typed JSON isn't re-stringified out from under the
 * cursor. It must not outrank `modelValue` for the life of the component: one
 * edit would then detach the field from the setting for good — including from
 * the write another window's save performs through `useSettingsSection`'s
 * channel handler, which replaces the whole model.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { computed, defineComponent, h, nextTick, reactive, ref, watch } from 'vue'
import { mountHeadless, type StubNode } from '@osdlc/panes-vue/testing/headlessRenderer'
import ShellConfigNoteForm from '../app/components/ShellConfigNoteForm.vue'
import type { FieldSpec } from '../app/utils/zodFields'

// Vue's reactivity APIs reach the SFC as Nuxt auto-imports, i.e. as free
// identifiers resolved off `globalThis` — the same seam
// `useSettingsSection.test.ts` uses.
const globals = globalThis as Record<string, unknown>
const installed = { reactive, watch, computed, ref }

beforeEach(() => Object.assign(globals, installed))
afterEach(() => {
  for (const name of Object.keys(installed)) delete globals[name]
})

const FIELDS: FieldSpec[] = [{ key: 'map', label: 'Map', kind: 'json' }]

/** The first node carrying `prop`, depth-first. */
function find(node: StubNode, prop: string): StubNode | null {
  if (prop in node.props) return node
  for (const child of node.children) {
    const hit = find(child, prop)
    if (hit) return hit
  }
  return null
}

/** The first node with `tag`, depth-first. */
function findTag(node: StubNode, tag: string): StubNode | null {
  if (node.tag === tag) return node
  for (const child of node.children) {
    const hit = findTag(child, tag)
    if (hit) return hit
  }
  return null
}

/**
 * Mount the form over a model the test can rewrite the way another window's
 * save does, and expose the json textarea's current text and its edit handler.
 */
function mountForm(initial: Record<string, unknown>, fields: FieldSpec[] = FIELDS) {
  const model = ref<Record<string, unknown>>(initial)
  const Host = defineComponent({
    setup: () => () =>
      h(ShellConfigNoteForm, {
        fields,
        modelValue: model.value,
        'onUpdate:modelValue': (next: Record<string, unknown>) => void (model.value = next),
      }),
  })
  const { root, app } = mountHeadless(Host)
  // The json branch is the only textarea these fields render.
  const area = () => find(root, 'rows')!
  // A string field renders the only `UInput`.
  const input = () => findTag(root, 'UInput')!
  return {
    app,
    model,
    // An unresolved `UTextarea` mounts as a plain element, so its props keep the
    // template's own spelling.
    text: () => area().props['model-value'] as string,
    type: (value: string) => (area().props['onUpdate:modelValue'] as (v: string) => void)(value),
    typeInput: (value: string) =>
      (input().props['onUpdate:modelValue'] as (v: string) => void)(value),
  }
}

describe('a json field keeps its draft only while the model is the draft', () => {
  test('half-typed JSON is not re-stringified out from under the cursor', async () => {
    const form = mountForm({ map: { a: 1 } })

    form.type('{ "a": ')
    await nextTick()

    expect(form.text()).toBe('{ "a": ')
    // Unparseable, so nothing was committed.
    expect(form.model.value).toEqual({ map: { a: 1 } })
    form.app.unmount()
  })

  test('a model written from outside replaces a committed draft', async () => {
    const form = mountForm({ map: { a: 1 } })

    form.type('{"a":2}')
    await nextTick()
    expect(form.model.value).toEqual({ map: { a: 2 } })
    // Still the user's own spelling, not a re-stringify of what they committed.
    expect(form.text()).toBe('{"a":2}')

    // Another window saved this namespace: the whole model is replaced.
    form.model.value = { map: { a: 99 } }
    await nextTick()

    expect(form.text()).toBe(JSON.stringify({ a: 99 }, null, 2))
    form.app.unmount()
  })

  test("an uncommitted draft survives the form's own edit to another field", async () => {
    const form = mountForm({ map: { a: 1 } }, [
      { key: 'map', label: 'Map', kind: 'json' },
      { key: 'name', label: 'Name', kind: 'string' },
    ])

    form.type('{ "a": ')
    await nextTick()
    form.typeInput('x')
    await nextTick()

    expect(form.model.value).toEqual({ map: { a: 1 }, name: 'x' })
    expect(form.text()).toBe('{ "a": ')
    form.app.unmount()
  })

  test('a model written from outside replaces an uncommitted draft', async () => {
    const form = mountForm({ map: { a: 1 } })

    form.type('{ "a": ')
    await nextTick()

    form.model.value = { map: { a: 99 } }
    await nextTick()

    expect(form.text()).toBe(JSON.stringify({ a: 99 }, null, 2))
    form.app.unmount()
  })

  test('emptied JSON text unsets the key', async () => {
    const form = mountForm({ map: { a: 1 }, other: 'p' })

    form.type('  ')
    await nextTick()

    expect(form.model.value.map).toBeUndefined()
    expect(form.model.value.other).toBe('p')
    // The draft is the model's own write, so the box keeps what was typed.
    expect(form.text()).toBe('  ')
    form.app.unmount()
  })
})

describe('a cleared one-line field means "use the default"', () => {
  test('clearing a string field drops the key instead of saving an empty string', async () => {
    const form = mountForm({ url: 'http://example.test', other: 'p' }, [
      {
        key: 'url',
        label: 'URL',
        kind: 'string',
        optional: true,
        default: 'http://localhost:11434',
      },
    ])

    form.typeInput('')
    await nextTick()

    expect(form.model.value.url).toBeUndefined()
    expect(form.model.value.other).toBe('p')
    form.app.unmount()
  })

  test('clearing a password field drops the key instead of saving an empty string', async () => {
    const form = mountForm({ api_key: 'secret' }, [
      { key: 'api_key', label: 'API key', kind: 'password', optional: true },
    ])

    form.typeInput('')
    await nextTick()

    expect(form.model.value.api_key).toBeUndefined()
    form.app.unmount()
  })

  test('a non-blank string is stored as typed', async () => {
    const form = mountForm({}, [{ key: 'url', label: 'URL', kind: 'string', optional: true }])

    form.typeInput('http://x')
    await nextTick()

    expect(form.model.value).toEqual({ url: 'http://x' })
    form.app.unmount()
  })

  test('a value that is only whitespace is a value, and is kept', async () => {
    const form = mountForm({}, [
      { key: 'sep', label: 'Separator', kind: 'string', optional: true, default: ',' },
    ])

    form.typeInput(' ')
    await nextTick()

    expect(form.model.value).toEqual({ sep: ' ' })
    form.app.unmount()
  })

  test('a required string with no default keeps an empty string', async () => {
    const form = mountForm({ name: 'x' }, [
      { key: 'name', label: 'Name', kind: 'string', optional: false },
    ])

    form.typeInput('')
    await nextTick()

    // No default to fall back on: validation sees what was typed.
    expect(form.model.value).toEqual({ name: '' })
    form.app.unmount()
  })
})
