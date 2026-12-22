/**
 * `useSchemaHostField` in a host's field mounted alone: the attributes its controls get from the
 * issues and from what it holds, and `update:held` as it holds and lets go.
 */
import { describe, expect, test } from 'vitest'
import { defineComponent, h, nextTick, reactive, ref } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import { useSchemaHostField } from '../../app/composables/useSchemaHostField'
import type { DsSchemaFieldProps, DsSchemaIssue } from '../../app/utils/schemaForm'

const typed = ref<string>()

const Field = defineComponent({
  props: ['modelValue', 'schema', 'pointer', 'label', 'issues', 'readonly'],
  emits: ['update:modelValue', 'update:held'],
  setup(props, { emit }) {
    const { issuesId, heldId, controlAttrs } = useSchemaHostField(
      props as unknown as DsSchemaFieldProps,
      emit,
      { held: () => typed.value !== undefined },
    )
    return () =>
      h('div', [
        h('input', { ...controlAttrs.value }),
        h('p', { 'data-ids': `${issuesId} ${heldId}` }),
      ])
  },
})

describe('useSchemaHostField', () => {
  test('describes the controls by the issues and the held message, and emits update:held', async () => {
    typed.value = undefined
    const held: boolean[] = []
    const props = reactive({
      modelValue: '30s',
      schema: {},
      pointer: '/timeout',
      label: 'Timeout',
      issues: [] as DsSchemaIssue[],
      readonly: false,
      'onUpdate:held': (holds: boolean) => held.push(holds),
    })
    const mounted = mountComponent(Field, props)
    const input = mounted.host.querySelector('input')!
    const [issuesId, heldId] = mounted.host.querySelector('p')!.dataset.ids!.split(' ')
    expect(issuesId).not.toBe(heldId)
    expect(input.hasAttribute('aria-describedby')).toBe(false)
    expect(input.hasAttribute('aria-invalid')).toBe(false)

    props.issues = [{ path: '/timeout', severity: 'warning', message: 'Long.' }]
    await nextTick()
    expect(input.getAttribute('aria-describedby')).toBe(issuesId)
    expect(input.hasAttribute('aria-invalid')).toBe(false)

    typed.value = 'x'
    await nextTick()
    expect(input.getAttribute('aria-describedby')).toBe(`${issuesId} ${heldId}`)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(held).toEqual([true])

    typed.value = undefined
    props.issues = [{ path: '/timeout', severity: 'error', message: 'Too long.' }]
    await nextTick()
    expect(input.getAttribute('aria-describedby')).toBe(issuesId)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(held).toEqual([true, false])
    mounted.unmount()
  })
})
