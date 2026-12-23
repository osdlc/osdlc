<script setup lang="ts">
// @experimental
// `DsSchemaMap` — a map of `DsSchemaForm`: rows of a name and a value's control, with "Remove", and
// "Add" under the rows. A name is typed in place and written when its box is left or Enter is
// pressed: one that another key has, or none, is refused, the row says why ("This name is used", "A
// name is needed") as it is typed, and nothing is written; any other renames the key in its place.
// While a row shows a refused name the map tells the form it holds input it has not written
// (`DsSchemaUnwritten`, `held`, at the map's pointer), until the name is written or reverted, the
// row is removed, or the map is unmounted. A name refused when its box was left that is free later,
// as when the key that had it is removed, is held too, and the row says how to write it. "Add"
// opens a row with an empty name, which holds nothing until a name is typed, and nothing is written
// until a name is; the key then goes last, holding `schemaFormEmpty` of the values' schema. A name
// that is an array index, such as "8080", is the exception: JS puts such keys first, in number
// order, so there it is renamed or added (`commit` keeps the focus with it). After "Remove" the
// focus goes where `schemaRowFocusAfterRemove` says. Read-only, the rows are drawn with no buttons
// and the names cannot be typed in.
//
// Consumes: DsFieldRow, DsIconButton, DsInput, DsSchemaNode, DsSchemaSection, isImeKeydown,
// schemaForm, useSchemaRowIds, useSchemaUnwritten, `--ds-*` tokens.
import { computed, inject, nextTick, ref, useId, type ComponentPublicInstance } from 'vue'

import DsFieldRow from './DsFieldRow.vue'
import DsIconButton from './DsIconButton.vue'
import DsInput from './DsInput.vue'
import DsSchemaNode from './DsSchemaNode.vue'
import DsSchemaSection from './DsSchemaSection.vue'
import { schemaRowFocusAfterRemove, useSchemaRowIds } from '../composables/useSchemaRowIds'
import { useSchemaUnwritten } from '../composables/useSchemaUnwritten'
import {
  DS_SCHEMA_FORM,
  schemaFormEmpty,
  schemaFormJoin,
  schemaFormMapValue,
  type DsSchema,
} from '../utils/schemaForm'
import { schemaFormMemoryRow } from '../utils/schemaForm/internal'
import { isImeKeydown } from '../utils/keys'

const props = defineProps<{
  /** The map's schema, its `$ref` already followed. */
  schema: DsSchema
  value: Record<string, unknown>
  pointer: string
  /** Where the form keeps what is remembered of the map, its row ids among it. */
  memoryPath: string
  label: string
  required?: boolean
  /** An optional field that is set: shows "Remove", which emits `remove`. */
  removable?: boolean
}>()

const emit = defineEmits<{ remove: [] }>()

const form = inject(DS_SCHEMA_FORM)!

const values = computed(() => schemaFormMapValue(props.schema))
const keys = computed(() => Object.keys(props.value))
const {
  ids: rowIds,
  next: nextRowId,
  expect: expectRows,
} = useSchemaRowIds(
  () => keys.value,
  () => props.value,
  form.rowIds(props.memoryPath),
)

/** A name being typed in a row, over the key the row had when it was typed. */
interface NameDraft {
  text: string
  from: string | undefined
  /** It was refused when its box was left, so it is not written even once the name is free. */
  refused?: boolean
}
const drafts = ref<Record<number, NameDraft>>({})
/** The row "Add" opened, before a name is written from it. */
const pending = ref<{ id: number }>()

interface Row {
  id: number
  /** The key, or undefined for the row "Add" opened. */
  key: string | undefined
  text: string
  error: string | undefined
}

function refusal(text: string, own: string | undefined): string | undefined {
  if (text === '') return 'A name is needed'
  return text !== own && Object.hasOwn(props.value, text) ? 'This name is used' : undefined
}

/** The draft a row shows: none once the row's key is not the one it was typed over. */
function draftOf(id: number, key: string | undefined): NameDraft | undefined {
  const draft = drafts.value[id]
  return draft && draft.from === key ? draft : undefined
}

const rows = computed<Row[]>(() => {
  const ids = [...rowIds.value, ...(pending.value ? [pending.value.id] : [])]
  return ids.map((id, index) => {
    const key = keys.value[index]
    const draft = draftOf(id, key)
    return {
      id,
      key,
      text: draft?.text ?? key ?? '',
      error:
        draft &&
        (refusal(draft.text, key) ??
          (draft.refused ? 'Not written yet. Press Enter to use this name' : undefined)),
    }
  })
})

useSchemaUnwritten(
  form,
  () => props.pointer,
  () => (rows.value.some((row) => row.error !== undefined) ? 'held' : undefined),
)

/**
 * Writes `next`, its rows keyed by their keys' rows, `named` naming the row a new key takes. The
 * ids follow `Object.keys(next)`, because JS orders a key that is an array index first.
 */
function write(next: Record<string, unknown>, named?: { key: string; id: number }): void {
  const idOf = new Map(keys.value.map((key, index) => [key, rowIds.value[index]!]))
  if (named) idOf.set(named.key, named.id)
  expectRows(
    next,
    Object.keys(next).map((key) => idOf.get(key) ?? nextRowId()),
  )
  form.set(props.pointer, next)
}

function type(row: Row, typed: unknown): void {
  drafts.value[row.id] = { text: String(typed ?? ''), from: row.key }
}

/** The name box of the row at `index`. */
const nameAt = (index: number) =>
  listEl.value?.children[index]?.querySelector<HTMLInputElement>('[data-schema-map-name] input')

/**
 * The name typed in a row, written when the box is left or Enter is pressed, unless refused. A row
 * that JS moves, by a name that is an array index, loses the focus in the move: its name box gets
 * it back if it had it.
 */
async function commit(row: Row, index: number): Promise<void> {
  const draft = draftOf(row.id, row.key)
  if (!draft) return
  if (refusal(draft.text, row.key)) {
    draft.refused = true
    return
  }
  delete drafts.value[row.id]
  let next: Record<string, unknown>
  if (row.key === undefined) {
    pending.value = undefined
    next = { ...props.value, [draft.text]: schemaFormEmpty(form.root, values.value) }
  } else if (draft.text !== row.key) {
    next = Object.fromEntries(
      Object.entries(props.value).map(([key, value]) => [
        key === row.key ? draft.text : key,
        value,
      ]),
    )
  } else {
    return
  }
  const focused = nameAt(index)
  const hadFocus = focused !== undefined && focused === document.activeElement
  write(next, { key: draft.text, id: row.id })
  const to = Object.keys(next).indexOf(draft.text)
  if (!hadFocus || to === index) return
  await nextTick()
  nameAt(to)?.focus()
}

async function removeRow(row: Row, index: number): Promise<void> {
  delete drafts.value[row.id]
  if (row.key === undefined) {
    pending.value = undefined
  } else {
    const { [row.key]: _, ...rest } = props.value
    write(rest)
  }
  await nextTick()
  schemaRowFocusAfterRemove(section.value?.$el ?? null, index)
}

const section = ref<ComponentPublicInstance | null>(null)

const listEl = ref<HTMLElement | null>(null)

async function add(): Promise<void> {
  pending.value ??= { id: nextRowId() }
  await nextTick()
  const list = listEl.value
  if (list) nameAt(list.children.length - 1)?.focus()
}

const issues = computed(() => form.issuesShownAt(props.pointer))
const errorId = useId()

/** What a row's name is called, by its key or, for a new row, by its place. */
const rowName = (row: Row, index: number) => row.key ?? `new ${index + 1}`
</script>

<template>
  <DsSchemaSection
    ref="section"
    :schema="schema"
    :label="label"
    :required="required"
    :removable="removable"
    :issues="issues"
    :empty="rows.length === 0"
    :adds="!form.readonly"
    data-schema-map
    @remove="emit('remove')"
    @add="add"
  >
    <ul ref="listEl" class="m-0 flex list-none flex-col gap-2 p-0">
      <li
        v-for="(row, index) in rows"
        :key="row.id"
        class="grid min-w-0 grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-start gap-2"
        data-schema-row
      >
        <DsFieldRow label="Name" data-schema-map-name>
          <DsInput
            :model-value="row.text"
            :aria-label="`Name of ${rowName(row, index)}`"
            :aria-invalid="row.error ? 'true' : undefined"
            :aria-describedby="row.error ? `${errorId}-${row.id}` : undefined"
            :disabled="form.readonly"
            @update:model-value="type(row, $event)"
            @change="commit(row, index)"
            @keydown.enter="isImeKeydown($event) ? undefined : commit(row, index)"
          />
          <p
            v-if="row.error"
            :id="`${errorId}-${row.id}`"
            class="m-0 text-xs text-(--ds-status-error-ink)"
            data-schema-name-refused
          >
            {{ row.error }}
          </p>
        </DsFieldRow>
        <DsSchemaNode
          v-if="row.key !== undefined"
          :schema="values"
          :value="value[row.key]"
          :pointer="schemaFormJoin(pointer, row.key)"
          :memory-path="schemaFormMemoryRow(memoryPath, row.id)"
          :label="row.key"
        />
        <p v-else class="m-0 pt-6 text-xs text-(--ds-text-secondary)">Type a name first</p>
        <DsIconButton
          v-if="!form.readonly"
          class="mt-5"
          icon="i-lucide-x"
          size="xs"
          :ariaLabel="`Remove ${rowName(row, index)}`"
          data-schema-remove
          data-schema-row-remove
          @click="removeRow(row, index)"
        />
      </li>
    </ul>
  </DsSchemaSection>
</template>
