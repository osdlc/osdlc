<script setup lang="ts">
// @experimental
// `DsSchemaNode` — one node of `DsSchemaForm`. It asks `schemaFormKind` and draws the control for
// that kind; it is the only place a kind is turned into a component. A `json` node, a key the
// object's `properties` do not name (whose schema is `{}`), an object, list or map whose value is
// not one, and a text, number or switch leaf whose value is not of its schema's `type`
// (`schemaFormMistyped`, the block's note), is a raw JSON block (`DsSchemaRaw`). A union
// (`tagged-union`, `union`) is a `DsSchemaUnion`.
//
// A host's field (`schemaFormFieldAt`) is drawn first. For a leaf it replaces the control, with
// "Remove" beside it. A leaf's field that starts to accept the value while the focus is in the
// node waits: the generated box, its focus and its text stay until the focus leaves the node, and
// then the field takes its place. A leaf's field that stops accepting gives way at once. A raw
// block of a leaf whose value comes to fit its `type` while the focus is in the node waits the same
// way. Where a press does not focus the button pressed, as in Safari, the focus leaves for nothing
// between the press and its click: with a pointer pressed in the node, the wait ends only once it
// is let go and its click has landed.
//
// For a part (an object, a list, a map or a union) "All fields" follows the field, folded, and
// holds the generated controls for the same part, so nothing the field leaves out is out of reach.
// They are the elements drawn when there is no field, not a copy: a field that comes or goes, as
// when its `accepts` changes its answer while the person types below it, mounts nothing again, and
// the focus, the folds and the drafts below stay. With no field they are shown whatever "All
// fields" was; a field that comes back while the focus is below it opens it.
// "All fields" opens when the form's `at` is below the part, or an error is below it, and is else
// as the person left it; folded, its nodes stay in the DOM. The field gets `DsSchemaFieldProps`, and
// what it emits as `update:modelValue` is written at its pointer. What it emits as `update:held`
// tells the form it holds input it has not written (`DsSchemaUnwritten`, `held`), until it emits
// `false`, is swapped for another field or the generated controls, or is unmounted. A generated
// leaf whose box shows what it has not written (`DsSchemaScalar`'s `held`) tells the form the same
// way.
//
// `memoryPath` names the node to the form, which keeps what the node remembers by it: a union's
// branches' values and a list's or a map's row ids, so they outlive the node being drawn again. A
// node's memory path does not change while it is mounted: each parent keys its children by what
// names them in it (a key, a row id, a variant).
//
// Its root element carries `data-schema-pointer` and `data-schema-kind`, which tests, the form's
// `at` and a host's own checks find a node by: a field's node has the kind `field`, and the
// element under its "All fields" the same pointer with the part's own kind. A union's branch is a
// node drawn `bare`, at the union's pointer, with neither.
//
// Consumes: DsIconButton, DsSchemaArray, DsSchemaIssues, DsSchemaMap, DsSchemaObject, DsSchemaRaw,
// DsSchemaScalar, DsSchemaUnion, UIcon, focusRing, schemaForm, useSchemaUnwritten, `--ds-*` tokens.
import { computed, inject, onBeforeUnmount, ref, useId, watch } from 'vue'

import DsIconButton from './DsIconButton.vue'
import DsSchemaArray from './DsSchemaArray.vue'
import DsSchemaIssues from './DsSchemaIssues.vue'
import DsSchemaMap from './DsSchemaMap.vue'
import DsSchemaObject from './DsSchemaObject.vue'
import DsSchemaRaw from './DsSchemaRaw.vue'
import DsSchemaScalar from './DsSchemaScalar.vue'
import DsSchemaUnion from './DsSchemaUnion.vue'
import { useSchemaUnwritten } from '../composables/useSchemaUnwritten'
import { focusRing } from '../utils/dsSemantics'
import {
  DS_SCHEMA_FORM,
  schemaFormDescription,
  schemaFormFieldAt,
  schemaFormIsLeaf,
  schemaFormIsObject,
  schemaFormIsPart,
  schemaFormIsUnder,
  schemaFormIssuesUnder,
  schemaFormKind,
  schemaFormMistyped,
  schemaFormResolve,
  type DsSchema,
} from '../utils/schemaForm'

const props = defineProps<{
  /** The node's schema as its parent holds it, `$ref` and all. */
  schema: DsSchema
  value: unknown
  pointer: string
  label: string
  required?: boolean
  /** An optional field that is set: shows "Remove". */
  removable?: boolean
  /** A line under a raw block's label, such as "Not in the schema". */
  note?: string
  /** A union's branch, drawn at the union's pointer: no `data-schema-*` marks and no field. */
  bare?: boolean
  /** Where the form keeps what this node remembers (`schemaFormMemoryRow`). */
  memoryPath: string
}>()

const form = inject(DS_SCHEMA_FORM)!

const resolved = computed(() => schemaFormResolve(form.root, props.schema))
const kind = computed(() => schemaFormKind(form.root, props.schema))

const scalarKind = computed(() => (schemaFormIsLeaf(kind.value) ? kind.value : undefined))

const description = computed(() => schemaFormDescription(resolved.value))

/** The component that draws a part whose value has the part's shape. A leaf has none, and a part
 *  whose value has another shape is drawn raw. */
const part = computed(() => {
  switch (kind.value) {
    case 'object':
      return schemaFormIsObject(props.value) ? DsSchemaObject : undefined
    case 'map':
      return schemaFormIsObject(props.value) ? DsSchemaMap : undefined
    case 'list':
      return Array.isArray(props.value) ? DsSchemaArray : undefined
    case 'union':
    case 'tagged-union':
      return DsSchemaUnion
    default:
      return undefined
  }
})

const rootEl = ref<HTMLElement | null>(null)
/** Whether `el`, the focused element when not given, is in the node. */
const holdsFocus = (el: unknown = document.activeElement) =>
  rootEl.value?.contains(el as Node | null) ?? false

/** The host's field the value matches. */
const matched = computed(() =>
  props.bare
    ? undefined
    : schemaFormFieldAt(form.root, form.fields, props.schema, props.pointer, props.value),
)
const isPart = computed(() => schemaFormIsPart(kind.value))
/** Why the leaf's value cannot be shown by its control; the node draws it as a raw block instead. */
const mistyped = computed(() =>
  scalarKind.value === undefined
    ? undefined
    : schemaFormMistyped(scalarKind.value, resolved.value, props.value),
)
/** A leaf's field that matched while the focus was in the node, until the focus leaves it. */
const waiting = ref(false)
watch(matched, (next, before) => {
  if (!next) waiting.value = false
  else if (!before && !isPart.value && holdsFocus()) waiting.value = true
})
/** A raw block whose value came to fit while the focus was in the node, until the focus leaves. */
const rawWaiting = ref(false)
watch(mistyped, (next, before) => {
  if (next !== undefined) rawWaiting.value = false
  else if (before !== undefined && holdsFocus()) rawWaiting.value = true
})
/** Ends both waits once the focus is out of the node. */
function settle(): void {
  if (holdsFocus()) return
  waiting.value = false
  rawWaiting.value = false
}

/** A pointer pressed in the node and not yet let go. */
let pressed = false
/**
 * The press is let go or cancelled, wherever it is: the wait is settled after its click, a task
 * later.
 */
function letGo(): void {
  pressed = false
  stopListening()
  setTimeout(settle)
}
function stopListening(): void {
  window.removeEventListener('pointerup', letGo)
  window.removeEventListener('pointercancel', letGo)
}
function press(): void {
  if (!waiting.value && !rawWaiting.value) return
  pressed = true
  window.addEventListener('pointerup', letGo, { once: true })
  window.addEventListener('pointercancel', letGo, { once: true })
}
onBeforeUnmount(stopListening)

/**
 * The focus leaves an element in the node. With no `relatedTarget`, as when the window loses the
 * focus or a press focuses no button, the box may keep it: the node is asked again once the focus
 * has settled, or, while a pointer is pressed in the node, once it is let go.
 */
function leaveNode(event: FocusEvent): void {
  if (!waiting.value && !rawWaiting.value) return
  if (event.relatedTarget !== null) {
    if (!holdsFocus(event.relatedTarget)) {
      waiting.value = false
      rawWaiting.value = false
    }
  } else if (!pressed) {
    setTimeout(settle)
  }
}
/** The host's field that is drawn. */
const field = computed(() => (waiting.value ? undefined : matched.value))
/** The leaf is drawn as a raw block. */
const raw = computed(() => mistyped.value !== undefined || rawWaiting.value)
/** The generated controls sit under the field's "All fields". */
const underField = computed(() => field.value !== undefined && isPart.value)
/** The issues at and under this node: the field's, and what opens "All fields". */
const issuesUnder = computed(() => schemaFormIssuesUnder(form.issues, props.pointer))

/** The field holds input it has not written. A field swapped out lets go of what it held. */
const fieldHolds = ref(false)
watch(
  () => field.value?.component,
  () => (fieldHolds.value = false),
)
/** The generated leaf's box shows what it has not written. A leaf no longer drawn lets go. */
const scalarHolds = ref(false)
watch(
  () => !field.value && scalarKind.value !== undefined && !raw.value,
  () => (scalarHolds.value = false),
)
useSchemaUnwritten(
  form,
  () => props.pointer,
  () => (fieldHolds.value || scalarHolds.value ? 'held' : undefined),
)

const below = () => form.at !== undefined && schemaFormIsUnder(form.at, props.pointer)
const errorBelow = computed(() =>
  issuesUnder.value.some((issue) => issue.severity === 'error' && issue.path !== props.pointer),
)
const allOpen = ref(below() || errorBelow.value)
watch(
  () => form.at,
  () => {
    if (below()) allOpen.value = true
  },
)
watch(errorBelow, (holds) => {
  if (holds) allOpen.value = true
})
const allId = useId()
/** Under the field, what the generated controls' element carries: the fold's look and id, and
 *  the part's marks. */
const generatedAttrs = computed(() =>
  underField.value
    ? {
        id: allId,
        class: 'ml-1.5 border-l border-(--ds-border) pl-3',
        'data-schema-pointer': props.pointer,
        'data-schema-kind': kind.value,
      }
    : {},
)
// A field that comes back while the person types below it opens "All fields", so what they type
// in stays in view. Before this render the node holds only the generated controls.
watch(underField, (under) => {
  if (under && holdsFocus()) allOpen.value = true
})

/** The issues at this node. An object, a list, a map and a union draw their own under their
 *  header. */
const issues = computed(() => form.issuesShownAt(props.pointer))
const issuesId = useId()
const invalid = computed(() => issues.value.some((issue) => issue.severity === 'error'))
</script>

<template>
  <div
    ref="rootEl"
    class="flex min-w-0 flex-col"
    :class="field ? 'gap-2' : 'gap-1'"
    :data-schema-pointer="bare ? undefined : pointer"
    :data-schema-kind="field ? 'field' : bare ? undefined : kind"
    @focusout="leaveNode"
    @pointerdown="press"
  >
    <div v-if="field" class="flex min-w-0 items-start gap-1">
      <component
        :is="field.component"
        class="min-w-0 flex-1"
        :model-value="value"
        :schema="resolved"
        :pointer="pointer"
        :label="label"
        :issues="issuesUnder"
        :readonly="form.readonly"
        @update:model-value="form.set(pointer, $event)"
        @update:held="fieldHolds = $event === true"
      />
      <DsIconButton
        v-if="removable && !isPart"
        icon="i-lucide-x"
        size="xs"
        :ariaLabel="`Remove ${label}`"
        data-schema-remove
        @click="form.remove(pointer)"
      />
    </div>
    <button
      v-if="underField"
      type="button"
      class="flex items-center gap-1 self-start rounded-(--ds-radius-sm) py-0.5 text-left text-xs text-(--ds-text-secondary) hover:bg-(--ds-bg-hover)"
      :class="focusRing"
      :aria-expanded="allOpen"
      :aria-controls="allId"
      :aria-label="`All fields of ${label}`"
      data-schema-all-fields
      @click="allOpen = !allOpen"
    >
      <UIcon
        :name="allOpen ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
        class="size-3.5 shrink-0"
      />
      <span>All fields</span>
    </button>
    <!-- The generated controls are the root's own children whether or not a field is drawn
         above them, so a field that comes or goes mounts nothing again. Under the field they take
         the "All fields" fold's look and the part's marks (`generatedAttrs`). -->
    <component
      :is="part"
      v-if="part"
      v-show="!underField || allOpen"
      v-bind="generatedAttrs"
      :memory-path="memoryPath"
      :schema="resolved"
      :value="value"
      :pointer="pointer"
      :label="label"
      :required="required"
      :removable="removable"
      @remove="form.remove(pointer)"
    />
    <div
      v-else-if="!field || isPart"
      v-show="!underField || allOpen"
      v-bind="generatedAttrs"
      :class="underField ? 'flex min-w-0 flex-col gap-1' : 'contents'"
    >
      <DsSchemaScalar
        v-if="scalarKind && !raw"
        :root="form.root"
        :schema="resolved"
        :kind="scalarKind"
        :value="value"
        :label="label"
        :required="required"
        :removable="removable"
        :disabled="form.readonly"
        :described-by="issues.length ? issuesId : undefined"
        :invalid="invalid"
        @set="form.set(pointer, $event)"
        @held="scalarHolds = $event"
        @remove="form.remove(pointer)"
      />
      <DsSchemaRaw
        v-else
        :value="value"
        :pointer="pointer"
        :label="label"
        :required="required"
        :removable="removable"
        :description="description"
        :note="note ?? mistyped"
        :described-by="issues.length ? issuesId : undefined"
        :invalid="invalid"
      />
      <DsSchemaIssues :id="issuesId" :issues="issues" />
    </div>
  </div>
</template>
