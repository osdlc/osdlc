<script setup lang="ts">
// @experimental
// `DsSchemaArray` — a list of `DsSchemaForm`: one row per item, each a `DsSchemaNode`, with "Move
// up", "Move down" and "Remove", and "Add" under the rows. "Add" appends `schemaFormEmpty` of
// `items`; a move swaps two items and nothing else, and the focus stays on the moved row's button
// at its new place. An empty list says so and keeps its key, as `[]`. Every row is drawn: no
// paging. After "Remove" the focus goes where `schemaRowFocusAfterRemove` says. Read-only, the rows
// are drawn with no buttons.
//
// Consumes: DsIconButton, DsSchemaNode, DsSchemaSection, schemaForm, useSchemaRowIds, `--ds-*` tokens.
import { computed, inject, nextTick, ref, type ComponentPublicInstance } from 'vue'

import { schemaRowFocusAfterRemove, useSchemaRowIds } from '../composables/useSchemaRowIds'

import DsIconButton from './DsIconButton.vue'
import DsSchemaNode from './DsSchemaNode.vue'
import DsSchemaSection from './DsSchemaSection.vue'
import {
  DS_SCHEMA_FORM,
  schemaFormEmpty,
  schemaFormItemLabel,
  schemaFormJoin,
  type DsSchema,
} from '../utils/schemaForm'
import { schemaFormMemoryRow } from '../utils/schemaForm/internal'

const props = defineProps<{
  /** The list's schema, its `$ref` already followed. */
  schema: DsSchema
  value: unknown[]
  pointer: string
  /** Where the form keeps what is remembered of the list, its row ids among it. */
  memoryPath: string
  label: string
  required?: boolean
  /** An optional field that is set: shows "Remove", which emits `remove`. */
  removable?: boolean
}>()

const emit = defineEmits<{ remove: [] }>()

const form = inject(DS_SCHEMA_FORM)!

const items = computed(() => props.schema.items as DsSchema)
const {
  ids: rowIds,
  next: nextRowId,
  expect: expectRows,
} = useSchemaRowIds(
  () => props.value,
  () => props.value,
  form.rowIds(props.memoryPath),
)

const itemLabel = (index: number) => schemaFormItemLabel(props.label, index)

function write(next: unknown[], ids: number[]): void {
  expectRows(next, ids)
  form.set(props.pointer, next)
}

function add(): void {
  write([...props.value, schemaFormEmpty(form.root, items.value)], [...rowIds.value, nextRowId()])
}

async function removeAt(index: number): Promise<void> {
  write(props.value.toSpliced(index, 1), rowIds.value.toSpliced(index, 1))
  await nextTick()
  schemaRowFocusAfterRemove(section.value?.$el ?? null, index)
}

const section = ref<ComponentPublicInstance | null>(null)

const listEl = ref<HTMLElement | null>(null)

async function move(index: number, by: -1 | 1): Promise<void> {
  const to = index + by
  const list = props.value
  if (to < 0 || to >= list.length) return
  const ids = rowIds.value
  const next = list.with(index, list[to]).with(to, list[index])
  write(next, ids.with(index, ids[to]!).with(to, ids[index]!))
  await nextTick()
  // The moved row's button where it now is; at an end, where that one is disabled, its other one.
  const at = props.value === list ? index : to
  const row = listEl.value?.children[at]
  const button = (way: string) =>
    row?.querySelector<HTMLButtonElement>(`:scope > div > [data-schema-move="${way}"]`)
  const wanted = button(by < 0 ? 'up' : 'down')
  ;(wanted && !wanted.disabled ? wanted : button(by < 0 ? 'down' : 'up'))?.focus()
}

const issues = computed(() => form.issuesShownAt(props.pointer))
</script>

<template>
  <DsSchemaSection
    ref="section"
    :schema="schema"
    :label="label"
    :required="required"
    :removable="removable"
    :issues="issues"
    :empty="value.length === 0"
    :adds="!form.readonly"
    data-schema-list
    @remove="emit('remove')"
    @add="add"
  >
    <ol ref="listEl" class="m-0 flex list-none flex-col gap-2 p-0">
      <li
        v-for="(item, index) in value"
        :key="rowIds[index]"
        class="flex min-w-0 items-start gap-1"
        data-schema-row
      >
        <DsSchemaNode
          class="flex-1"
          :schema="items"
          :value="item"
          :pointer="schemaFormJoin(pointer, String(index))"
          :memory-path="schemaFormMemoryRow(memoryPath, rowIds[index]!)"
          :label="itemLabel(index)"
        />
        <div v-if="!form.readonly" class="flex shrink-0 items-center gap-1">
          <DsIconButton
            icon="i-lucide-arrow-up"
            size="xs"
            :ariaLabel="`Move ${itemLabel(index)} up`"
            :disabled="index === 0"
            data-schema-move="up"
            @click="move(index, -1)"
          />
          <DsIconButton
            icon="i-lucide-arrow-down"
            size="xs"
            :ariaLabel="`Move ${itemLabel(index)} down`"
            :disabled="index === value.length - 1"
            data-schema-move="down"
            @click="move(index, 1)"
          />
          <DsIconButton
            icon="i-lucide-x"
            size="xs"
            :ariaLabel="`Remove ${itemLabel(index)}`"
            data-schema-remove
            data-schema-row-remove
            @click="removeAt(index)"
          />
        </div>
      </li>
    </ol>
  </DsSchemaSection>
</template>
