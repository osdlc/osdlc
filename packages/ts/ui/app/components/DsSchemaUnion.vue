<script setup lang="ts">
// @experimental
// `DsSchemaUnion` — a union of `DsSchemaForm`, with a tag (`tagged-union`) or without (`union`): a
// choice of its branches, then the chosen branch. The branch drawn is `schemaFormVariant` of the
// value, read again on every change and kept nowhere else, so a value changed from outside redraws
// it and writes nothing.
//
// With a tag, the choice is the tag itself, drawn once at the tag's pointer as a node of kind
// `enum`, each variant named by its tag's value in words; the variant's object follows, flat, with
// the tag left out. A value of no variant the schema has shows its tag's value in the choice and
// the whole value as a raw block noted "Not in the schema", kept as it is.
//
// With no tag, the choice is "Kind", each shape named by `schemaFormShapeLabel`; the shape's
// control follows at the union's own pointer (a node drawn `bare`), an object flat, and a `const`
// with nothing more to fill. A value of no shape is a raw block.
//
// Picking a branch writes `schemaFormVariantChange`, or the value the branch had when the person
// left it: each branch's last value is remembered by the form at the union's memory path while
// the form is mounted, so picking another and the first again gives the first value back, even
// where a host's field gave way between the two. A branch is drawn at a memory path of its own
// (`schemaFormMemoryBranch`) and keyed by its variant, so each variant's fields are nodes of their
// own: a union under a key two variants share does not carry its memory from one to the other.
//
// The union's own issues, at its pointer when its branch draws none, are its section's, drawn after
// the branch; those at its tag are under the choice.
//
// Consumes: DsFieldRow, DsSchemaIssues, DsSchemaNode, DsSchemaObject, DsSchemaSection, DsSelect,
// schemaForm, `--ds-*` tokens.
import { computed, inject, useId } from 'vue'

import DsFieldRow from './DsFieldRow.vue'
import DsSchemaIssues from './DsSchemaIssues.vue'
import DsSchemaNode from './DsSchemaNode.vue'
import DsSchemaObject from './DsSchemaObject.vue'
import DsSchemaSection from './DsSchemaSection.vue'
import DsSelect from './DsSelect.vue'
import {
  DS_SCHEMA_FORM,
  schemaFormBranches,
  schemaFormIsObject,
  schemaFormJoin,
  schemaFormKind,
  schemaFormLabel,
  schemaFormPropertyOf,
  schemaFormResolve,
  schemaFormShapeLabel,
  schemaFormTag,
  schemaFormText,
  schemaFormVariant,
  schemaFormVariantChange,
  schemaFormVariantLabel,
  type DsSchema,
} from '../utils/schemaForm'
import { schemaFormMemoryBranch } from '../utils/schemaForm/internal'

const props = defineProps<{
  /** The union's schema, its `$ref` already followed. */
  schema: DsSchema
  value: unknown
  pointer: string
  label: string
  required?: boolean
  /** An optional field that is set: shows "Remove", which emits `remove`. */
  removable?: boolean
  /** Where the form keeps each branch's value as the person left it (`schemaFormMemoryRow`). */
  memoryPath: string
}>()

const emit = defineEmits<{ remove: [] }>()

const form = inject(DS_SCHEMA_FORM)!

const tag = computed(() => schemaFormTag(form.root, props.schema))
const branches = computed(() => schemaFormBranches(form.root, props.schema))
const variant = computed(() => schemaFormVariant(form.root, props.schema, props.value))
const branch = computed(() =>
  variant.value === undefined ? undefined : branches.value[variant.value],
)
const resolved = computed(() => branch.value && schemaFormResolve(form.root, branch.value))
const branchPath = computed(() =>
  variant.value === undefined
    ? props.memoryPath
    : schemaFormMemoryBranch(props.memoryPath, variant.value),
)

/** The schema a branch gives its tag, `$ref` followed. */
function tagSchemaOf(b: DsSchema): DsSchema {
  const held =
    tag.value === undefined
      ? undefined
      : schemaFormPropertyOf(schemaFormResolve(form.root, b), tag.value)
  return held ? schemaFormResolve(form.root, held) : {}
}

const items = computed(() =>
  branches.value.map((b, index) => ({
    label:
      tag.value === undefined
        ? schemaFormShapeLabel(form.root, b)
        : schemaFormVariantLabel(tagSchemaOf(b).const),
    value: String(index),
  })),
)

const picked = computed(() => (variant.value === undefined ? undefined : String(variant.value)))

/**
 * What the choice shows while the value is no branch: the value's tag as it is, else "Choose…".
 */
const placeholder = computed(() => {
  const key = tag.value
  if (key === undefined || !schemaFormIsObject(props.value) || !Object.hasOwn(props.value, key)) {
    return 'Choose…'
  }
  return schemaFormText(props.value[key])
})

const tagPointer = computed(() =>
  tag.value === undefined ? undefined : schemaFormJoin(props.pointer, tag.value),
)
const choiceLabel = computed(() => {
  if (tag.value === undefined || !branches.value[0]) return 'Kind'
  return schemaFormLabel(tagSchemaOf(branches.value[0]), tag.value)
})

function pick(item: unknown): void {
  const to = Number(item)
  if (!Number.isInteger(to) || to < 0 || to >= branches.value.length || to === variant.value) {
    return
  }
  const memory = form.unionMemory(props.memoryPath)
  if (variant.value !== undefined) memory.set(variant.value, props.value)
  const next = memory.has(to)
    ? memory.get(to)
    : schemaFormVariantChange(form.root, props.schema, props.value, to)
  form.set(props.pointer, next)
}

/** How the chosen branch is drawn under the choice. */
const body = computed<'object' | 'const' | 'node' | 'raw'>(() => {
  const r = resolved.value
  if (!branch.value || !r) return 'raw'
  if (schemaFormKind(form.root, branch.value) === 'object' && schemaFormIsObject(props.value))
    return 'object'
  return 'const' in r ? 'const' : 'node'
})

/** The issues the union draws itself: at its pointer when its branch draws none, and at its tag. */
const issues = computed(() => (body.value === 'const' ? form.issuesShownAt(props.pointer) : []))
const tagIssues = computed(() =>
  tagPointer.value === undefined ? [] : form.issuesShownAt(tagPointer.value),
)
const tagInvalid = computed(() => tagIssues.value.some((issue) => issue.severity === 'error'))
const tagIssuesId = useId()
</script>

<template>
  <DsSchemaSection
    :schema="schema"
    :label="label"
    :required="required"
    :removable="removable"
    spaced
    :issues="issues"
    issues-last
    data-schema-union
    @remove="emit('remove')"
  >
    <div
      class="flex min-w-0 flex-col gap-1"
      :data-schema-pointer="tagPointer"
      :data-schema-kind="tagPointer === undefined ? undefined : 'enum'"
    >
      <DsFieldRow :label="choiceLabel" :required="tagPointer !== undefined">
        <DsSelect
          class="min-w-0"
          :aria-label="tagPointer === undefined ? `Kind of ${label}` : `${choiceLabel} (required)`"
          :aria-describedby="tagIssues.length ? tagIssuesId : undefined"
          :aria-invalid="tagInvalid ? 'true' : undefined"
          :items="items"
          :model-value="picked"
          :placeholder="placeholder"
          :disabled="form.readonly"
          data-schema-variant
          @update:model-value="pick"
        />
      </DsFieldRow>
      <DsSchemaIssues :id="tagIssuesId" :issues="tagIssues" />
    </div>
    <DsSchemaObject
      v-if="body === 'object'"
      :key="variant"
      flat
      :schema="resolved!"
      :value="value as Record<string, unknown>"
      :pointer="pointer"
      :memory-path="branchPath"
      :label="label"
      :omit="tag"
    />
    <DsSchemaNode
      v-else-if="body === 'node'"
      :key="variant"
      bare
      :schema="branch!"
      :value="value"
      :pointer="pointer"
      :memory-path="branchPath"
      :label="label"
    />
    <DsSchemaNode
      v-else-if="body === 'raw'"
      bare
      :schema="{}"
      :value="value"
      :pointer="pointer"
      :memory-path="branchPath"
      :label="label"
      :note="tag === undefined ? undefined : 'Not in the schema'"
    />
  </DsSchemaSection>
</template>
