<script setup lang="ts">
// @experimental
// `DsSchemaScalar` — one leaf of `DsSchemaForm`: text, a number, a switch, a choice, or an open
// choice with "Other". Text that holds a line break gets a box of several lines, which it keeps
// while the leaf is mounted: a one-line box drops the breaks. It shows the value it is given and
// emits `set` with the next one; the form writes it at the node's pointer. A box that is cleared
// emits nothing for a number and `''` for text: only "Remove" (`remove`) deletes a key. A `default`
// is shown as a hint, never written.
//
// It is drawn for a value of its schema's `type`, or none: `DsSchemaNode` draws a text, number or
// switch leaf whose value is of another type as a raw block. A choice shows a value of no option
// in its placeholder.
//
// Where its box shows something other than the value, it emits `held` with `true` until the two
// agree again, and the form lists the leaf as one that holds: a number box cleared while the
// document has a value there, an integer's box left with text that reads as no number, and
// "Other" picked with an empty box while the document has a value there.
//
// Text, numbers and choices sit in a `DsFieldRow`, a switch in a `DsSettingRow`, as those rows say.
// An `integer` is a `DsNumberStepper` counting by 1, its "Remove" still at the row's end; any other
// number a `DsInput` of type `number`.
// A choice's items are the enum's indexes as text, so a value of any JSON type, `''` included,
// can be an option.
//
// Consumes: DsFieldRow, DsIconButton, DsInput, DsNumberStepper, DsSelect, DsSettingRow, USwitch,
// UTextarea, schemaForm, `--ds-*` tokens.
import { computed, ref, watch } from 'vue'

import DsFieldRow from './DsFieldRow.vue'
import DsIconButton from './DsIconButton.vue'
import DsInput from './DsInput.vue'
import DsNumberStepper from './DsNumberStepper.vue'
import DsSelect from './DsSelect.vue'
import DsSettingRow from './DsSettingRow.vue'
import {
  schemaFormDescription,
  schemaFormResolve,
  schemaFormSameJson,
  schemaFormText,
  schemaFormVariantLabel,
  type DsSchema,
  type DsSchemaLeafKind,
} from '../utils/schemaForm'

const props = defineProps<{
  /** The whole schema, which a `$ref` in an open choice's branches points into. */
  root: DsSchema
  /** This leaf's schema, its `$ref` already followed. */
  schema: DsSchema
  kind: DsSchemaLeafKind
  value: unknown
  label: string
  required?: boolean
  /** Shows "Remove", which emits `remove`. */
  removable?: boolean
  disabled?: boolean
  /** The id of the issues drawn under this leaf, which describe its control. */
  describedBy?: string
  /** An issue of severity `error` is drawn under this leaf. */
  invalid?: boolean
}>()

const emit = defineEmits<{ set: [next: unknown]; held: [holds: boolean]; remove: [] }>()

/** The item that stands for "Other" in an open choice. No index reads as it. */
const OTHER = 'other'

const description = computed(() => schemaFormDescription(props.schema))

const defaultHint = computed(() => {
  if (!('default' in props.schema)) return undefined
  const value = props.schema.default
  if (typeof value === 'boolean') return `Default: ${value ? 'on' : 'off'}`
  return `Default: ${value === '' ? 'empty' : schemaFormText(value)}`
})

/** The closed set of values: an enum's, a `const`'s one, or the `enum` branch of an open choice. */
const choices = computed<unknown[]>(() => {
  if (props.kind === 'open-enum') {
    const branches = Array.isArray(props.schema.anyOf) ? props.schema.anyOf : []
    for (const branch of branches) {
      const resolved = schemaFormResolve(props.root, branch as DsSchema)
      if (Array.isArray(resolved.enum)) return resolved.enum
    }
    return []
  }
  if (Array.isArray(props.schema.enum)) return props.schema.enum
  return 'const' in props.schema ? [props.schema.const] : []
})

const chosen = computed(() =>
  choices.value.findIndex((choice) => schemaFormSameJson(choice, props.value)),
)

/** "Other" was picked by the person, before anything was typed in its box. */
const otherPicked = ref(false)

const isOther = computed(
  () =>
    props.kind === 'open-enum' &&
    (otherPicked.value || (props.value !== undefined && chosen.value < 0)),
)

const items = computed(() => {
  const list = choices.value.map((choice, index) => ({
    label: schemaFormVariantLabel(choice),
    value: String(index),
  }))
  return props.kind === 'open-enum' ? [...list, { label: 'Other', value: OTHER }] : list
})

const picked = computed(() => {
  if (isOther.value) return OTHER
  return chosen.value < 0 ? undefined : String(chosen.value)
})

/** A closed choice whose value is none of its options shows the value as the placeholder. */
const placeholder = computed(() =>
  props.value === undefined || props.kind === 'open-enum' ? 'Choose…' : schemaFormText(props.value),
)

/** What the box under "Other" shows: empty when picked, else a value the list does not have. */
const otherText = ref('')

// A value that is not what was typed came from outside: the select follows it, not the pick.
watch(
  () => props.value,
  (value) => {
    if (value !== otherText.value) otherPicked.value = false
    if (typeof value === 'string' && chosen.value < 0) otherText.value = value
  },
  { immediate: true },
)

function pick(item: unknown): void {
  if (item === OTHER) {
    otherPicked.value = true
    otherText.value = ''
    return
  }
  const choice = choices.value[Number(item)]
  if (choice === undefined) return
  otherPicked.value = false
  emit('set', choice)
}

function typeOther(next: unknown): void {
  otherText.value = String(next ?? '')
  emit('set', otherText.value)
}

/** A string's box. */
const text = computed(() => (typeof props.value === 'string' ? props.value : ''))

/**
 * The text has held a line break since the leaf was mounted. It stays so once the last break is
 * deleted, so the box does not change while it is typed in.
 */
const multiline = ref(false)
watch(
  () => props.value,
  (value) => {
    if (typeof value === 'string' && /[\r\n]/.test(value)) multiline.value = true
  },
  { immediate: true },
)
/** How tall a box of several lines is, by the text it shows. */
const rowsOf = (shown: string) => Math.min(Math.max(shown.split('\n').length, 2), 12)

/** A number box was cleared, and nothing has been written since. */
const cleared = ref(false)
/** An integer's box was left with text it cannot read, which it keeps and does not write. */
const strayText = ref(false)
watch(
  () => props.value,
  () => {
    cleared.value = false
    strayText.value = false
  },
)

/** A number typed in a `DsInput`: what the box emits is text or a number, `''` when cleared. */
function setNumber(next: unknown): void {
  const n = typeof next === 'string' && next.trim() !== '' ? Number(next) : next
  setCount(typeof n === 'number' && Number.isFinite(n) ? n : null)
}

/** A number, or `null` for a box that holds none, which is not written. A number equal to the
 *  value, `-0` for `0` included, is not written either. */
function setCount(n: number | null): void {
  cleared.value = n === null && props.value !== undefined
  strayText.value = false
  if (n !== null && n !== props.value) emit('set', n)
}

const isInteger = computed(() => props.schema.type === 'integer')
const numberValue = computed(() => (typeof props.value === 'number' ? props.value : null))

const holds = computed(
  () =>
    cleared.value ||
    strayText.value ||
    (otherPicked.value && props.value !== undefined && props.value !== otherText.value),
)
watch(holds, (next) => emit('held', next))

/** The control's name: its row's label, as the row's group says it. */
const controlName = computed(() => (props.required ? `${props.label} (required)` : props.label))

/** What ties the control to the issues under it. */
const controlAttrs = computed(() => ({
  'aria-describedby': props.describedBy,
  'aria-invalid': props.invalid ? 'true' : undefined,
}))
</script>

<template>
  <!-- The row pads itself for a divided section; `-mx-4` lines it up with the fields above. -->
  <!-- DsSettingRow has no required mark; the switch's name carries it, as DsFieldRow's group does. -->
  <DsSettingRow
    v-if="kind === 'boolean'"
    class="-mx-4"
    :label="label"
    :description="description"
    :disabled="disabled"
  >
    <div class="flex items-center gap-1">
      <USwitch
        v-bind="controlAttrs"
        :aria-label="controlName"
        :model-value="value === true"
        :disabled="disabled"
        @update:model-value="emit('set', $event === true)"
      />
      <DsIconButton
        v-if="removable"
        icon="i-lucide-x"
        size="xs"
        :ariaLabel="`Remove ${label}`"
        data-schema-remove
        @click="emit('remove')"
      />
    </div>
  </DsSettingRow>
  <DsFieldRow v-else :label="label" :required="required" :description="description">
    <div class="flex items-center gap-1">
      <DsNumberStepper
        v-if="kind === 'number' && isInteger"
        class="mr-auto w-28"
        canonical="count"
        v-bind="controlAttrs"
        :label="controlName"
        :model-value="numberValue"
        :disabled="disabled"
        @update:model-value="setCount"
        @unreadable="strayText = $event"
      />
      <DsInput
        v-else-if="kind === 'number'"
        class="min-w-0 flex-1"
        type="number"
        v-bind="controlAttrs"
        :aria-label="controlName"
        :model-value="numberValue ?? ''"
        :disabled="disabled"
        @update:model-value="setNumber"
      />
      <DsSelect
        v-else-if="kind === 'enum' || kind === 'open-enum'"
        class="min-w-0 flex-1"
        v-bind="controlAttrs"
        :aria-label="controlName"
        :items="items"
        :model-value="picked"
        :placeholder="placeholder"
        :disabled="disabled"
        @update:model-value="pick"
      />
      <UTextarea
        v-else-if="multiline"
        class="min-w-0 flex-1"
        v-bind="controlAttrs"
        size="xs"
        :aria-label="controlName"
        :model-value="text"
        :rows="rowsOf(text)"
        :disabled="disabled"
        @update:model-value="emit('set', String($event ?? ''))"
      />
      <DsInput
        v-else
        class="min-w-0 flex-1"
        v-bind="controlAttrs"
        :aria-label="controlName"
        :model-value="text"
        :disabled="disabled"
        @update:model-value="emit('set', String($event ?? ''))"
      />
      <DsIconButton
        v-if="removable"
        icon="i-lucide-x"
        size="xs"
        :ariaLabel="`Remove ${label}`"
        data-schema-remove
        @click="emit('remove')"
      />
    </div>
    <UTextarea
      v-if="isOther && multiline"
      v-bind="controlAttrs"
      size="xs"
      :model-value="otherText"
      :rows="rowsOf(otherText)"
      :aria-label="`${label}, other`"
      :disabled="disabled"
      @update:model-value="typeOther"
    />
    <DsInput
      v-else-if="isOther"
      v-bind="controlAttrs"
      :model-value="otherText"
      :aria-label="`${label}, other`"
      :disabled="disabled"
      @update:model-value="typeOther"
    />
  </DsFieldRow>
  <!-- After the row, so the hint follows the help text. -->
  <p v-if="defaultHint" class="m-0 text-xs text-(--ds-text-muted)">
    {{ defaultHint }}
  </p>
</template>
