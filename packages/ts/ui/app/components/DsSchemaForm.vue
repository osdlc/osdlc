<script setup lang="ts">
// @experimental
// `DsSchemaForm` — a JSON document drawn as a form from its JSON Schema. The component a host
// mounts: the list of every issue, then the root node. It checks nothing; the issues are the
// host's.
//
// The value is only read. An edit emits `schemaFormSet(modelValue, pointer, next)`, a removal
// `schemaFormRemove`; mounting, opening a section and scrolling emit nothing. Until the host gives
// an emitted value back as `modelValue`, or the tick ends, the next edit starts from that value, so
// two writes in one tick both land and a value the host refuses is dropped. A key the document
// does not have stays absent until the person adds it by its chip. When "Remove" leaves an object
// with no key, and `base` has no object at its pointer, the form made it, and it goes too, and so
// on up; an object that is a list's item stays, emptied.
//
// An issue is drawn at the node its `path` names; where no node is drawn there, at the nearest one
// above it that is (`schemaFormPlace`). In the list above, it is labelled by the field it names.
//
// `fields` are the host's own fields, each drawn where it matches by pointer, definition or format
// (`DsSchemaNode` says how; `DsSchemaFieldProps` and `DsSchemaFieldEmits` are what a field takes and
// emits). `at` on a field's own pointer scrolls to the field; `at` below a part that has one opens
// its "All fields" and scrolls to the generated node. The node scrolled to gets the focus, on its
// first control.
//
// Input the form shows that is not in its value is one list, `update:unwritten`, emitted each
// time it changes, `[]` once the last entry goes, sorted by pointer, then source
// (`DsSchemaUnwritten` names the sources). One unmounted leaves the list, and a read-only form lists
// none. The host turns its own Save off while the list is not empty.
//
// What a node remembers, a union's branches' values and a list's or a map's row ids, the form
// keeps by the node's memory path (`schemaFormMemoryRow`) for as long as it is mounted, so it
// outlives the node being drawn again. A host that shows another document gives the form a new
// `key`, so nothing remembered of the first reaches the second.
//
// Consumes: DsSchemaIssues, DsSchemaNode, schemaForm, useSchemaRowIds, `--ds-*` tokens.
import { computed, nextTick, onMounted, provide, ref, watch } from 'vue'

import DsSchemaIssues from './DsSchemaIssues.vue'
import DsSchemaNode from './DsSchemaNode.vue'
import { schemaRowIds, type SchemaRowIds } from '../composables/useSchemaRowIds'
import {
  DS_SCHEMA_FORM,
  schemaFormGet,
  schemaFormIsObject,
  schemaFormParent,
  schemaFormPlace,
  schemaFormRemove,
  schemaFormRootLabel,
  schemaFormSet,
  type DsSchema,
  type DsSchemaField,
  type DsSchemaFormContext,
  type DsSchemaIssue,
  type DsSchemaUnwritten,
} from '../utils/schemaForm'

const props = defineProps<{
  schema: DsSchema
  modelValue: unknown
  /** The host's issues. The form adds none of its own. */
  issues?: readonly DsSchemaIssue[]
  readonly?: boolean
  /** Every raw JSON block read-only, and every other control as it is. `readonly` still makes the
   *  whole form read-only. */
  rawReadonly?: boolean
  /** A JSON pointer: the form opens every section on the way to it and scrolls it into view. */
  at?: string
  /** The document as first loaded, not the live draft: what tells an object the form made from
   *  one the document has. Absent: the `modelValue` the form was mounted with. */
  base?: unknown
  /** The host's own fields: each replaces a leaf's control, or is drawn above a part's. */
  fields?: readonly DsSchemaField[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: unknown]
  /** The input shown that is not in the value, sorted, each time it changes. Read-only, none. */
  'update:unwritten': [input: DsSchemaUnwritten[]]
}>()

// Read once, on purpose: without `base`, the document is the value the form was mounted with.
const mountedWith = props.modelValue
const base = computed(() => (props.base !== undefined ? props.base : mountedWith))
const issues = computed(() => props.issues ?? [])
const fields = computed(() => props.fields ?? [])

const rootLabel = computed(() => schemaFormRootLabel(props.schema))

/** Each issue with the node it is drawn at and the label of the field it names. */
const placed = computed(() =>
  issues.value.map((issue) => {
    const { pointer, label } = schemaFormPlace(props.schema, props.modelValue, issue.path)
    return { issue, pointer, label: label ?? rootLabel.value }
  }),
)

const NONE = Symbol('none')
/** The value last emitted that the host has not given back yet, or `NONE`. */
let pending: unknown = NONE
const current = () => (pending === NONE ? props.modelValue : pending)
watch(
  () => props.modelValue,
  () => {
    pending = NONE
  },
  { flush: 'sync' },
)

function write(value: unknown): void {
  if (value === current()) return
  pending = value
  void nextTick(() => {
    pending = NONE
  })
  emit('update:modelValue', value)
}

// Read-only, the form writes nothing, whoever asks: a host's field included.
function set(pointer: string, next: unknown): void {
  if (props.readonly) return
  write(schemaFormSet(current(), pointer, next))
}

function remove(pointer: string): void {
  if (props.readonly) return
  let value = schemaFormRemove(current(), pointer)
  // An object the form made, left with no key, goes with the key, and so on up.
  for (let at = schemaFormParent(pointer); at !== ''; at = schemaFormParent(at)) {
    const object = schemaFormGet(value, at)
    const inObject = schemaFormIsObject(schemaFormGet(value, schemaFormParent(at)))
    if (!schemaFormIsObject(object) || Object.keys(object).length > 0 || !inObject) break
    if (schemaFormIsObject(schemaFormGet(base.value, at))) break
    value = schemaFormRemove(value, at)
  }
  write(value)
}

/** What each raw block, field or leaf holds that is not in the value, by its token. */
const unwrittenBy = new Map<object, DsSchemaUnwritten>()
/** The list last emitted, as `key`s. */
let unwrittenSent: string[] = []
/** An entry as text that sorts by pointer, then source; two tokens with one entry share it. */
const key = (input: DsSchemaUnwritten) => `${input.pointer}\u0000${input.source}`

function sendUnwritten(): void {
  const byKey = new Map<string, DsSchemaUnwritten>()
  if (!props.readonly) for (const input of unwrittenBy.values()) byKey.set(key(input), input)
  const keys = [...byKey.keys()].sort()
  if (keys.length === unwrittenSent.length && keys.every((k, i) => k === unwrittenSent[i])) return
  unwrittenSent = keys
  emit(
    'update:unwritten',
    keys.map((k) => byKey.get(k)!),
  )
}
watch(() => props.readonly, sendUnwritten)

function unwritten(token: object, input: DsSchemaUnwritten | undefined): void {
  if (input === undefined) unwrittenBy.delete(token)
  else unwrittenBy.set(token, input)
  sendUnwritten()
}

/** What `memory` holds at `path`, made by `make` the first time it is asked for. */
function keptAt<T>(memory: Map<string, T>, path: string, make: () => T): T {
  const kept = memory.get(path)
  if (kept !== undefined) return kept
  const made = make()
  memory.set(path, made)
  return made
}
// What nodes remember, by memory path, for as long as the form is mounted: it only grows while
// mounted.
const unionMemory = new Map<string, Map<number, unknown>>()
const rowIds = new Map<string, SchemaRowIds>()

const context: DsSchemaFormContext = {
  get root() {
    return props.schema
  },
  get issues() {
    return issues.value
  },
  get readonly() {
    return props.readonly
  },
  get rawReadonly() {
    return props.rawReadonly || props.readonly
  },
  get at() {
    return props.at
  },
  get fields() {
    return fields.value
  },
  get base() {
    return base.value
  },
  issuesShownAt: (pointer) => placed.value.filter((p) => p.pointer === pointer).map((p) => p.issue),
  set,
  remove,
  unwritten,
  unionMemory: (path) => keptAt(unionMemory, path, () => new Map()),
  rowIds: (path) => keptAt(rowIds, path, schemaRowIds),
}
provide(DS_SCHEMA_FORM, context)

const formEl = ref<HTMLElement | null>(null)

/** What takes the focus by the keyboard, "Remove" and a control's hidden input aside: the first
 *  of these in a node is its first control. */
const FOCUSABLE = ['input', 'select', 'textarea', 'button', '[tabindex]']
  .map(
    (control) =>
      `${control}:not([disabled]):not([tabindex="-1"]):not([aria-hidden="true"]):not([data-schema-remove])`,
  )
  .join(', ')

/**
 * Scrolls the node `at` names, or the nearest drawn one above it, into view: the host's field
 * there, or the generated node, as `schemaFormPlace` says. Then gives its first control the focus,
 * without scrolling again: never "Remove", which Enter would act on. It runs on every mount, so a
 * host that mounts the form afresh, with a new `key` after a Discard say, focuses `at` again, on
 * purpose.
 */
async function reveal(): Promise<void> {
  if (props.at === undefined) return
  await nextTick()
  const place = schemaFormPlace(props.schema, props.modelValue, props.at, fields.value)
  const nodes = [
    ...(formEl.value?.querySelectorAll(`[data-schema-pointer="${CSS.escape(place.pointer)}"]`) ??
      []),
  ]
  const isField = (node: Element) => node.getAttribute('data-schema-kind') === 'field'
  const node = nodes.find((n) => isField(n) === place.field) ?? nodes[0]
  node?.scrollIntoView({ block: 'nearest' })
  node?.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true })
}
onMounted(reveal)
watch(() => props.at, reveal)
</script>

<template>
  <div ref="formEl" class="flex min-w-0 flex-col gap-4" data-schema-form>
    <DsSchemaIssues :issues="issues" :labels="placed.map((p) => p.label)" />
    <DsSchemaNode
      :schema="schema"
      :value="modelValue"
      pointer=""
      memory-path=""
      :label="rootLabel"
    />
  </div>
</template>
