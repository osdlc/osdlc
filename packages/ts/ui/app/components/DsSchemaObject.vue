<script setup lang="ts">
// @experimental
// `DsSchemaObject` — an object of `DsSchemaForm`: its required fields, then the optional ones that
// are set, then the keys its `properties` do not name, then "Not set:" with a chip per absent
// field. A chip adds the field as `schemaFormEmpty` of its schema; "Remove" on an optional field
// deletes the key. Nothing is written as `null` or as a default.
//
// A key `properties` does not name is kept and drawn as a raw JSON block, with "Remove". Unless a
// `patternProperties` pattern fits it (`x-…`), it carries the note "Not in the schema"; whether it
// is an error is the host's engine's to say.
//
// A nested object is a section that folds (`DsSchemaSection`). It opens when it holds an issue of
// severity `error`, when the form's `at` is on it or below it, and when the form made it (`base`
// has no object there); else it is as the person left it. Folded, its nodes stay in the DOM.
//
// Consumes: DsChipChoice, DsSchemaNode, DsSchemaSection, schemaForm, `--ds-*` tokens.
import { computed, inject, ref, watch } from 'vue'

import DsChipChoice from './DsChipChoice.vue'
import DsSchemaNode from './DsSchemaNode.vue'
import DsSchemaSection from './DsSchemaSection.vue'
import {
  DS_SCHEMA_FORM,
  schemaFormEmpty,
  schemaFormGet,
  schemaFormIsObject,
  schemaFormIssuesUnder,
  schemaFormJoin,
  schemaFormLabel,
  schemaFormResolve,
  schemaFormUnder,
  schemaObjectDraws,
  schemaObjectKnows,
  type DsSchema,
} from '../utils/schemaForm'

const props = defineProps<{
  /** The object's schema, its `$ref` already followed. */
  schema: DsSchema
  value: Record<string, unknown>
  pointer: string
  /** Where the form keeps what is remembered below it (`schemaFormMemoryRow`). */
  memoryPath: string
  label: string
  required?: boolean
  /** An optional field that is set: shows "Remove", which emits `remove`. */
  removable?: boolean
  /** Drawn as the root is, with no header and no fold: a union's branch, under the union's header. */
  flat?: boolean
  /** A key left out, drawn elsewhere: a tagged union's tag, drawn once as the variant choice. */
  omit?: string
}>()

const emit = defineEmits<{ remove: [] }>()

const form = inject(DS_SCHEMA_FORM)!

const isRoot = computed(() => props.pointer === '')
/** No header, no fold and no border: the root, or a branch drawn flat. */
const bare = computed(() => isRoot.value || props.flat)
const properties = computed<Record<string, unknown>>(() => {
  const all = schemaFormIsObject(props.schema.properties) ? props.schema.properties : {}
  if (props.omit === undefined || !Object.hasOwn(all, props.omit)) return all
  const { [props.omit]: _, ...rest } = all
  return rest
})
const requiredKeys = computed(
  () => new Set(Array.isArray(props.schema.required) ? props.schema.required.map(String) : []),
)

const pointerOf = (key: string) => schemaFormJoin(props.pointer, key)

interface Field {
  key: string
  pointer: string
  schema: DsSchema
  label: string
  required: boolean
  removable: boolean
  note: string | undefined
}

function fieldOf(key: string): Field {
  const property = Object.hasOwn(properties.value, key) ? properties.value[key] : undefined
  const named = schemaFormIsObject(property)
  const required = requiredKeys.value.has(key)
  return {
    key,
    pointer: pointerOf(key),
    // A key `properties` does not name is a raw block, whatever a pattern says of its value.
    schema: named ? property : {},
    label: named ? schemaFormLabel(schemaFormResolve(form.root, property), key) : key,
    required,
    removable: !required && !form.readonly,
    note: schemaObjectKnows(props.schema, key) ? undefined : 'Not in the schema',
  }
}

const drawn = computed<Field[]>(() => {
  const keys = Object.keys(properties.value)
  const draws = (key: string) => schemaObjectDraws(form.root, props.schema, props.value, key)
  return [
    ...keys.filter((key) => requiredKeys.value.has(key) && draws(key)),
    ...keys.filter((key) => !requiredKeys.value.has(key) && draws(key)),
    ...Object.keys(props.value).filter(
      (key) => !Object.hasOwn(properties.value, key) && key !== props.omit,
    ),
  ].map(fieldOf)
})

const notSet = computed(() =>
  Object.keys(properties.value)
    // A property whose schema is `false` allows no value to add.
    .filter(
      (key) =>
        properties.value[key] !== false &&
        !schemaObjectDraws(form.root, props.schema, props.value, key),
    )
    .map((key) => ({ value: key, label: fieldOf(key).label })),
)

function add(key: unknown): void {
  if (typeof key !== 'string' || !Object.hasOwn(properties.value, key)) return
  form.set(pointerOf(key), schemaFormEmpty(form.root, fieldOf(key).schema))
}

const issues = computed(() => form.issuesShownAt(props.pointer))

const holdsError = computed(() =>
  schemaFormIssuesUnder(form.issues, props.pointer).some((issue) => issue.severity === 'error'),
)
const onTheWay = () => form.at !== undefined && schemaFormUnder(form.at, props.pointer)

const open = ref(
  holdsError.value || onTheWay() || !schemaFormIsObject(schemaFormGet(form.base, props.pointer)),
)
watch(holdsError, (holds) => {
  if (holds) open.value = true
})
watch(
  () => form.at,
  () => {
    if (onTheWay()) open.value = true
  },
)
</script>

<template>
  <DsSchemaSection
    v-model:open="open"
    :schema="schema"
    :label="label"
    :required="required"
    :removable="removable"
    :issues="issues"
    spaced
    :foldable="!bare"
    :bare="bare"
    @remove="emit('remove')"
  >
    <DsSchemaNode
      v-for="field in drawn"
      :key="field.key"
      :schema="field.schema"
      :value="value[field.key]"
      :pointer="field.pointer"
      :memory-path="schemaFormJoin(memoryPath, field.key)"
      :label="field.label"
      :required="field.required"
      :removable="field.removable"
      :note="field.note"
    />
    <div v-if="notSet.length" class="flex flex-wrap items-center gap-2">
      <span class="text-xs text-(--ds-text-secondary)">Not set:</span>
      <span v-if="form.readonly" class="text-xs text-(--ds-text-secondary)">
        {{ notSet.map((field) => field.label).join(', ') }}
      </span>
      <DsChipChoice
        v-else
        :options="notSet"
        :label="isRoot ? 'Not set' : `Not set in ${label}`"
        :model-value="null"
        size="xs"
        @update:model-value="add"
      />
    </div>
  </DsSchemaSection>
</template>
