/**
 * `DsSchemaForm` on the sample recipe: what it draws for objects and leaves, what one edit
 * emits, and the keys it never writes. The form is driven as a host drives it, with `v-model`:
 * each emitted value is fed back as the next `modelValue`.
 */
import { describe, expect, test, vi } from 'vitest'
import {
  defineComponent,
  h,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowReactive,
  type PropType,
} from 'vue'

import { mountComponent } from '../setup/mountComponent'
import { schemaFormSampleDocument, schemaFormSampleSchema } from '../setup/schemaFormSample'
import DsSchemaForm from '../../app/components/DsSchemaForm.vue'
import {
  schemaFormGet,
  schemaFormSet,
  type DsSchema,
  type DsSchemaField,
  type DsSchemaIssue,
  type DsSchemaUnwritten,
} from '../../app/utils/schemaForm'

const schema = schemaFormSampleSchema
const doc = schemaFormSampleDocument
type Doc = Record<string, unknown>

function mountForm(props: {
  schema?: DsSchema
  modelValue: unknown
  issues?: DsSchemaIssue[]
  readonly?: boolean
  rawReadonly?: boolean
  at?: string
  base?: unknown
  fields?: DsSchemaField[]
  /** The host keeps the document in a `ref()`, so what it gives back is a reactive proxy. */
  inRef?: boolean
}) {
  const { inRef, ...given } = props
  const held = ref<unknown>(inRef ? props.modelValue : undefined)
  const emitted: unknown[] = []
  const unwritten: DsSchemaUnwritten[][] = []
  const state = shallowReactive<Record<string, unknown>>({
    schema,
    ...given,
    ...(inRef ? { modelValue: held.value } : {}),
    'onUpdate:modelValue': (value: unknown) => {
      emitted.push(value)
      if (inRef) held.value = value
      state.modelValue = inRef ? held.value : value
    },
    'onUpdate:unwritten': (input: DsSchemaUnwritten[]) => unwritten.push(input),
  })
  const mounted = mountComponent(DsSchemaForm, state)
  const node = (pointer: string) =>
    mounted.host.querySelector<HTMLElement>(`[data-schema-pointer="${CSS.escape(pointer)}"]`)!
  return { ...mounted, emitted, unwritten, state, node }
}

/** An entry of `update:unwritten`: a raw block's text that does not parse. */
const unparsedAt = (pointer: string): DsSchemaUnwritten => ({ pointer, source: 'unparsed' })
/** An entry of `update:unwritten`: a field or a leaf that holds what it has not written. */
const heldAt = (pointer: string): DsSchemaUnwritten => ({ pointer, source: 'held' })

/** The button of a chip under "Not set" in the object at `node`, not in one below it. */
function chip(node: HTMLElement, label: string): HTMLButtonElement {
  const row = [...node.querySelectorAll('[role="group"][aria-label^="Not set"]')].find(
    (group) => group.closest('[data-schema-pointer]') === node,
  )!
  return [...row.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!
}

/** The "Remove" button of the node at `node`, not of one below it. */
function removeOf(node: HTMLElement, label: string): HTMLButtonElement {
  return node.querySelector<HTMLButtonElement>(`[aria-label="Remove ${label}"]`)!
}

/** The rows of the list or the map at `node`. */
function rowsOf(node: HTMLElement): HTMLElement[] {
  return [...node.querySelectorAll<HTMLElement>('[data-schema-row]')].filter(
    (row) => row.closest('[data-schema-pointer]') === node,
  )
}

/** A row's own button: `data-schema-move="up"` or `"down"`, or "Remove". */
function rowButton(row: HTMLElement, which: 'up' | 'down' | 'remove'): HTMLButtonElement {
  const selector = which === 'remove' ? '[data-schema-remove]' : `[data-schema-move="${which}"]`
  return row.querySelector<HTMLButtonElement>(`:scope > div > ${selector}`)!
}

/** The "Add" of the list or the map at `node`. */
function addOf(node: HTMLElement): HTMLButtonElement {
  return [...node.querySelectorAll<HTMLButtonElement>('[data-schema-add]')].find(
    (button) => button.closest('[data-schema-pointer]') === node,
  )!
}

/**
 * Enter on a focused button. happy-dom has no activation behaviour, so the click a browser makes
 * of Enter on a button is made here.
 */
async function pressEnter(button: HTMLButtonElement): Promise<void> {
  button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  button.click()
  await nextTick()
  await nextTick()
}

/** A box left, or Enter pressed in it: its `change`. */
async function leave(input: HTMLInputElement): Promise<void> {
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await nextTick()
}

async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

const withProof = (proof: Doc): Doc => ({ ...doc, proof })

/** The variant choice of the union at `node`: its own, not one of a union inside it. */
function variantOf(node: HTMLElement): HTMLSelectElement {
  return node.querySelector<HTMLSelectElement>('select[data-schema-variant]')!
}

/** The text of the variant a union's choice shows, or '' when it shows none. */
function chosen(node: HTMLElement): string {
  const select = variantOf(node)
  return select.value === '' ? '' : select.options[select.selectedIndex]!.textContent!
}

/** Picks the variant at `index` in the union at `node`. */
async function pickVariant(node: HTMLElement, index: number): Promise<void> {
  const select = variantOf(node)
  select.value = String(index)
  select.dispatchEvent(new Event('change'))
  await nextTick()
}

const fieldProps = {
  modelValue: { type: null as unknown as PropType<unknown>, default: undefined },
  schema: { type: Object, default: undefined },
  pointer: { type: String, default: undefined },
  label: { type: String, default: undefined },
  issues: { type: Array as PropType<readonly DsSchemaIssue[]>, default: () => [] },
  readonly: Boolean,
}

/** A host's field for a text leaf: a box that writes what is typed. */
const TextField = defineComponent({
  props: fieldProps,
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        'aria-label': 'Hand-built',
        'data-test-field': props.pointer,
        'data-test-issues': props.issues.map((issue) => issue.message).join('|'),
        'data-test-readonly': String(props.readonly),
        value: props.modelValue ?? '',
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value),
      })
  },
})

/** A host's field for an oven: one button that sets its temperature to 200 and keeps the rest. */
const OvenField = defineComponent({
  props: fieldProps,
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h(
        'button',
        {
          type: 'button',
          'data-test-field': props.pointer,
          onClick: () =>
            emit('update:modelValue', {
              ...(props.modelValue as unknown as Doc),
              temperature: 200,
            }),
        },
        'Hot',
      )
  },
})

/**
 * A host's field for a text leaf that holds what it cannot write: text that starts with "?" is
 * kept in the box and not written, and the field says it holds it.
 */
const HoldingField = defineComponent({
  props: fieldProps,
  emits: ['update:modelValue', 'update:held'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        'aria-label': props.label,
        'data-test-field': props.pointer,
        'data-test-label': props.label,
        value: props.modelValue ?? '',
        onInput: (event: Event) => {
          const text = (event.target as HTMLInputElement).value
          if (text.startsWith('?')) return emit('update:held', true)
          emit('update:held', false)
          if (!props.readonly) emit('update:modelValue', text)
        },
      })
  },
})

const isOven = (value: unknown) => (value as Doc | undefined)?.type === 'oven'

/** A host's field for the ingredients, which shows no ingredient from a garden. */
const ListField = defineComponent({
  props: fieldProps,
  setup: (props) => () => h('p', { 'data-test-field': props.pointer }, 'Ingredients'),
})

/** A host's field for the ingredients that adds an egg, keeping every item as it is. */
const AddingField = defineComponent({
  props: fieldProps,
  emits: ['update:modelValue'],
  setup:
    (props, { emit }) =>
    () =>
      h(
        'button',
        {
          type: 'button',
          'data-test-field': props.pointer,
          onClick: () =>
            emit('update:modelValue', [
              ...(props.modelValue as unknown as unknown[]),
              { name: 'egg' },
            ]),
        },
        'Add an egg',
      ),
})

const fromGarden = (item: unknown) => {
  const source = (item as Doc).source
  return typeof source === 'object' && source !== null && Object.hasOwn(source, 'garden')
}
const noGarden = (value: unknown) => Array.isArray(value) && !value.some(fromGarden)

const ingredientsOf = (value: unknown) => (value as Doc).ingredients as Doc[]

describe('DsSchemaForm', () => {
  test('mounting emits nothing', async () => {
    const form = mountForm({ modelValue: doc })
    await nextTick()
    expect(form.emitted).toEqual([])
    form.unmount()

    // Nor do opening a section and scrolling to a pointer.
    const opened = mountForm({ modelValue: withProof({ minutes: 50 }), at: '/proof/minutes' })
    await nextTick()
    opened.node('/proof').querySelector<HTMLButtonElement>('[data-schema-fold]')!.click()
    opened.state.at = '/name'
    await nextTick()
    await nextTick()
    expect(opened.emitted).toEqual([])
    opened.unmount()
  })

  test('adding and removing an optional field leaves the value as it was', async () => {
    const form = mountForm({ modelValue: doc })
    chip(form.node(''), 'Proof').click()
    await nextTick()
    expect(form.emitted).toEqual([{ ...doc, proof: {} }])

    removeOf(form.node('/proof'), 'Proof').click()
    await nextTick()
    expect(JSON.stringify(form.emitted.at(-1))).toBe(JSON.stringify(doc))
    form.unmount()
  })

  test.each([
    ['a string', '/name', 'Rye'],
    ['an integer', '/servings', 12],
    ['a number', '/proof/minutes', 55.5],
    ['a boolean', '/vegetarian', false],
    ['an enum', '/course', 'dessert'],
    ['an open enum, a name of its list', '/cuisine', 'thai'],
    ['an open enum, any other', '/cuisine', 'nordic'],
  ])('an edit changes one pointer: %s', async (_, pointer, next) => {
    const start = withProof({ minutes: 50 })
    const form = mountForm({ modelValue: start })
    const node = form.node(pointer)
    if (pointer === '/vegetarian') {
      node.querySelector<HTMLButtonElement>('[role="switch"]')!.click()
    } else if (pointer === '/course' || (pointer === '/cuisine' && next === 'thai')) {
      const select = node.querySelector('select')!
      const index = [...select.options].findIndex(
        (o) => o.textContent === 'Dessert' || o.textContent === 'Thai',
      )
      select.value = String(select.options[index]!.value)
      select.dispatchEvent(new Event('change'))
    } else if (pointer === '/cuisine') {
      const select = node.querySelector('select')!
      select.value = [...select.options].find((o) => o.textContent === 'Other')!.value
      select.dispatchEvent(new Event('change'))
      await nextTick()
      // "Other" alone writes nothing; its box writes what is typed.
      expect(form.emitted).toEqual([])
      await type(node.querySelectorAll('input')[0]!, String(next))
    } else {
      const input = node.querySelector('input')!
      await type(input, String(next))
      input.dispatchEvent(new Event('blur'))
    }
    await nextTick()

    expect(form.emitted).toEqual([schemaFormSet(start, pointer, next)])
    const [emitted] = form.emitted as Doc[]
    // Every other key is the same value, in the same place.
    expect(Object.keys(emitted!)).toEqual(Object.keys(start))
    for (const key of Object.keys(start)) {
      if (`/${key}` !== pointer && !pointer.startsWith(`/${key}/`)) {
        expect(emitted![key]).toBe(start[key])
      }
    }
    form.unmount()
  })

  test('a cleared number writes nothing, a cleared text box writes an empty string', async () => {
    const form = mountForm({ modelValue: withProof({ minutes: 50 }) })
    await type(form.node('/proof/minutes').querySelector('input')!, '')
    const servings = form.node('/servings').querySelector('input')!
    await type(servings, '')
    servings.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(form.emitted).toEqual([])

    await type(form.node('/name').querySelector('input')!, '')
    expect(form.emitted).toEqual([{ ...withProof({ minutes: 50 }), name: '' }])
    form.unmount()
  })

  test('a default is shown and not written', async () => {
    const form = mountForm({ modelValue: withProof({ minutes: 50 }) })
    expect(form.node('/proof/minutes').textContent).toContain('Default: 45')
    await nextTick()
    expect(form.emitted).toEqual([])

    // Added by its chip, a field holds its type's empty value, not the default.
    const empty = mountForm({ modelValue: withProof({}) })
    chip(empty.node('/proof'), 'Minutes').click()
    await nextTick()
    expect(empty.emitted).toEqual([withProof({ minutes: 0 })])
    form.unmount()
    empty.unmount()
  })

  test('an issue shows at its field', () => {
    const issues: DsSchemaIssue[] = [
      { path: '/name', severity: 'error', message: 'A dish needs a name.' },
      { path: '/servings', severity: 'warning', message: 'That is a lot of bread.' },
    ]
    const form = mountForm({ modelValue: doc, issues })

    const name = form.node('/name').querySelector('[data-schema-issue]')!
    expect(name.getAttribute('data-schema-issue')).toBe('error')
    expect(name.textContent).toContain('A dish needs a name.')
    expect(form.node('/servings').querySelector('[data-schema-issue="warning"]')).not.toBeNull()

    // Above the form, every issue with its field's label.
    const list = form.host.querySelector('[data-schema-issues]')!
    expect(
      [...list.querySelectorAll('li')].map((li) => li.textContent?.replace(/\s+/g, ' ').trim()),
    ).toEqual(['Dish — A dish needs a name.', 'Servings — That is a lot of bread.'])
    form.unmount()
  })

  test('an issue below a field that is not drawn shows at the nearest one above', () => {
    const issues: DsSchemaIssue[] = [
      { path: '/ingredients/1/source/shop', severity: 'error', message: 'No shop sells water.' },
      { path: '/proof/minutes', severity: 'error', message: 'Proof it first.' },
    ]
    const form = mountForm({ modelValue: doc, issues })

    // The source is the string shape, so nothing under it is drawn: the union holds the issue.
    expect(form.node('/ingredients/1/source').textContent).toContain('No shop sells water.')
    // `proof` is not set: the root holds the issue, above its first field.
    const root = form.node('')
    expect(
      root.querySelector(':scope > section > div > ul [data-schema-issue]')?.textContent,
    ).toContain('Proof it first.')
    const list = form.host.querySelector('[data-schema-issues]')!
    expect(list.textContent).toContain('Source — No shop sells water.')
    // Labelled by the field it names, though it is drawn at the root.
    expect(list.textContent).toContain('Minutes — Proof it first.')
    form.unmount()
  })

  test('a section that holds an error is open', () => {
    const fold = (f: ReturnType<typeof mountForm>) =>
      f.node('/proof').querySelector('[data-schema-fold]')!.getAttribute('aria-expanded')

    const quiet = mountForm({ modelValue: withProof({ minutes: 50 }) })
    expect(fold(quiet)).toBe('false')
    const warned = mountForm({
      modelValue: withProof({ minutes: 50 }),
      issues: [{ path: '/proof/minutes', severity: 'warning', message: 'Short.' }],
    })
    expect(fold(warned)).toBe('false')
    const failed = mountForm({
      modelValue: withProof({ minutes: 50 }),
      issues: [{ path: '/proof/minutes', severity: 'error', message: 'Too short.' }],
    })
    expect(fold(failed)).toBe('true')
    const at = mountForm({ modelValue: withProof({ minutes: 50 }), at: '/proof/minutes' })
    expect(fold(at)).toBe('true')
    for (const f of [quiet, warned, failed, at]) f.unmount()
  })

  test('every drawn node carries its pointer', () => {
    const form = mountForm({ modelValue: withProof({ minutes: 50, warm: true }) })
    const nodes = [...form.host.querySelectorAll('[data-schema-pointer]')]
    expect(nodes.every((n) => n.hasAttribute('data-schema-kind'))).toBe(true)
    const kinds = nodes.map((n) => [
      n.getAttribute('data-schema-pointer')!,
      n.getAttribute('data-schema-kind'),
    ])
    // The document's own keys, and `proof`'s.
    const depth = (pointer: string) => pointer.split('/').length - 1
    expect(
      kinds.filter(([pointer]) => depth(pointer!) <= 1 || pointer!.startsWith('/proof/')),
    ).toEqual([
      ['', 'object'],
      // Required, in the order of `properties`.
      ['/format', 'enum'],
      ['/name', 'string'],
      ['/servings', 'number'],
      ['/course', 'enum'],
      ['/ingredients', 'list'],
      ['/steps', 'list'],
      // Optional and set.
      ['/vegetarian', 'boolean'],
      ['/cuisine', 'open-enum'],
      ['/created', 'string'],
      ['/serve', 'union'],
      ['/labels', 'map'],
      ['/extras', 'map'],
      ['/yield', 'union'],
      ['/heat', 'tagged-union'],
      ['/if_missing', 'tagged-union'],
      ['/notes', 'json'],
      ['/proof', 'object'],
      ['/proof/minutes', 'number'],
      ['/proof/warm', 'boolean'],
      // A key `properties` does not name, its `~` escaped.
      ['/x-source~0page', 'json'],
    ])
    // A list's items, a map's values, and the keys a list item's schema does not name.
    expect(kinds).toEqual(
      expect.arrayContaining([
        ['/ingredients/0', 'object'],
        ['/ingredients/2/amount', 'number'],
        ['/steps/1/substeps/0', 'object'],
        ['/steps/1/substeps/0/x-tip', 'json'],
        ['/labels/season', 'string'],
        ['/labels/oven~1rack', 'string'],
        ['/extras/scores', 'json'],
      ]),
    )
    expect(form.node('/x-source~0page').querySelector('textarea')!.value).toBe('12')
    form.unmount()
  })

  test('readonly disables every control', async () => {
    const form = mountForm({ modelValue: withProof({ minutes: 50 }), readonly: true })
    const controls = [
      ...form.host.querySelectorAll<HTMLInputElement>('input, select, [role="switch"]'),
    ]
    expect(controls.length).toBeGreaterThan(5)
    expect(controls.filter((c) => !c.disabled)).toEqual([])
    // The stepper's ± keys too: every button but a section's fold.
    const buttons = [
      ...form.host.querySelectorAll<HTMLButtonElement>('button:not([data-schema-fold])'),
    ]
    expect(buttons.filter((b) => !b.disabled && b.getAttribute('role') !== 'switch')).toEqual([])
    expect(form.host.querySelector('[data-schema-remove]')).toBeNull()
    expect(form.host.querySelector('[aria-label^="Not set"]')).toBeNull()

    // Sections still fold.
    const fold = form.node('/proof').querySelector<HTMLButtonElement>('[data-schema-fold]')!
    fold.click()
    await nextTick()
    expect(fold.getAttribute('aria-expanded')).toBe('true')
    expect(form.emitted).toEqual([])
    form.unmount()
  })

  test('an object the form made and emptied is removed', async () => {
    const form = mountForm({ modelValue: doc })
    chip(form.node(''), 'Proof').click()
    await nextTick()
    chip(form.node('/proof'), 'Warm').click()
    await nextTick()
    expect(form.emitted.at(-1)).toEqual(withProof({ warm: false }))

    removeOf(form.node('/proof/warm'), 'Warm').click()
    await nextTick()
    expect(JSON.stringify(form.emitted.at(-1))).toBe(JSON.stringify(doc))
    form.unmount()
  })

  test('an object the document had stays when emptied', async () => {
    const form = mountForm({ modelValue: withProof({ warm: true }) })
    removeOf(form.node('/proof/warm'), 'Warm').click()
    await nextTick()
    expect(form.emitted).toEqual([withProof({})])
    form.unmount()

    // Compared with `base`, not with the value the form was mounted with.
    const based = mountForm({ modelValue: withProof({ warm: true }), base: doc })
    removeOf(based.node('/proof/warm'), 'Warm').click()
    await nextTick()
    expect(based.emitted).toEqual([doc])
    based.unmount()
  })

  test('an absent switch is a chip, and turned off it writes false', async () => {
    const form = mountForm({ modelValue: withProof({}) })
    const proof = form.node('/proof')
    expect(proof.querySelector('[role="switch"]')).toBeNull()

    chip(proof, 'Warm').click()
    await nextTick()
    expect(form.emitted).toEqual([withProof({ warm: false })])

    const toggle = () =>
      form.node('/proof/warm').querySelector<HTMLButtonElement>('[role="switch"]')!
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    toggle().click()
    await nextTick()
    expect(form.emitted.at(-1)).toEqual(withProof({ warm: true }))
    toggle().click()
    await nextTick()
    expect(form.emitted.at(-1)).toEqual(withProof({ warm: false }))
    form.unmount()
  })

  test('a control is named by its row', () => {
    const form = mountForm({ modelValue: doc })

    const name = form.node('/name').querySelector('[role="group"]')!
    expect(name.getAttribute('aria-label')).toBe('Dish (required)')
    expect(name.querySelector('input')).not.toBeNull()
    const created = form.node('/created').querySelector('[role="group"]')!
    expect(created.getAttribute('aria-label')).toBe('Created')

    const vegetarian = form.node('/vegetarian').querySelector('[role="group"]')!
    const labelId = vegetarian.getAttribute('aria-labelledby')!
    expect(form.host.querySelector(`#${CSS.escape(labelId)}`)?.textContent?.trim()).toBe(
      'Vegetarian',
    )
    expect(vegetarian.querySelector('[role="switch"]')!.getAttribute('aria-label')).toBe(
      'Vegetarian',
    )

    // Each text box, number box and choice carries its row's name itself.
    const named = (pointer: string, selector: string) =>
      form.node(pointer).querySelector(selector)!.getAttribute('aria-label')
    expect(named('/name', 'input')).toBe('Dish (required)')
    expect(named('/created', 'input')).toBe('Created')
    expect(named('/course', 'select')).toBe('Course (required)')
    expect(named('/ingredients/0/amount', 'input')).toBe('Amount')
    // A map's value is named by its key.
    expect(named('/labels/season', 'input')).toBe('season')

    // A chip and "Remove" are buttons.
    expect(chip(form.node(''), 'Proof').tagName).toBe('BUTTON')
    expect(removeOf(form.node('/vegetarian'), 'Vegetarian').tagName).toBe('BUTTON')
    form.unmount()
  })

  test('an issue describes its control', () => {
    const form = mountForm({
      modelValue: doc,
      issues: [
        { path: '/name', severity: 'error', message: 'A dish needs a name.' },
        { path: '/vegetarian', severity: 'warning', message: 'Check the butter.' },
      ],
    })
    const describedBy = (control: Element) => {
      const id = control.getAttribute('aria-describedby')
      return id ? form.host.querySelector(`#${CSS.escape(id)}`)?.textContent : undefined
    }

    const name = form.node('/name').querySelector('input')!
    expect(describedBy(name)).toContain('A dish needs a name.')
    expect(name.getAttribute('aria-invalid')).toBe('true')
    // A warning describes its control and does not mark it invalid.
    const vegetarian = form.node('/vegetarian').querySelector('[role="switch"]')!
    expect(describedBy(vegetarian)).toContain('Check the butter.')
    expect(vegetarian.hasAttribute('aria-invalid')).toBe(false)
    // A control with no issue is described by nothing.
    const servings = form.node('/servings').querySelector('input')!
    expect(servings.hasAttribute('aria-describedby')).toBe(false)
    form.unmount()
  })

  test('a required leaf the value lacks is drawn and not written', async () => {
    const { name: _, ...noName } = doc
    const form = mountForm({ modelValue: noName })
    const input = form.node('/name').querySelector('input')!
    expect(input.value).toBe('')
    expect(form.node('/name').querySelector('[role="group"]')!.getAttribute('aria-label')).toBe(
      'Dish (required)',
    )
    input.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(form.emitted).toEqual([])
    form.unmount()
  })

  test('"Other" follows a value changed from outside', async () => {
    const form = mountForm({ modelValue: doc })
    const select = () => form.node('/cuisine').querySelector('select')!
    const picked = () => select().selectedOptions[0]?.textContent
    const pickOther = async () => {
      select().value = [...select().options].find((o) => o.textContent === 'Other')!.value
      select().dispatchEvent(new Event('change'))
      await nextTick()
    }

    // Picked, then the value changes to a listed choice: the select shows it, with no box.
    await pickOther()
    expect(picked()).toBe('Other')
    form.state.modelValue = { ...doc, cuisine: 'italian' }
    await nextTick()
    expect(picked()).toBe('Italian')
    expect(form.node('/cuisine').querySelectorAll('input')).toHaveLength(0)

    // Typed in its box, a listed name stays "Other" while the person types.
    await pickOther()
    await type(form.node('/cuisine').querySelector('input')!, 'thai')
    expect(form.emitted.at(-1)).toEqual({ ...doc, cuisine: 'thai' })
    expect(picked()).toBe('Other')
    // And a listed value from outside ends it.
    form.state.modelValue = { ...doc, cuisine: 'french' }
    await nextTick()
    expect(picked()).toBe('French')
    form.unmount()
  })
  test('a list is reordered by the keyboard', async () => {
    const form = mountForm({ modelValue: doc })
    const list = form.node('/ingredients')
    const [first] = rowsOf(list)
    const down = rowButton(first!, 'down')
    expect(down.getAttribute('aria-label')).toBe('Move Ingredients 1 down')
    down.focus()
    await pressEnter(down)

    expect(form.emitted).toHaveLength(1)
    const emitted = form.emitted[0] as Doc
    const [a, b, c] = doc.ingredients
    // The two items swapped, each the same value; every other key the same value, in its place.
    expect(emitted.ingredients).toHaveLength(3)
    const items = emitted.ingredients as unknown[]
    expect(items[0]).toBe(b)
    expect(items[1]).toBe(a)
    expect(items[2]).toBe(c)
    expect(Object.keys(emitted)).toEqual(Object.keys(doc))
    for (const key of Object.keys(doc)) {
      if (key !== 'ingredients') expect(emitted[key]).toBe((doc as Doc)[key])
    }

    // The focus is on the moved row's "Move down", at its new place.
    const moved = rowsOf(form.node('/ingredients'))[1]!
    expect(document.activeElement).toBe(rowButton(moved, 'down'))
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Ingredients 2 down')
    const name = moved.querySelector<HTMLInputElement>(
      '[data-schema-pointer="/ingredients/1/name"] input',
    )
    expect(name!.value).toBe('flour')

    // Moved to the end, where "Move down" is off, the focus is on its "Move up".
    await pressEnter(rowButton(moved, 'down'))
    const last = rowsOf(form.node('/ingredients'))[2]!
    expect(rowButton(last, 'down').disabled).toBe(true)
    expect(document.activeElement).toBe(rowButton(last, 'up'))
    expect((form.emitted.at(-1) as Doc).ingredients).toEqual([b, c, a])
    form.unmount()
  })

  test('add appends the smallest item', async () => {
    const form = mountForm({ modelValue: doc })
    addOf(form.node('/ingredients')).click()
    await nextTick()
    // An ingredient's one required key, empty.
    expect(form.emitted).toEqual([{ ...doc, ingredients: [...doc.ingredients, { name: '' }] }])
    expect(rowsOf(form.node('/ingredients'))).toHaveLength(4)
    const items = (form.emitted[0] as Doc).ingredients as unknown[]
    doc.ingredients.forEach((item, i) => expect(items[i]).toBe(item))

    // An empty list says so, and keeps its key.
    const empty = mountForm({ modelValue: { ...doc, steps: [] } })
    expect(empty.node('/steps').textContent).toContain('None yet')
    addOf(empty.node('/steps')).click()
    await nextTick()
    expect(empty.emitted).toEqual([{ ...doc, steps: [{ text: '' }] }])
    rowButton(rowsOf(empty.node('/steps'))[0]!, 'remove').click()
    await nextTick()
    expect(empty.emitted.at(-1)).toEqual({ ...doc, steps: [] })
    form.unmount()
    empty.unmount()
  })

  test('remove deletes one item and keeps the rest', async () => {
    const form = mountForm({ modelValue: doc })
    const [a, , c] = doc.ingredients
    rowButton(rowsOf(form.node('/ingredients'))[1]!, 'remove').click()
    await nextTick()
    expect(form.emitted).toHaveLength(1)
    const items = (form.emitted[0] as Doc).ingredients as unknown[]
    expect(items).toHaveLength(2)
    expect(items[0]).toBe(a)
    expect(items[1]).toBe(c)
    expect(rowsOf(form.node('/ingredients'))).toHaveLength(2)
    form.unmount()
  })

  test('an unknown key survives an edit beside it', async () => {
    // `legacy` is not in the schema, and sits between two keys that are.
    const { servings, ...rest } = doc
    const start: Doc = { format: rest.format, name: rest.name, legacy: { oven: 'gas' } }
    Object.assign(start, { servings }, rest)
    const form = mountForm({ modelValue: start })
    const legacy = form.node('/legacy')
    expect(legacy.getAttribute('data-schema-kind')).toBe('json')
    expect(legacy.querySelector('[data-schema-note]')?.textContent).toBe('Not in the schema')
    expect(legacy.querySelector('textarea')!.value).toBe('{\n  "oven": "gas"\n}')
    // A key a pattern fits is drawn the same way, with no note.
    expect(form.node('/x-source~0page').querySelector('[data-schema-note]')).toBeNull()

    const input = form.node('/servings').querySelector('input')!
    await type(input, '6')
    input.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(form.emitted).toHaveLength(1)
    const emitted = form.emitted[0] as Doc
    expect(emitted.servings).toBe(6)
    expect(Object.keys(emitted)).toEqual(Object.keys(start))
    expect(emitted.legacy).toBe(start.legacy)
    form.unmount()
  })

  test('a block that does not parse reports itself to the host', async () => {
    const form = mountForm({ modelValue: doc })
    const box = () => form.node('/notes').querySelector('textarea')!
    expect(box().value).toBe(JSON.stringify(doc.notes, null, 2))

    await type(box(), '{ "from": ')
    expect(form.emitted).toEqual([])
    expect(form.unwritten).toEqual([[unparsedAt('/notes')]])
    // The text is kept, with the parser's message, which describes the box.
    expect(box().value).toBe('{ "from": ')
    const message = form.node('/notes').querySelector('[data-schema-unparsed]')!
    expect(message.textContent).toContain('this is not JSON')
    expect(box().getAttribute('aria-invalid')).toBe('true')
    expect(box().getAttribute('aria-describedby')).toBe(message.id)

    // Typed on, nothing more is sent until it parses.
    await type(box(), '{ "from": "a')
    expect(form.unwritten).toEqual([[unparsedAt('/notes')]])
    await type(box(), '{ "from": "a cousin" }')
    expect(form.unwritten).toEqual([[unparsedAt('/notes')], []])
    expect(form.emitted).toEqual([{ ...doc, notes: { from: 'a cousin' } }])
    // The text stays as typed, over the value it wrote.
    expect(box().value).toBe('{ "from": "a cousin" }')
    expect(form.node('/notes').querySelector('[data-schema-unparsed]')).toBeNull()
    form.unmount()
  })

  test('a value changed from outside ends a draft', async () => {
    const form = mountForm({ modelValue: doc })
    const box = () => form.node('/notes').querySelector('textarea')!
    await type(box(), '[1, ')
    expect(form.unwritten).toEqual([[unparsedAt('/notes')]])

    // An edit beside it is not a change to it: the draft stays.
    await type(form.node('/name').querySelector('input')!, 'Rye')
    expect(box().value).toBe('[1, ')

    // The host puts another value there, as an undo does: the block shows it.
    form.state.modelValue = { ...(form.state.modelValue as Doc), notes: 'kept' }
    await nextTick()
    expect(box().value).toBe('"kept"')
    expect(form.unwritten).toEqual([[unparsedAt('/notes')], []])
    form.unmount()
  })

  test('a map refuses a key that is there', async () => {
    const form = mountForm({ modelValue: doc })
    const [, rack] = rowsOf(form.node('/labels'))
    const name = rack!.querySelector<HTMLInputElement>('[data-schema-map-name] input')!
    // Said as it is typed, and not written when the box is left.
    await type(name, 'season')
    const refused = rack!.querySelector('[data-schema-name-refused]')!
    expect(refused.textContent?.trim()).toBe('This name is used')
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(name.getAttribute('aria-describedby')).toBe(refused.id)
    await leave(name)
    expect(form.emitted).toEqual([])
    expect(name.value).toBe('season')

    // A name no key has is written, and the refusal goes.
    await type(name, 'shelf')
    expect(rack!.querySelector('[data-schema-name-refused]')).toBeNull()
    expect(form.emitted).toEqual([])
    await leave(name)
    expect(form.emitted).toEqual([{ ...doc, labels: { season: 'winter', shelf: 'middle' } }])
    form.unmount()
  })

  test('a refused map name is listed until it is reverted, its row is removed or the map is gone', async () => {
    const form = mountForm({ modelValue: doc })
    const nameOf = (row: HTMLElement) =>
      row.querySelector<HTMLInputElement>('[data-schema-map-name] input')!
    const [, rack] = rowsOf(form.node('/labels'))
    const name = nameOf(rack!)
    // Another key's name, then none: the map shows a name it does not write.
    await type(name, 'season')
    await leave(name)
    await type(name, '')
    await leave(name)
    expect(form.unwritten).toEqual([[heldAt('/labels')]])
    expect(form.emitted).toEqual([])
    // The row's own name back: nothing held.
    await type(name, 'oven/rack')
    expect(form.unwritten).toEqual([[heldAt('/labels')], []])
    // A free name, written when the box is left.
    await type(name, 'shelf')
    await leave(name)
    expect(form.unwritten).toEqual([[heldAt('/labels')], []])
    expect(form.emitted).toEqual([{ ...doc, labels: { season: 'winter', shelf: 'middle' } }])

    // A row removed while it holds a refused name lets go of it.
    const [season] = rowsOf(form.node('/labels'))
    await type(nameOf(season!), '')
    expect(form.unwritten.at(-1)).toEqual([heldAt('/labels')])
    season!.querySelector<HTMLButtonElement>(':scope > [data-schema-row-remove]')!.click()
    await nextTick()
    expect(form.unwritten.at(-1)).toEqual([])
    // So does a map that is no longer drawn.
    await type(nameOf(rowsOf(form.node('/labels'))[0]!), '')
    expect(form.unwritten.at(-1)).toEqual([heldAt('/labels')])
    form.state.modelValue = { ...(form.state.modelValue as Doc), labels: [] }
    await nextTick()
    expect(form.node('/labels').querySelector('[data-schema-map]')).toBeNull()
    expect(form.unwritten.at(-1)).toEqual([])
    form.unmount()
  })

  test("renaming a map's key keeps its place", async () => {
    const form = mountForm({ modelValue: doc })
    const [season] = rowsOf(form.node('/labels'))
    const name = season!.querySelector<HTMLInputElement>('[data-schema-map-name] input')!
    await type(name, 'time of year')
    await leave(name)
    expect(form.emitted).toHaveLength(1)
    const emitted = form.emitted[0] as Doc
    expect(Object.keys(emitted.labels as Doc)).toEqual(['time of year', 'oven/rack'])
    expect(emitted.labels).toEqual({ 'time of year': 'winter', 'oven/rack': 'middle' })
    expect(Object.keys(emitted)).toEqual(Object.keys(doc))
    // The row is the same row, so the name being typed keeps the focus.
    expect(rowsOf(form.node('/labels'))[0]).toBe(season)
    form.unmount()
  })

  test('a map adds a key once it is named', async () => {
    const form = mountForm({ modelValue: doc })
    addOf(form.node('/labels')).click()
    await nextTick()
    await nextTick()
    expect(form.emitted).toEqual([])
    const added = rowsOf(form.node('/labels'))[2]!
    const name = added.querySelector<HTMLInputElement>('[data-schema-map-name] input')!
    expect(document.activeElement).toBe(name)

    await type(name, 'season')
    await leave(name)
    expect(form.emitted).toEqual([])
    await type(name, 'crust')
    await leave(name)
    expect(form.emitted).toEqual([{ ...doc, labels: { ...doc.labels, crust: '' } }])
    expect(name.value).toBe('crust')
    expect(rowsOf(form.node('/labels'))[2]).toBe(added)
    form.unmount()
  })

  test('a refused map name that is free again is held until Enter writes it', async () => {
    const form = mountForm({ modelValue: doc })
    const [season, rack] = rowsOf(form.node('/labels'))
    const name = rack!.querySelector<HTMLInputElement>('[data-schema-map-name] input')!
    await type(name, 'season')
    await leave(name)
    season!.querySelector<HTMLButtonElement>(':scope > [data-schema-row-remove]')!.click()
    await nextTick()
    // The box shows a name the document does not have, so the form says it holds it.
    expect(form.emitted).toEqual([{ ...doc, labels: { 'oven/rack': 'middle' } }])
    expect(name.value).toBe('season')
    expect(form.unwritten.at(-1)).toEqual([heldAt('/labels')])
    expect(rack!.querySelector('[data-schema-name-refused]')!.textContent).toContain('Press Enter')

    name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229 }))
    expect(form.emitted).toHaveLength(1)
    name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await nextTick()
    expect(form.emitted.at(-1)).toEqual({ ...doc, labels: { season: 'middle' } })
    expect(form.unwritten.at(-1)).toEqual([])
    expect(rack!.querySelector('[data-schema-name-refused]')).toBeNull()
    form.unmount()
  })

  test.each([
    ['as it is', false],
    ['in a ref', true],
  ])('a moved row and a named one keep their place in a document held %s', async (_, inRef) => {
    const form = mountForm({
      schema: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            items: { type: 'object', properties: { say: { type: 'string' } } },
          },
          labels: { type: 'object', additionalProperties: { type: 'string' } },
        },
      },
      modelValue: { steps: [{ say: 'one' }, { say: 'two' }], labels: { a: '1' } },
      inRef,
    })
    const folds = () =>
      rowsOf(form.node('/steps')).map((row) =>
        row.querySelector('[data-schema-fold]')!.getAttribute('aria-expanded'),
      )
    const [first] = rowsOf(form.node('/steps'))
    first!.querySelector<HTMLElement>('[data-schema-fold]')!.click()
    await nextTick()
    const [was, other] = folds()
    expect(was).not.toBe(other)
    rowButton(first!, 'down').click()
    await nextTick()
    expect(rowsOf(form.node('/steps'))[1]).toBe(first)
    expect(folds()).toEqual([other, was])

    addOf(form.node('/labels')).click()
    await nextTick()
    await nextTick()
    const name = document.activeElement as HTMLInputElement
    await type(name, 'b')
    await leave(name)
    expect(document.activeElement).toBe(name)
    expect(name.isConnected).toBe(true)
    form.unmount()
  })

  test('text with a line break is edited in a box of several lines', async () => {
    const form = mountForm({
      schema: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          open: { anyOf: [{ enum: ['a'] }, { type: 'string' }] },
        },
      },
      modelValue: { text: 'one\ntwo', open: 'x\ny' },
      issues: [{ path: '/text', severity: 'error', message: 'No.' }],
    })
    const box = form.node('/text').querySelector('textarea')!
    expect(box.getAttribute('aria-label')).toBe('Text')
    expect(box.getAttribute('aria-invalid')).toBe('true')
    expect(box.getAttribute('aria-describedby')).toBeTruthy()
    await type(box, 'one\ntwo!')
    expect(form.emitted.at(-1)).toEqual({ text: 'one\ntwo!', open: 'x\ny' })
    // Its last break deleted, the box stays.
    await type(box, 'one')
    expect(form.node('/text').querySelector('textarea')).toBe(box)

    const other = form.node('/open').querySelector('textarea')!
    await type(other, 'x\nyz')
    expect(form.emitted.at(-1)).toEqual({ text: 'one', open: 'x\nyz' })

    form.state.readonly = true
    await nextTick()
    expect(box.disabled).toBe(true)
    form.unmount()
  })

  test('a property of any value is added by its chip, and one of none has no chip', async () => {
    const form = mountForm({
      schema: {
        type: 'object',
        properties: { any: true, never: false },
      } as unknown as DsSchema,
      modelValue: {},
    })
    expect(chip(form.node(''), 'never')).toBeUndefined()
    chip(form.node(''), 'any').click()
    await nextTick()
    expect(form.emitted).toEqual([{ any: {} }])
    form.unmount()
  })

  test('the choice of a variant is invalid while its tag has an error', async () => {
    const oven = (severity: 'error' | 'warning'): DsSchemaIssue[] => [
      { path: '/type', severity, message: 'No.' },
    ]
    const variant = (tag: string) => ({
      type: 'object',
      properties: { type: { const: tag } },
      required: ['type'],
    })
    const form = mountForm({
      schema: { anyOf: [variant('a'), variant('b')] },
      modelValue: { type: 'a' },
      issues: oven('error'),
    })
    const choice = () => form.host.querySelector('[data-schema-variant]')!
    expect(choice().getAttribute('aria-invalid')).toBe('true')
    form.state.issues = oven('warning')
    await nextTick()
    expect(choice().getAttribute('aria-invalid')).toBeNull()
    form.unmount()
  })

  test('a default of no text is said in words', () => {
    const form = mountForm({
      schema: { type: 'object', properties: { s: { type: 'string', default: '' } } },
      modelValue: { s: 'x' },
    })
    expect(form.host.textContent).toContain('Default: empty')
    form.unmount()
  })

  test('rawReadonly makes raw blocks read-only and nothing else', async () => {
    const form = mountForm({ modelValue: doc, rawReadonly: true })
    // No raw block takes text: each is the same JSON, as text.
    expect(form.host.querySelectorAll('textarea')).toHaveLength(0)
    expect(form.node('/notes').querySelector('[data-schema-json]')!.textContent).toBe(
      JSON.stringify(doc.notes, null, 2),
    )
    expect(form.node('/x-source~0page').querySelector('[data-schema-json]')!.textContent).toBe('12')
    // Nor is a key the schema does not name removed there.
    expect(form.node('/x-source~0page').querySelector('[data-schema-remove]')).toBeNull()

    // A scalar beside it takes an edit, and a list still adds.
    await type(form.node('/name').querySelector('input')!, 'Rye')
    expect(form.emitted).toEqual([{ ...doc, name: 'Rye' }])
    expect(addOf(form.node('/steps'))).toBeDefined()

    // Turned on while a block holds a draft, the draft ends.
    const typing = mountForm({ modelValue: doc })
    await type(typing.node('/notes').querySelector('textarea')!, '{')
    typing.state.rawReadonly = true
    await nextTick()
    expect(typing.unwritten).toEqual([[unparsedAt('/notes')], []])
    form.unmount()
    typing.unmount()
  })
  test('the focus stays in a list or a map after "Remove"', async () => {
    const form = mountForm({ modelValue: doc })
    const ingredients = () => rowsOf(form.node('/ingredients'))

    // The row now at that place.
    rowButton(ingredients()[1]!, 'remove').click()
    await nextTick()
    await nextTick()
    expect(document.activeElement).toBe(rowButton(ingredients()[1]!, 'remove'))
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Remove Ingredients 2')
    // The last row: the row before it.
    rowButton(ingredients()[1]!, 'remove').click()
    await nextTick()
    await nextTick()
    expect(document.activeElement).toBe(rowButton(ingredients()[0]!, 'remove'))
    // The only row: "Add".
    rowButton(ingredients()[0]!, 'remove').click()
    await nextTick()
    await nextTick()
    expect(document.activeElement).toBe(addOf(form.node('/ingredients')))

    // A map's row: the row now at that place.
    const [season] = rowsOf(form.node('/labels'))
    season!.querySelector<HTMLButtonElement>(':scope > [data-schema-remove]')!.click()
    await nextTick()
    await nextTick()
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Remove oven/rack')
    form.unmount()
  })

  test('a name that is an array index goes where JS puts it, and its row with it', async () => {
    const form = mountForm({ modelValue: doc })
    const rows = () =>
      rowsOf(form.node('/labels')).map((row) => [
        row.querySelector<HTMLInputElement>('[data-schema-map-name] input')!.value,
        row.querySelector<HTMLInputElement>(':scope > [data-schema-pointer] input')!.value,
      ])
    const [, rack] = rowsOf(form.node('/labels'))
    const name = rack!.querySelector<HTMLInputElement>('[data-schema-map-name] input')!
    await type(name, '8080')
    await leave(name)
    // JS orders a key that is an array index first: the row goes with it, its value beside it.
    expect(Object.keys((form.emitted.at(-1) as Doc).labels as Doc)).toEqual(['8080', 'season'])
    expect(rows()).toEqual([
      ['8080', 'middle'],
      ['season', 'winter'],
    ])
    expect(rowsOf(form.node('/labels'))[0]).toBe(rack)

    // Added, such a name goes first too, not last.
    addOf(form.node('/labels')).click()
    await nextTick()
    const added = rowsOf(form.node('/labels'))[2]!
    const addedName = added.querySelector<HTMLInputElement>('[data-schema-map-name] input')!
    await type(addedName, '443')
    await leave(addedName)
    expect(Object.keys((form.emitted.at(-1) as Doc).labels as Doc)).toEqual([
      '443',
      '8080',
      'season',
    ])
    expect(rows()).toEqual([
      ['443', ''],
      ['8080', 'middle'],
      ['season', 'winter'],
    ])
    expect(rowsOf(form.node('/labels'))[0]).toBe(added)
    form.unmount()
  })

  test('text that parses to the same value writes nothing', async () => {
    const form = mountForm({ modelValue: doc })
    const box = form.node('/notes').querySelector('textarea')!
    await type(box, `${box.value} `)
    expect(form.emitted).toEqual([])
    expect(form.unwritten).toEqual([])
    form.unmount()
  })

  test('changing a variant and changing back gives the first value', async () => {
    // Every union of the sample document, with a tag and without.
    for (const pointer of [
      '/serve',
      '/yield',
      '/heat',
      '/if_missing',
      '/ingredients/0/source',
      '/ingredients/1/source',
      '/steps/1/days',
    ]) {
      const form = mountForm({ modelValue: doc })
      const first = variantOf(form.node(pointer)).value
      const other = first === '0' ? 1 : 0
      await pickVariant(form.node(pointer), other)
      expect(form.emitted, pointer).toHaveLength(1)
      expect(schemaFormGet(form.emitted[0], pointer), pointer).not.toEqual(
        schemaFormGet(doc, pointer),
      )
      await pickVariant(form.node(pointer), Number(first))
      expect(form.emitted, pointer).toHaveLength(2)
      expect(JSON.stringify(form.emitted[1]), pointer).toBe(JSON.stringify(doc))
      form.unmount()
    }
  })

  test('a variant follows the value changed from outside', async () => {
    const form = mountForm({ modelValue: doc })
    expect(form.node('/heat/temperature')).not.toBeNull()

    form.state.modelValue = {
      ...doc,
      heat: { type: 'stove', level: 'high' },
      serve: '2026-11-03T08:00:00Z',
    }
    await nextTick()
    expect(chosen(form.node('/heat'))).toBe('Stove')
    expect(form.node('/heat/temperature')).toBeNull()
    expect(form.node('/heat/level').getAttribute('data-schema-kind')).toBe('enum')
    expect(chosen(form.node('/serve'))).toBe('Timestamp')
    expect(form.node('/serve').querySelector('input')!.value).toBe('2026-11-03T08:00:00Z')
    expect(form.node('/serve/date')).toBeNull()
    expect(form.emitted).toEqual([])
    form.unmount()
  })

  test('a changed variant keeps the keys both have and fills the required ones', async () => {
    const stove = { type: 'stove', level: 'low', 'x-by': 'me' }
    const form = mountForm({ modelValue: { ...doc, heat: stove } })
    await pickVariant(form.node('/heat'), 0)
    // `level` is the stove's only: it leaves. `x-by` both know; `temperature` is required.
    expect(JSON.stringify((form.emitted[0] as Doc).heat)).toBe(
      JSON.stringify({ type: 'oven', 'x-by': 'me', temperature: 0 }),
    )
    expect(form.node('/heat/temperature').querySelector('input')!.value).toBe('0')
    form.unmount()
  })

  test("a union with no tag is told by the value's type, then its keys", async () => {
    const form = mountForm({ modelValue: doc })
    // A string,
    expect(chosen(form.node('/ingredients/1/source'))).toBe('Text')
    expect(form.node('/ingredients/1/source').querySelector('input')!.value).toBe('tap')
    // and two objects told by their required keys.
    expect(chosen(form.node('/ingredients/0/source'))).toBe('Shop')
    expect(form.node('/ingredients/0/source/shop')).not.toBeNull()
    expect(chosen(form.node('/ingredients/2/source'))).toBe('Garden')
    expect(form.node('/ingredients/2/source/garden')).not.toBeNull()
    // A list, a word, and a type that is a list of types.
    expect(chosen(form.node('/steps/1/substeps/0/days'))).toBe('List')
    expect(form.node('/steps/1/substeps/0/days/1').getAttribute('data-schema-kind')).toBe('enum')
    expect(chosen(form.node('/steps/1/days'))).toBe('Weekends')
    expect(chosen(form.node('/yield'))).toBe('Text')
    expect(chosen(form.node('/serve'))).toBe('Date, time, time zone')

    // A shape picked for the first time holds its smallest value.
    await pickVariant(form.node('/ingredients/1/source'), 2)
    expect(schemaFormGet(form.emitted[0], '/ingredients/1/source')).toEqual({ garden: '' })
    form.unmount()
  })

  test('a variant the schema does not know is kept', async () => {
    const grill = { type: 'grill', temperature: 300 }
    const form = mountForm({ modelValue: { ...doc, heat: grill } })
    const heat = form.node('/heat')
    expect(variantOf(heat).value).toBe('')
    expect(heat.querySelector('[data-schema-note]')!.textContent).toBe('Not in the schema')
    expect(heat.querySelector('textarea')!.value).toBe(JSON.stringify(grill, null, 2))

    await type(form.node('/name').querySelector('input')!, 'Rye')
    expect((form.emitted[0] as Doc).heat).toBe(grill)
    form.unmount()
  })

  test('a tag is drawn once, as the variant choice', () => {
    const form = mountForm({ modelValue: doc })
    for (const [pointer, label] of [
      ['/heat/type', 'Type (required)'],
      ['/if_missing/action', 'Action (required)'],
    ] as const) {
      const nodes = form.host.querySelectorAll(`[data-schema-pointer="${pointer}"]`)
      expect(nodes).toHaveLength(1)
      expect(nodes[0]!.getAttribute('data-schema-kind')).toBe('enum')
      const select = nodes[0]!.querySelector('select[data-schema-variant]')!
      expect(select.getAttribute('aria-label')).toBe(label)
    }
    expect(chosen(form.node('/heat'))).toBe('Oven')
    expect(chosen(form.node('/if_missing'))).toBe('Substitute')
    // The shape choice of a union with no tag is named by the union.
    expect(variantOf(form.node('/serve')).getAttribute('aria-label')).toBe('Kind of Serve')
    form.unmount()
  })

  test('a field registered for a leaf replaces the control', async () => {
    const form = mountForm({
      modelValue: doc,
      fields: [{ match: { format: 'date-time' }, component: TextField }],
      issues: [{ path: '/created', severity: 'error', message: 'Too early.' }],
    })
    const created = form.node('/created')
    expect(created.getAttribute('data-schema-kind')).toBe('field')
    const box = created.querySelector<HTMLInputElement>('[data-test-field]')!
    expect(box.getAttribute('data-test-field')).toBe('/created')
    expect(box.value).toBe(doc.created)
    expect(box.getAttribute('data-test-issues')).toBe('Too early.')
    // The generated control is not drawn; the field's "Remove" is.
    expect(created.querySelectorAll('input')).toHaveLength(1)
    expect(removeOf(created, 'Created')).not.toBeNull()
    expect(form.host.querySelectorAll('[data-schema-pointer="/created"]')).toHaveLength(1)

    await type(box, '2026-12-01T09:00:00Z')
    expect(form.emitted).toEqual([schemaFormSet(doc, '/created', '2026-12-01T09:00:00Z')])
    form.unmount()
  })

  test('a field registered for a part is shown with All fields under it', async () => {
    const form = mountForm({
      modelValue: doc,
      fields: [{ match: { pointer: '/heat' }, component: OvenField }],
    })
    const heat = form.node('/heat')
    expect(heat.getAttribute('data-schema-kind')).toBe('field')
    const all = heat.querySelector<HTMLButtonElement>('[data-schema-all-fields]')!
    expect(all.getAttribute('aria-expanded')).toBe('false')
    expect(all.getAttribute('aria-label')).toBe('All fields of Heat')
    // Folded, the generated controls are there, every one of them.
    expect(form.node('/heat/temperature').querySelector('input')!.value).toBe('230')
    expect(form.node('/heat/type')).not.toBeNull()

    heat.querySelector<HTMLButtonElement>('[data-test-field]')!.click()
    await nextTick()
    expect(form.emitted).toEqual([schemaFormSet(doc, '/heat/temperature', 200)])
    all.click()
    await nextTick()
    expect(all.getAttribute('aria-expanded')).toBe('true')
    form.unmount()
  })

  test('a field that does not accept the value gives the generated controls', async () => {
    const form = mountForm({
      modelValue: { ...doc, heat: { type: 'stove' } },
      fields: [{ match: { pointer: '/heat' }, component: OvenField, accepts: isOven }],
    })
    expect(form.node('/heat').getAttribute('data-schema-kind')).toBe('tagged-union')
    expect(form.host.querySelector('[data-test-field]')).toBeNull()
    expect(form.host.querySelector('[data-schema-all-fields]')).toBeNull()

    // Once the value is one it accepts, the field is drawn.
    form.state.modelValue = doc
    await nextTick()
    expect(form.node('/heat').getAttribute('data-schema-kind')).toBe('field')
    form.unmount()
  })

  test('a registered field in a readonly form gets readonly and writes nothing', async () => {
    const form = mountForm({
      modelValue: doc,
      readonly: true,
      fields: [{ match: { format: 'date-time' }, component: TextField }],
    })
    const box = form.node('/created').querySelector<HTMLInputElement>('[data-test-field]')!
    expect(box.getAttribute('data-test-readonly')).toBe('true')
    await type(box, '2026-12-01T09:00:00Z')
    expect(form.emitted).toEqual([])
    form.unmount()
  })

  test('changing a variant and back, when accepts flips between them, gives the first value', async () => {
    const form = mountForm({
      modelValue: doc,
      fields: [{ match: { pointer: '/heat' }, component: OvenField, accepts: isOven }],
    })
    expect(form.node('/heat').getAttribute('data-schema-kind')).toBe('field')
    // Stove, from the generated union under "All fields": the field no longer accepts it.
    await pickVariant(form.node('/heat'), 1)
    expect(form.node('/heat').getAttribute('data-schema-kind')).toBe('tagged-union')
    // Oven again, from the union drawn in the field's place.
    await pickVariant(form.node('/heat'), 0)
    expect(form.emitted).toHaveLength(2)
    expect(JSON.stringify(form.emitted[1])).toBe(JSON.stringify(doc))
    expect(form.node('/heat').getAttribute('data-schema-kind')).toBe('field')
    form.unmount()
  })

  test('All fields opens when it holds an error', () => {
    const fields = [{ match: { pointer: '/heat' }, component: OvenField }]
    const open = (issues: DsSchemaIssue[]) => {
      const form = mountForm({ modelValue: doc, fields, issues })
      const all = form.node('/heat').querySelector('[data-schema-all-fields]')!
      const expanded = all.getAttribute('aria-expanded')
      form.unmount()
      return expanded
    }
    expect(open([{ path: '/heat/temperature', severity: 'error', message: 'Too hot.' }])).toBe(
      'true',
    )
    expect(open([{ path: '/heat/temperature', severity: 'warning', message: 'Hot.' }])).toBe(
      'false',
    )
    // An error at the part itself is the field's to show.
    expect(open([{ path: '/heat', severity: 'error', message: 'No heat.' }])).toBe('false')
  })

  test('a folded section keeps its nodes in the DOM', () => {
    const form = mountForm({
      modelValue: withProof({ minutes: 50 }),
      fields: [{ match: { pointer: '/steps' }, component: OvenField }],
    })
    const proof = form.node('/proof')
    expect(proof.querySelector('[data-schema-fold]')!.getAttribute('aria-expanded')).toBe('false')
    expect(form.node('/proof/minutes').querySelector('input')!.value).toBe('50')
    const all = form.node('/steps').querySelector('[data-schema-all-fields]')!
    expect(all.getAttribute('aria-expanded')).toBe('false')
    expect(form.node('/steps/1/substeps/0/days/1')).not.toBeNull()
    form.unmount()
  })

  test('at below a registered part opens All fields', async () => {
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
    const form = mountForm({
      modelValue: doc,
      fields: [{ match: { pointer: '/steps' }, component: OvenField }],
      at: '/steps/1/text',
    })
    await nextTick()
    await nextTick()
    const all = form.node('/steps').querySelector('[data-schema-all-fields]')!
    expect(all.getAttribute('aria-expanded')).toBe('true')
    expect(scroll.mock.contexts.at(-1)).toBe(form.node('/steps/1/text'))

    // An item the list does not have: the generated list, not the field.
    form.state.at = '/steps/9'
    await nextTick()
    await nextTick()
    const generated = form.host.querySelector(
      '[data-schema-pointer="/steps"][data-schema-kind="list"]',
    )
    expect(scroll.mock.contexts.at(-1)).toBe(generated)
    scroll.mockRestore()
    form.unmount()
  })

  test('a registered part and its generated node share the pointer', async () => {
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
    const form = mountForm({
      modelValue: doc,
      fields: [{ match: { pointer: '/heat' }, component: OvenField }],
      at: '/heat',
    })
    await nextTick()
    await nextTick()
    const nodes = [...form.host.querySelectorAll('[data-schema-pointer="/heat"]')]
    expect(nodes.map((n) => n.getAttribute('data-schema-kind'))).toEqual(['field', 'tagged-union'])
    // `at` on the field's own pointer goes to the field, and leaves "All fields" as it was.
    expect(scroll.mock.contexts.at(-1)).toBe(nodes[0])
    const all = nodes[0]!.querySelector('[data-schema-all-fields]')!
    expect(all.getAttribute('aria-expanded')).toBe('false')
    scroll.mockRestore()
    form.unmount()
  })

  test('All fields opens when an error appears after mount', async () => {
    const form = mountForm({
      modelValue: doc,
      fields: [{ match: { pointer: '/heat' }, component: OvenField }],
    })
    const all = form.node('/heat').querySelector('[data-schema-all-fields]')!
    expect(all.getAttribute('aria-expanded')).toBe('false')
    form.state.issues = [{ path: '/heat/temperature', severity: 'error', message: 'Too hot.' }]
    await nextTick()
    expect(all.getAttribute('aria-expanded')).toBe('true')
    form.unmount()
  })

  test('a union under a key two variants share keeps no memory across them', async () => {
    const cook = (kind: string) => ({
      type: 'object',
      properties: {
        kind: { type: 'string', const: kind },
        from: { $ref: '#/definitions/Source' },
      },
      required: ['kind', 'from'],
      additionalProperties: false,
    })
    const form = mountForm({
      schema: {
        type: 'object',
        properties: { cook: { anyOf: [cook('bake'), cook('fry')] } },
        required: ['cook'],
        additionalProperties: false,
        definitions: schema.definitions,
      },
      modelValue: { cook: { kind: 'bake', from: { shop: 'mill' } } },
    })
    // A garden while baking: the union at `from` remembers the shop.
    await pickVariant(form.node('/cook/from'), 2)
    // Frying keeps `from`, which both variants have.
    await pickVariant(form.node('/cook'), 1)
    expect(form.emitted.at(-1)).toEqual({ cook: { kind: 'fry', from: { garden: '' } } })
    // A shop while frying is a new one, not the one baking had.
    await pickVariant(form.node('/cook/from'), 1)
    expect(form.emitted.at(-1)).toEqual({ cook: { kind: 'fry', from: { shop: '' } } })
    form.unmount()
  })

  test('a union below a field keeps its memory when the field gives way', async () => {
    const form = mountForm({
      modelValue: doc,
      fields: [{ match: { pointer: '/ingredients' }, component: ListField, accepts: noGarden }],
    })
    const kind = () => form.node('/ingredients').getAttribute('data-schema-kind')
    // Salt comes from a garden, which the field cannot show.
    expect(kind()).toBe('list')
    // Salt from a shop: the field is drawn.
    await pickVariant(form.node('/ingredients/2/source'), 1)
    expect(kind()).toBe('field')
    // Flour from a garden, under "All fields": the field gives way.
    await pickVariant(form.node('/ingredients/0/source'), 2)
    expect(kind()).toBe('list')
    // Flour from a shop again: its own, the mill, and the field is drawn again.
    await pickVariant(form.node('/ingredients/0/source'), 1)
    expect(ingredientsOf(form.emitted.at(-1))[0]).toEqual(doc.ingredients[0])
    expect(kind()).toBe('field')
    // Salt's garden again, remembered across both swaps: the document as it was.
    await pickVariant(form.node('/ingredients/2/source'), 2)
    expect(JSON.stringify(form.emitted.at(-1))).toBe(JSON.stringify(doc))
    expect(kind()).toBe('list')
    form.unmount()
  })

  test('a field whose accepts flips keeps the input typed in', async () => {
    // The field shows ingredients whose names have five letters at most.
    const shortNames = (value: unknown) =>
      Array.isArray(value) && value.every((item) => String((item as Doc).name).length <= 5)
    const form = mountForm({
      modelValue: doc,
      fields: [{ match: { pointer: '/ingredients' }, component: ListField, accepts: shortNames }],
    })
    const kind = () => form.node('/ingredients').getAttribute('data-schema-kind')
    expect(kind()).toBe('field')
    form.node('/ingredients').querySelector<HTMLButtonElement>('[data-schema-all-fields]')!.click()
    await nextTick()
    const foldOf = (pointer: string) =>
      form.node(pointer).querySelector<HTMLButtonElement>('[data-schema-fold]')!
    foldOf('/ingredients/0').click()
    foldOf('/ingredients/1').click()
    await nextTick()
    expect(foldOf('/ingredients/1').getAttribute('aria-expanded')).toBe('true')

    const input = form.node('/ingredients/0/name').querySelector('input')!
    input.focus()
    const holds = () => {
      expect(form.node('/ingredients/0/name').querySelector('input')).toBe(input)
      expect(input.isConnected).toBe(true)
      expect(document.activeElement).toBe(input)
      expect(foldOf('/ingredients/1').getAttribute('aria-expanded')).toBe('true')
    }
    // Six letters: the field gives way to the generated list.
    await type(input, 'flours')
    expect(kind()).toBe('list')
    holds()
    // Five again: the field comes back.
    await type(input, 'flour')
    expect(kind()).toBe('field')
    holds()
    expect(JSON.stringify(form.emitted.at(-1))).toBe(JSON.stringify(doc))
    form.unmount()

    // A field that comes while "All fields" was never opened opens it, so the box stays in view.
    const [flour, ...rest] = doc.ingredients
    const long = mountForm({
      modelValue: { ...doc, ingredients: [{ ...flour, name: 'flours' }, ...rest] },
      fields: [{ match: { pointer: '/ingredients' }, component: ListField, accepts: shortNames }],
    })
    const box = long.node('/ingredients/0/name').querySelector('input')!
    box.focus()
    await type(box, 'flour')
    const all = long.node('/ingredients').querySelector('[data-schema-all-fields]')!
    expect(all.getAttribute('aria-expanded')).toBe('true')
    expect(long.node('/ingredients/0/name').querySelector('input')).toBe(box)
    expect(document.activeElement).toBe(box)
    long.unmount()
  })

  test('a field for a leaf waits for its box to be left', async () => {
    const duration = (value: unknown) => typeof value === 'string' && /^\d+(ms|[smhd])$/.test(value)
    const form = mountForm({
      modelValue: { ...doc, name: 'abc' },
      fields: [{ match: { pointer: '/name' }, component: TextField, accepts: duration }],
    })
    const kind = () => form.node('/name').getAttribute('data-schema-kind')
    expect(kind()).toBe('string')
    const box = form.node('/name').querySelector('input')!
    box.focus()
    // `500m` is a duration the field accepts; the box being typed in stays.
    for (const text of ['5', '50', '500', '500m', '500ms']) {
      await type(box, text)
      expect(form.node('/name').querySelector('input')).toBe(box)
      expect(box.isConnected).toBe(true)
      expect(document.activeElement).toBe(box)
      expect(kind()).toBe('string')
    }
    expect(box.value).toBe('500ms')
    expect(form.emitted.at(-1)).toEqual({ ...doc, name: '500ms' })
    // The window loses the focus: `focusout` with no `relatedTarget`, and the box keeps the focus.
    box.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    await new Promise((resolve) => setTimeout(resolve))
    await nextTick()
    expect(kind()).toBe('string')
    expect(form.node('/name').querySelector('input')).toBe(box)
    // Left for a control outside the node: the field takes the box's place.
    form.node('/servings').querySelector('input')!.focus()
    await new Promise((resolve) => setTimeout(resolve))
    await nextTick()
    expect(kind()).toBe('field')
    expect(form.node('/name').querySelector('[data-test-field="/name"]')).not.toBeNull()
    form.unmount()
  })

  test("a moved row keeps its union's memory", async () => {
    const form = mountForm({ modelValue: doc })
    // Flour from a garden: its union remembers the mill.
    await pickVariant(form.node('/ingredients/0/source'), 2)
    // Flour moves below water.
    rowButton(rowsOf(form.node('/ingredients'))[0]!, 'down').click()
    await nextTick()
    // Water, in flour's place, gets a shop of its own.
    await pickVariant(form.node('/ingredients/0/source'), 1)
    expect(ingredientsOf(form.emitted.at(-1))[0]).toEqual({
      name: 'water',
      amount: 350,
      source: { shop: '' },
    })
    // Flour gets the mill back.
    await pickVariant(form.node('/ingredients/1/source'), 1)
    expect(ingredientsOf(form.emitted.at(-1))[1]).toEqual(doc.ingredients[0])
    form.unmount()

    // The same where the list is drawn again after the move: a fourth ingredient is more than the
    // field shows, so it gives way.
    const fielded = mountForm({
      modelValue: doc,
      fields: [
        {
          match: { pointer: '/ingredients' },
          component: ListField,
          accepts: (value) => Array.isArray(value) && value.length === 3,
        },
      ],
    })
    const list = () =>
      fielded.host.querySelector<HTMLElement>(
        '[data-schema-pointer="/ingredients"][data-schema-kind="list"]',
      )!
    await pickVariant(fielded.node('/ingredients/0/source'), 2)
    rowButton(rowsOf(list())[0]!, 'down').click()
    await nextTick()
    addOf(list()).click()
    await nextTick()
    expect(fielded.node('/ingredients').getAttribute('data-schema-kind')).toBe('list')
    await pickVariant(fielded.node('/ingredients/1/source'), 1)
    expect(ingredientsOf(fielded.emitted.at(-1))[1]).toEqual(doc.ingredients[0])
    await pickVariant(fielded.node('/ingredients/0/source'), 1)
    expect(ingredientsOf(fielded.emitted.at(-1))[0]).toEqual({
      name: 'water',
      amount: 350,
      source: { shop: '' },
    })
    fielded.unmount()
  })

  test("a row keeps its union's memory when a host's field adds an item", async () => {
    const form = mountForm({
      modelValue: doc,
      fields: [{ match: { pointer: '/ingredients' }, component: AddingField }],
    })
    // Flour from a garden: its union remembers the mill.
    await pickVariant(form.node('/ingredients/0/source'), 2)
    form.host.querySelector<HTMLButtonElement>('[data-test-field="/ingredients"]')!.click()
    await nextTick()
    expect(ingredientsOf(form.emitted.at(-1))).toHaveLength(4)
    // Flour, still first, gets the mill back.
    await pickVariant(form.node('/ingredients/0/source'), 1)
    expect(ingredientsOf(form.emitted.at(-1))[0]).toEqual(doc.ingredients[0])
    form.unmount()
  })

  test("a removed row's memory goes to no other row", async () => {
    const form = mountForm({ modelValue: doc })
    // Flour from a garden: its union remembers the mill.
    await pickVariant(form.node('/ingredients/0/source'), 2)
    rowButton(rowsOf(form.node('/ingredients'))[0]!, 'remove').click()
    await nextTick()
    // Water, in flour's place, and salt behind it: each gets a shop of its own.
    await pickVariant(form.node('/ingredients/0/source'), 1)
    await pickVariant(form.node('/ingredients/1/source'), 1)
    expect(ingredientsOf(form.emitted.at(-1))).toEqual([
      { name: 'water', amount: 350, source: { shop: '' } },
      { name: 'salt', amount: 10, source: { shop: '' } },
    ])
    form.unmount()
  })

  test('two writes in one task both land', async () => {
    // A field for the heat that, when the person types beside it, writes the heat back without
    // its temperature at once, in the same task as the typing.
    const DropsTemperature = defineComponent({
      props: fieldProps,
      emits: ['update:modelValue'],
      setup(props, { emit }) {
        const heard = (event: Event) => {
          if ((event.target as Element).closest('[data-schema-pointer^="/heat"]')) return
          const { temperature: _, ...rest } = props.modelValue as unknown as Doc
          emit('update:modelValue', rest)
        }
        onMounted(() => document.addEventListener('input', heard))
        onBeforeUnmount(() => document.removeEventListener('input', heard))
        return () => h('p', 'Heat')
      },
    })
    const form = mountForm({
      modelValue: doc,
      fields: [{ match: { pointer: '/heat' }, component: DropsTemperature }],
    })
    await type(form.node('/name').querySelector('input')!, 'Rye')
    expect(form.emitted).toHaveLength(2)
    expect(form.emitted[1]).toEqual({ ...doc, name: 'Rye', heat: { type: 'oven' } })
    form.unmount()
  })

  test('a field that holds is listed', async () => {
    const field = { match: { format: 'date-time' }, component: HoldingField }
    const form = mountForm({ modelValue: doc, fields: [field] })
    const box = () => form.node('/created').querySelector<HTMLInputElement>('[data-test-field]')!
    await type(box(), '?soon')
    expect(form.unwritten).toEqual([[heldAt('/created')]])
    expect(form.emitted).toEqual([])
    // Saying so again changes nothing.
    await type(box(), '?sooner')
    expect(form.unwritten).toEqual([[heldAt('/created')]])
    await type(box(), '2026-12-01T09:00:00Z')
    expect(form.unwritten).toEqual([[heldAt('/created')], []])

    // Two fields that hold are listed sorted, whichever held first.
    const two = mountForm({
      modelValue: doc,
      fields: [field, { match: { pointer: '/name' }, component: HoldingField }],
    })
    await type(two.node('/name').querySelector('input')!, '?')
    await type(two.node('/created').querySelector('input')!, '?')
    expect(two.unwritten).toEqual([[heldAt('/name')], [heldAt('/created'), heldAt('/name')]])
    two.unmount()

    // A field swapped for the generated controls while it holds leaves the list.
    const accepting = mountForm({
      modelValue: doc,
      fields: [{ ...field, accepts: (value: unknown) => value !== 'not a time' }],
    })
    await type(accepting.node('/created').querySelector('input')!, '?')
    accepting.state.modelValue = { ...doc, created: 'not a time' }
    await nextTick()
    expect(accepting.node('/created').getAttribute('data-schema-kind')).not.toBe('field')
    expect(accepting.unwritten).toEqual([[heldAt('/created')], []])
    accepting.unmount()

    // A field whose node is removed while it holds leaves the list.
    await type(box(), '?again')
    expect(form.unwritten).toEqual([[heldAt('/created')], [], [heldAt('/created')]])
    removeOf(form.node('/created'), 'Created').click()
    await nextTick()
    expect(form.node('/created')).toBeNull()
    expect(form.unwritten).toEqual([[heldAt('/created')], [], [heldAt('/created')], []])
    form.unmount()

    // A list's row that holds is listed at its new pointer when a row above goes, and as it moves.
    const tags = mountForm({
      schema: {
        type: 'object',
        properties: { tags: { type: 'array', items: { type: 'string' } } },
        additionalProperties: false,
      },
      modelValue: { tags: ['warm', 'crusty', 'sour'] },
      fields: [{ match: { pointer: '/tags/*' }, component: HoldingField }],
    })
    await type(tags.node('/tags/1').querySelector('input')!, '?')
    expect(tags.unwritten).toEqual([[heldAt('/tags/1')]])
    rowButton(rowsOf(tags.node('/tags'))[0]!, 'remove').click()
    await nextTick()
    expect(tags.unwritten).toEqual([[heldAt('/tags/1')], [heldAt('/tags/0')]])
    rowButton(rowsOf(tags.node('/tags'))[0]!, 'down').click()
    await nextTick()
    expect(tags.unwritten).toEqual([[heldAt('/tags/1')], [heldAt('/tags/0')], [heldAt('/tags/1')]])
    tags.unmount()

    // A read-only form lists none, and one made read-only while a field holds empties its list.
    const readonly = mountForm({ modelValue: doc, readonly: true, fields: [field] })
    await type(readonly.node('/created').querySelector('input')!, '?soon')
    expect(readonly.unwritten).toEqual([])
    readonly.state.readonly = false
    await nextTick()
    expect(readonly.unwritten).toEqual([[heldAt('/created')]])
    readonly.state.readonly = true
    await nextTick()
    expect(readonly.unwritten).toEqual([[heldAt('/created')], []])
    readonly.unmount()
  })

  test('input not written is one sorted list with its source', async () => {
    const holding = (pointer: string) => ({ match: { pointer }, component: HoldingField })
    const form = mountForm({ modelValue: doc, fields: [holding('/name'), holding('/created')] })
    const notes = () => form.node('/notes').querySelector('textarea')!
    await type(notes(), '{ "from": ')
    await type(form.node('/name').querySelector('input')!, '?')
    await type(form.node('/created').querySelector('input')!, '?')
    expect(form.emitted).toEqual([])
    // One list, each entry with its pointer and its source, sorted by pointer, whatever came first.
    expect(form.unwritten).toEqual([
      [unparsedAt('/notes')],
      [heldAt('/name'), unparsedAt('/notes')],
      [heldAt('/created'), heldAt('/name'), unparsedAt('/notes')],
    ])
    // The block that parses leaves it; the fields stay.
    await type(notes(), '{ "from": "a cousin" }')
    expect(form.unwritten.at(-1)).toEqual([heldAt('/created'), heldAt('/name')])
    form.unmount()
  })

  test('a read-only form lists no input not written', async () => {
    const field = { match: { pointer: '/created' }, component: HoldingField }
    const form = mountForm({ modelValue: doc, readonly: true, fields: [field] })
    await type(form.node('/created').querySelector('input')!, '?')
    expect(form.node('/notes').querySelector('textarea')).toBeNull()
    expect(form.unwritten).toEqual([])

    form.state.readonly = false
    await nextTick()
    await type(form.node('/notes').querySelector('textarea')!, '[')
    expect(form.unwritten.at(-1)).toEqual([heldAt('/created'), unparsedAt('/notes')])
    // Made read-only, the list empties at once; the block's text ends, the field still holds.
    form.state.readonly = true
    await nextTick()
    expect(form.unwritten.at(-1)).toEqual([])
    form.state.readonly = false
    await nextTick()
    expect(form.unwritten.at(-1)).toEqual([heldAt('/created')])
    form.unmount()
  })

  test('a registered field gets its label', () => {
    const labelled: DsSchema = {
      type: 'object',
      properties: {
        name: { type: 'string', title: 'Dish' },
        created: { type: 'string' },
        // A list with a title: its items are named by the title.
        tags: { type: 'array', title: 'Kitchen tags', items: { type: 'string' } },
        // A map: its values are named by their key, as spelt.
        labels: { type: 'object', additionalProperties: { type: 'string' } },
      },
      additionalProperties: false,
    }
    const value = {
      name: 'Bread',
      created: '2026-01-01',
      tags: ['warm'],
      labels: { first_season: 'winter' },
    }
    const pointers = ['/name', '/created', '/tags/0', '/labels/first_season']
    const generated = mountForm({ schema: labelled, modelValue: value })
    const shown = pointers.map((p) =>
      generated.node(p).querySelector('input')!.getAttribute('aria-label'),
    )
    generated.unmount()
    expect(shown).toEqual(['Dish', 'Created', 'Kitchen tags 1', 'first_season'])

    const form = mountForm({
      schema: labelled,
      modelValue: value,
      fields: pointers.map((pointer) => ({ match: { pointer }, component: HoldingField })),
    })
    const given = pointers.map((p) =>
      form.node(p).querySelector('[data-test-field]')!.getAttribute('data-test-label'),
    )
    expect(given).toEqual(shown)
    form.unmount()
  })

  test('a cleared number box holds', async () => {
    const form = mountForm({ modelValue: withProof({ minutes: 50 }) })
    // A number box: held while it is empty, and let go once a number is typed.
    const minutes = form.node('/proof/minutes').querySelector('input')!
    await type(minutes, '')
    expect(form.unwritten).toEqual([[heldAt('/proof/minutes')]])
    await type(minutes, '55')
    expect(form.unwritten).toEqual([[heldAt('/proof/minutes')], []])
    expect(form.emitted).toEqual([withProof({ minutes: 55 })])

    // An integer's stepper: held once the empty box is left.
    const servings = form.node('/servings').querySelector('input')!
    await type(servings, '')
    servings.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(form.unwritten.at(-1)).toEqual([heldAt('/servings')])
    await type(servings, '6')
    servings.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(form.unwritten.at(-1)).toEqual([])
    expect(form.emitted.at(-1)).toEqual({ ...withProof({ minutes: 55 }), servings: 6 })

    // A value from outside lets go of a cleared box.
    await type(minutes, '')
    expect(form.unwritten.at(-1)).toEqual([heldAt('/proof/minutes')])
    form.state.modelValue = withProof({ minutes: 40 })
    await nextTick()
    expect(form.unwritten.at(-1)).toEqual([])

    // A required number the document lacks, its box left empty: nothing to hold.
    const { servings: _, ...noServings } = doc
    const absent = mountForm({ modelValue: noServings })
    const empty = absent.node('/servings').querySelector('input')!
    await type(empty, '')
    empty.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(absent.unwritten).toEqual([])
    absent.unmount()
    form.unmount()
  })

  test('an integer left with text that is not a number holds', async () => {
    const form = mountForm({ modelValue: doc })
    const servings = form.node('/servings').querySelector('input')!
    await type(servings, 'abc')
    servings.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(form.unwritten).toEqual([[heldAt('/servings')]])
    expect(form.emitted).toEqual([])
    await type(servings, '4')
    servings.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(form.unwritten).toEqual([[heldAt('/servings')], []])
    expect(form.emitted).toEqual([{ ...doc, servings: 4 }])
    // Left as it was shown: nothing to hold.
    servings.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(form.unwritten).toEqual([[heldAt('/servings')], []])
    form.unmount()
  })

  test('a number typed as the value it has writes nothing', async () => {
    const form = mountForm({ modelValue: withProof({ minutes: 0 }) })
    const minutes = form.node('/proof/minutes').querySelector('input')!
    await type(minutes, '-0')
    await type(minutes, '0')
    expect(form.emitted).toEqual([])
    expect(form.unwritten).toEqual([])
    form.unmount()
  })

  test('an integer left with text that reads as its value holds nothing', async () => {
    const form = mountForm({ modelValue: { ...doc, servings: 5 } })
    const servings = form.node('/servings').querySelector('input')!
    for (const text of ['5.0', '05']) {
      await type(servings, text)
      servings.dispatchEvent(new Event('blur'))
      await nextTick()
      // The stepper reads it as 5 and shows it so.
      expect(servings.value).toBe('5')
    }
    expect(form.unwritten).toEqual([])
    expect(form.emitted).toEqual([])
    form.unmount()
  })

  test('a required raw block is named "(required)"', () => {
    const form = mountForm({ modelValue: doc })
    const use = form.node('/if_missing/use').querySelector('textarea')!
    expect(use.getAttribute('aria-label')).toBe('Use (required)')
    // One that is not required is named by its label alone.
    expect(form.node('/notes').querySelector('textarea')!.getAttribute('aria-label')).toBe('Notes')
    form.unmount()
  })

  test('"Other" with an empty box holds', async () => {
    const form = mountForm({ modelValue: doc })
    const select = form.node('/cuisine').querySelector('select')!
    select.value = [...select.options].find((o) => o.textContent === 'Other')!.value
    select.dispatchEvent(new Event('change'))
    await nextTick()
    // The box is empty and the document still says French.
    expect(form.unwritten).toEqual([[heldAt('/cuisine')]])
    expect(form.emitted).toEqual([])
    await type(form.node('/cuisine').querySelector('input')!, 'thai')
    expect(form.unwritten).toEqual([[heldAt('/cuisine')], []])
    expect(form.emitted).toEqual([{ ...doc, cuisine: 'thai' }])
    form.unmount()
  })

  test('a required integer is named "(required)"', () => {
    const form = mountForm({ modelValue: doc })
    const servings = form.node('/servings').querySelector('input')!
    expect(servings.getAttribute('aria-label')).toBe('Servings (required)')
    // One that is not required is named by its label alone.
    expect(form.node('/steps/0/minutes').querySelector('input')!.getAttribute('aria-label')).toBe(
      'Minutes',
    )
    form.unmount()
  })

  test('at focuses the first control of its node', async () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    const form = mountForm({ modelValue: doc, at: '/steps/1/text' })
    await nextTick()
    await nextTick()
    const text = form.node('/steps/1/text').querySelector('input')!
    expect(document.activeElement).toBe(text)
    expect(focus.mock.contexts.at(-1)).toBe(text)
    expect(focus.mock.calls.at(-1)).toEqual([{ preventScroll: true }])

    // A union: its variant choice, not the "Remove" before it.
    form.state.at = '/heat'
    await nextTick()
    await nextTick()
    expect(document.activeElement).toBe(variantOf(form.node('/heat')))
    // An object: the fold of its header.
    form.state.at = '/ingredients/0'
    await nextTick()
    await nextTick()
    expect(document.activeElement).toBe(
      form.node('/ingredients/0').querySelector('[data-schema-fold]'),
    )
    focus.mockRestore()
    form.unmount()
  })

  test('an enum that is not a list, an empty anyOf and a true branch draw without throwing', () => {
    const loose: DsSchema = {
      type: 'object',
      properties: {
        word: { type: 'string', enum: 'x' },
        anything: { anyOf: [] },
        either: { anyOf: [{ type: 'string' }, true] },
      },
      required: ['word', 'anything', 'either'],
    }
    const form = mountForm({ schema: loose, modelValue: { word: 'w', anything: 3, either: 4 } })
    expect(form.node('/word').getAttribute('data-schema-kind')).toBe('string')
    expect(form.node('/word').querySelector('input')!.value).toBe('w')
    expect(form.node('/anything').getAttribute('data-schema-kind')).toBe('json')
    expect(form.node('/either').getAttribute('data-schema-kind')).toBe('union')
    expect(chosen(form.node('/either'))).toBe('Any JSON')
    form.unmount()
  })

  test('a_string_where_a_number_is_expected_is_shown_raw', async () => {
    const timed: DsSchema = {
      type: 'object',
      properties: { timeout: { type: 'number' }, name: { type: 'string' } },
    }
    const form = mountForm({ schema: timed, modelValue: { timeout: '30s', name: 'a' } })
    const node = form.node('/timeout')
    const raw = node.querySelector<HTMLTextAreaElement>('textarea[data-schema-raw]')!
    expect(raw.value).toBe('"30s"')
    expect(node.querySelector('[data-schema-note]')?.textContent).toBe('This value is not a number')
    expect(node.querySelector('input')).toBeNull()
    // Nothing is written, so a Save of the document keeps "30s".
    expect(form.emitted).toEqual([])
    expect(form.state.modelValue).toEqual({ timeout: '30s', name: 'a' })
    // The block holds what is typed: text that parses is written as it is.
    await type(raw, '"45s"')
    expect(form.emitted).toEqual([{ timeout: '45s', name: 'a' }])
    // A number is written, and while the focus is in the node the block stays.
    raw.focus()
    await type(raw, '30')
    expect(form.emitted.at(-1)).toEqual({ timeout: 30, name: 'a' })
    expect(form.node('/timeout').querySelector('textarea')).toBe(raw)
    expect(form.node('/timeout').querySelector('[data-schema-note]')).toBeNull()
    form.node('/name').querySelector('input')!.focus()
    await new Promise((resolve) => setTimeout(resolve))
    await nextTick()
    expect(form.node('/timeout').querySelector('textarea')).toBeNull()
    expect(form.node('/timeout').querySelector('input')!.value).toBe('30')
    form.unmount()
  })

  test("a click on a waiting leaf's Remove lands where a click focuses no button", async () => {
    const duration = (value: unknown) => typeof value === 'string' && /^\d+(ms|[smhd])$/.test(value)
    const named: DsSchema = { type: 'object', properties: { name: { type: 'string' } } }
    const form = mountForm({
      schema: named,
      modelValue: { name: 'abc' },
      fields: [{ match: { pointer: '/name' }, component: TextField, accepts: duration }],
    })
    const box = form.node('/name').querySelector('input')!
    box.focus()
    await type(box, '5m')
    expect(form.node('/name').getAttribute('data-schema-kind')).toBe('string')
    // As in Safari: the press on "Remove" does not focus it, and the box loses the focus to
    // nothing, with no `relatedTarget`. The field would swap in on the next task.
    const remove = removeOf(form.node('/name'), 'Name')
    remove.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    box.blur()
    await new Promise((resolve) => setTimeout(resolve))
    await nextTick()
    // The press is let go on "Remove", and its click follows in the same task.
    remove.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    remove.click()
    await nextTick()
    expect(form.emitted.at(-1)).toEqual({})
    form.unmount()
  })

  test('a map key renamed to a number keeps the focus at its new place', async () => {
    const form = mountForm({ modelValue: doc })
    const [, rack] = rowsOf(form.node('/labels'))
    const name = rack!.querySelector<HTMLInputElement>('[data-schema-map-name] input')!
    name.focus()
    await type(name, '2')
    await leave(name)
    await nextTick()
    expect(Object.keys((form.emitted.at(-1) as Doc).labels as Doc)).toEqual(['2', 'season'])
    const [moved] = rowsOf(form.node('/labels'))
    expect(moved).toBe(rack)
    expect(document.activeElement).toBe(
      moved!.querySelector<HTMLInputElement>('[data-schema-map-name] input'),
    )
    form.unmount()
  })

  test("a union's own issues are drawn after its choice", () => {
    const heat: DsSchema = {
      type: 'object',
      properties: { heat: { anyOf: [{ const: 'low' }, { const: 'high' }] } },
      required: ['heat'],
    }
    const issues: DsSchemaIssue[] = [{ path: '/heat', severity: 'error', message: 'Too low.' }]
    const form = mountForm({ schema: heat, modelValue: { heat: 'low' }, issues })
    const union = form.node('/heat')
    const choice = union.querySelector('[data-schema-variant]')!
    const issue = union.querySelector('[data-schema-issue]')!
    expect(issue.textContent).toContain('Too low.')
    expect(choice.compareDocumentPosition(issue) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    form.unmount()
  })
})
