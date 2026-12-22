<script setup lang="ts">
// @experimental
// `DsSchemaRaw` — a raw JSON block of `DsSchemaForm`: one value as JSON, indented by two spaces, in
// a mono text box. It draws what the form has no control for, as `DsSchemaNode` decides, with the
// note that says why.
//
// What is typed is a draft (`jsonDraft`): text that parses is written at the node's pointer, text
// that does not is kept in the box, not written, and the block shows the parser's message and
// tells the form (`DsSchemaUnwritten`, `unparsed`). A value changed from outside ends the draft.
// Read-only (the form's `readonly` or `rawReadonly`), the block is the same JSON as text with no
// "Remove", and a draft it held ends.
//
// Consumes: DsFieldRow, DsIconButton, UTextarea, jsonDraft, schemaForm, useSchemaUnwritten, `--ds-*`
// tokens.
import { computed, inject, ref, useId, watch } from 'vue'

import DsFieldRow from './DsFieldRow.vue'
import DsIconButton from './DsIconButton.vue'
import { jsonDraftOf, jsonDraftRead, jsonDraftStale, type JsonDraft } from '../utils/jsonDraft'
import { useSchemaUnwritten } from '../composables/useSchemaUnwritten'
import { DS_SCHEMA_FORM } from '../utils/schemaForm'

const props = defineProps<{
  value: unknown
  pointer: string
  label: string
  required?: boolean
  /** Shows "Remove", which deletes the key or the item at `pointer`. */
  removable?: boolean
  description?: string
  /** A line under the label, such as "Not in the schema". */
  note?: string
  /** The id of the issues drawn under this block, which describe its box. */
  describedBy?: string
  /** An issue of severity `error` is drawn under this block. */
  invalid?: boolean
}>()

const form = inject(DS_SCHEMA_FORM)!

const readonly = computed(() => form.rawReadonly)
/** The block's name: its row's label, as the row's group says it. */
const controlName = computed(() => (props.required ? `${props.label} (required)` : props.label))

const draft = ref<JsonDraft>()

watch(
  () => props.value,
  (value) => {
    if (draft.value && jsonDraftStale(draft.value, value)) draft.value = undefined
  },
)
watch(readonly, (isReadonly) => {
  if (isReadonly) draft.value = undefined
})

const text = computed(() => draft.value?.text ?? jsonDraftOf(props.value).text)
const error = computed(() => draft.value?.error)
const rows = computed(() => Math.min(Math.max(text.value.split('\n').length, 2), 12))

function type(next: unknown): void {
  const read = jsonDraftRead(String(next ?? ''), draft.value ?? jsonDraftOf(props.value))
  draft.value = read.draft
  // Text that parses to the value there already, such as a space typed, writes nothing.
  if (read.ok && jsonDraftStale(read.draft, props.value)) form.set(props.pointer, read.value)
}

useSchemaUnwritten(
  form,
  () => props.pointer,
  () => (error.value === undefined ? undefined : 'unparsed'),
)

const errorId = useId()

/** What ties the box to the issues and the parser's message under it. */
const controlAttrs = computed(() => {
  const ids = [props.describedBy, error.value === undefined ? undefined : errorId].filter(Boolean)
  return {
    'aria-describedby': ids.length ? ids.join(' ') : undefined,
    'aria-invalid': props.invalid || error.value !== undefined ? 'true' : undefined,
  }
})
</script>

<template>
  <DsFieldRow :label="label" :required="required" :description="description">
    <p v-if="note" class="m-0 text-xs text-(--ds-text-secondary)" data-schema-note>{{ note }}</p>
    <div class="flex items-start gap-1">
      <pre
        v-if="readonly"
        class="m-0 min-w-0 flex-1 overflow-x-auto rounded-(--ds-radius-sm) border border-(--ds-border) bg-(--ds-bg-base) px-2 py-1 font-mono text-[11px] text-(--ds-text-secondary)"
        data-schema-json
        >{{ text }}</pre>
      <UTextarea
        v-else
        class="min-w-0 flex-1"
        v-bind="controlAttrs"
        size="xs"
        :ui="{ base: 'font-mono' }"
        :model-value="text"
        :rows="rows"
        :aria-label="controlName"
        spellcheck="false"
        autocomplete="off"
        data-schema-raw
        @update:model-value="type"
      />
      <DsIconButton
        v-if="removable && !readonly"
        icon="i-lucide-x"
        size="xs"
        :ariaLabel="`Remove ${label}`"
        data-schema-remove
        @click="form.remove(pointer)"
      />
    </div>
    <p
      v-if="error !== undefined"
      :id="errorId"
      class="m-0 text-xs text-(--ds-status-error-ink)"
      data-schema-unparsed
    >
      Not written: this is not JSON. {{ error }}
    </p>
  </DsFieldRow>
</template>
