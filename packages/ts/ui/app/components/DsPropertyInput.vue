<script setup lang="ts">
// @experimental
// `DsPropertyInput` — the widget for one property value, chosen by kind. Text,
// number and date are compact monospace fields, a checkbox is a switch, a
// date and time is `DsDateTimeInput`, a list is `DsTagInput` pills, and YAML is
// a monospace text area. Used inside `DsPropertyEditor` only; its styles
// (`.ds-pe-field`) live there.
//
// The model is the draft, not the stored value: number text stays text until
// a save parses it, and a date and time is the ISO instant `DsDateTimeInput`
// works in. `DsPropertyEditor` writes it back in the note's own form.
//
// `commit` fires when an edit is final on its own (a toggle, a pill added, a
// field left). An at-rest widget writes on it; an open edit ignores it.
//
// `unreadable` fires with `true` when a date and time is left with text that
// reads as no time, and with `false` once it reads again or the field is
// removed. The draft does not hold that text, so a save must wait.
//
// `suggestions` complete a list's items, and a text value through a native
// `datalist`.
//
// Consumes: DsDateTimeInput, DsTagInput, USwitch, propertyKind.
import { computed, useId } from 'vue'

import DsDateTimeInput from './DsDateTimeInput.vue'
import DsTagInput from './DsTagInput.vue'
import type { DsPropertyKind } from '../utils/propertyKind'

const props = withDefaults(
  defineProps<{
    kind: DsPropertyKind
    /** Accessible name, e.g. "Value of status". */
    label: string
    /** IANA zone a date and time is read in. */
    timezone?: string
    /** Completions for a list's items or a text value. */
    suggestions?: string[]
    readonly?: boolean
    invalid?: boolean
    describedby?: string
  }>(),
  {
    timezone: 'UTC',
    suggestions: () => [],
    readonly: false,
    invalid: false,
    describedby: undefined,
  },
)

const model = defineModel<unknown>({ required: true })
const emit = defineEmits<{ commit: []; unreadable: [unreadable: boolean] }>()

const id = useId()
const text = computed({
  get: () => (typeof model.value === 'string' ? model.value : ''),
  set: (v: string) => (model.value = v),
})
const list = computed({
  get: () => (Array.isArray(model.value) ? (model.value as string[]) : []),
  set: (v: string[]) => {
    model.value = v
    emit('commit')
  },
})
const checked = computed({
  get: () => model.value === true,
  set: (v: boolean) => {
    model.value = v
    emit('commit')
  },
})
const when = computed({
  get: () => (typeof model.value === 'string' && model.value ? model.value : null),
  set: (v: string | null) => {
    model.value = v ?? ''
    emit('commit')
  },
})

const field = computed(() => ({
  'aria-label': props.label,
  'aria-invalid': props.invalid ? ('true' as const) : undefined,
  'aria-describedby': props.describedby,
  readonly: props.readonly,
  autocomplete: 'off',
  spellcheck: false,
  'data-property-focus': '',
}))
</script>

<template>
  <div class="ds-pe-input" data-property-input :data-kind="kind">
    <template v-if="kind === 'text'">
      <input
        v-model="text"
        type="text"
        class="ds-pe-field"
        v-bind="field"
        :list="suggestions.length ? `${id}-suggestions` : undefined"
        @change="emit('commit')"
      />
      <datalist v-if="suggestions.length" :id="`${id}-suggestions`">
        <option v-for="(s, i) in suggestions" :key="i" :value="s" />
      </datalist>
    </template>
    <input
      v-else-if="kind === 'number'"
      v-model="text"
      type="text"
      inputmode="decimal"
      class="ds-pe-field ds-pe-field--num"
      v-bind="field"
      @change="emit('commit')"
    />
    <input
      v-else-if="kind === 'date'"
      v-model="text"
      type="date"
      class="ds-pe-field ds-pe-field--date"
      v-bind="field"
      @change="emit('commit')"
    />
    <span v-else-if="kind === 'checkbox'" class="ds-pe-switch">
      <USwitch
        v-model="checked"
        size="xs"
        :aria-label="label"
        :aria-invalid="field['aria-invalid']"
        :aria-describedby="describedby"
        :disabled="readonly"
        data-property-focus
      />
      <span class="ds-pe-switch__text">{{ checked ? 'Yes' : 'No' }}</span>
    </span>
    <DsDateTimeInput
      v-else-if="kind === 'datetime'"
      v-model="when"
      :label="label"
      :timezone="timezone"
      :describedby="describedby"
      :invalid="invalid"
      :disabled="readonly"
      data-property-focus
      @unreadable="emit('unreadable', $event)"
    />
    <DsTagInput
      v-else-if="kind === 'list'"
      v-model="list"
      :label="label"
      :describedby="describedby"
      :invalid="invalid"
      :suggestions="suggestions"
      :max-tag-length="512"
      normalize="none"
      placeholder="Add…"
      :disabled="readonly"
      data-property-focus
    />
    <textarea v-else v-model="text" class="ds-pe-field ds-pe-field--text" rows="5" v-bind="field" />
  </div>
</template>
