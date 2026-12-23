/**
 * `schemaFormRoundTrip` on the sample recipe, which the form round-trips, and on small documents
 * whose host fields misbehave on purpose: what the report says of each.
 */
import { describe, expect, test, vi } from 'vitest'
import {
  defineComponent,
  h,
  nextTick,
  onBeforeUnmount,
  onMounted,
  resolveComponent,
  type Component,
  type PropType,
} from 'vue'

import { schemaFormSampleDocument, schemaFormSampleSchema } from '../setup/schemaFormSample'
import type { DsSchema, DsSchemaIssue } from '../../app/utils/schemaForm'
import { schemaFormRoundTrip } from '../../src/testing/schemaFormRoundTrip'

const fieldProps = {
  modelValue: { type: null as unknown as PropType<unknown>, default: undefined },
  schema: { type: Object, default: undefined },
  pointer: { type: String, default: '' },
  issues: { type: Array as PropType<readonly DsSchemaIssue[]>, default: () => [] },
  readonly: Boolean,
}

/** A document of a name and a part with two keys. */
const named: DsSchema = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    part: {
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'string' } },
      required: ['a', 'b'],
      additionalProperties: false,
    },
  },
  required: ['name', 'part'],
  additionalProperties: false,
}
const namedDocument = { name: 'Bread', part: { a: 'one', b: 'two' } }

/** A name and a count, nothing else. */
const counted: DsSchema = {
  type: 'object',
  properties: { name: { type: 'string' }, servings: { type: 'integer' } },
  required: ['name', 'servings'],
  additionalProperties: false,
}
const countedDocument = { name: 'Bread', servings: 8 }

/** A text box, as a host registers one by name. */
const HostBox = defineComponent({
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue'],
  setup:
    (props, { emit }) =>
    () =>
      h('input', {
        value: props.modelValue,
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value),
      }),
})

/** A host's field for a leaf that draws `HostBox` by name, as a Nuxt app resolves it. */
const ByName = defineComponent({
  props: fieldProps,
  emits: ['update:modelValue'],
  setup:
    (props, { emit }) =>
    () =>
      h(resolveComponent('HostBox') as Component, {
        modelValue: props.modelValue,
        'onUpdate:modelValue': (value: unknown) => emit('update:modelValue', value),
      }),
})

/** Console warnings, silenced, for the suites that make Vue warn. */
function quietWarnings() {
  return vi.spyOn(console, 'warn').mockImplementation(() => {})
}

describe('schemaFormRoundTrip', () => {
  test('the sample document passes', async () => {
    const report = await schemaFormRoundTrip(schemaFormSampleSchema, schemaFormSampleDocument)
    expect(report.unchanged).toBe(true)
    expect(report.undrawn).toEqual([])
    expect(report.leaked).toEqual([])
    expect(report.variants).toEqual([
      { pointer: '/heat', restored: true },
      { pointer: '/if_missing', restored: true },
    ])
    // `format` is a `const` that is not a tag: a choice of one option. The tags, `/heat/type`
    // and `/if_missing/action`, are not edited as leaves.
    expect(report.inert).toEqual(['/format'])
    expect(report.fields).toEqual([])
  }, 30_000)

  test('a form that drops a key is reported', async () => {
    // A field for the part that, when a leaf beside it is typed in, writes the part back without
    // `b` a tick later.
    const DropsB = defineComponent({
      props: fieldProps,
      emits: ['update:modelValue'],
      setup(props, { emit }) {
        const heard = (event: Event) => {
          const at =
            (event.target as Element)
              .closest('[data-schema-pointer]')
              ?.getAttribute('data-schema-pointer') ?? ''
          if (at === props.pointer || at.startsWith(`${props.pointer}/`)) return
          void nextTick(() => {
            const { b: _, ...rest } = props.modelValue as unknown as Record<string, unknown>
            emit('update:modelValue', rest)
          })
        }
        onMounted(() => document.addEventListener('input', heard))
        onBeforeUnmount(() => document.removeEventListener('input', heard))
        return () => h('p', 'The part')
      },
    })
    const report = await schemaFormRoundTrip(named, namedDocument, {
      fields: [{ match: { pointer: '/part' }, component: DropsB }],
    })
    expect(report.fields).toEqual([{ pointer: '/part', kept: false }])
    expect(report.leaked).toEqual([{ edited: '/name', changed: ['/part/b'] }])
    // The part's own leaves are driven through the generated nodes under "All fields".
    expect(report.inert).toEqual([])
    expect(report.unchanged).toBe(true)
  })

  test('a leaf with no control it can drive is inert', async () => {
    const AsText = defineComponent({
      props: fieldProps,
      setup: (props) => () => h('span', String(props.modelValue)),
    })
    const report = await schemaFormRoundTrip(
      { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
      { name: 'Bread' },
      { fields: [{ match: { pointer: '/name' }, component: AsText }] },
    )
    expect(report).toEqual({
      unchanged: true,
      undrawn: [],
      leaked: [],
      inert: ['/name'],
      fields: [{ pointer: '/name', kept: true }],
      variants: [],
    })
  })

  test('a leaf written as another JSON type is inert', async () => {
    // A number field whose box writes what is typed, as text.
    const AsTyped = defineComponent({
      props: fieldProps,
      emits: ['update:modelValue'],
      setup:
        (props, { emit }) =>
        () =>
          h('input', {
            value: String(props.modelValue),
            onInput: (event: Event) =>
              emit('update:modelValue', (event.target as HTMLInputElement).value),
          }),
    })
    const report = await schemaFormRoundTrip(counted, countedDocument, {
      fields: [{ match: { pointer: '/servings' }, component: AsTyped }],
    })
    expect(report.inert).toEqual(['/servings'])
    expect(report.leaked).toEqual([])
  })

  test('a component passed by name is drawn and edited', async () => {
    const fields = [{ match: { pointer: '/name' }, component: ByName }]
    const report = await schemaFormRoundTrip(counted, countedDocument, {
      fields,
      components: { HostBox },
    })
    expect(report.inert).toEqual([])
    expect(report.leaked).toEqual([])
    expect(report.fields).toEqual([{ pointer: '/name', kept: true }])

    // Without it, the name does not resolve and the leaf has nothing to drive.
    const warn = quietWarnings()
    const unresolved = await schemaFormRoundTrip(counted, countedDocument, { fields })
    expect(unresolved.inert).toEqual(['/name'])
    warn.mockRestore()
  })

  test("a host's component wins over a stub of the same name", async () => {
    // A text box that takes nothing typed: the stub's would write it.
    const Frozen = defineComponent({
      props: { modelValue: { type: [String, Number], default: '' } },
      setup: (props) => () => h('input', { value: props.modelValue }),
    })
    const warn = quietWarnings()
    const report = await schemaFormRoundTrip(counted, countedDocument, {
      components: { UInput: Frozen },
    })
    // The name is a `UInput`; the integer is a stepper with its own box.
    expect(report.inert).toEqual(['/name'])
    expect(warn.mock.calls.flat().join('\n')).not.toMatch(/already been registered/)
    warn.mockRestore()
  })

  test('text with a line break is edited, and no component is left unresolved', async () => {
    const warn = quietWarnings()
    const trip = await schemaFormRoundTrip(named, {
      name: 'Rye\nbread',
      part: { a: 'one', b: 'two' },
    })
    expect(trip.inert).toEqual([])
    expect(trip.leaked).toEqual([])
    expect(warn.mock.calls.filter(([text]) => String(text).includes('resolve'))).toEqual([])
    warn.mockRestore()
  })
})
