<script setup lang="ts">
// @experimental
// Schema-driven config form: renders one @nuxt/ui field per FieldSpec (see
// utils/zodFields.ts) and edits the record immutably via update:modelValue.
// Presentational — persistence lives with the caller ('submit'). Styled by
// Tailwind utilities and its own scoped CSS; nothing from shell.css.
import { jsonDraftOf, jsonDraftRead, jsonDraftStale, type JsonDraft } from '@osdlc/ui/src/index.ts'

import type { FieldSpec } from '../utils/zodFields'

const props = defineProps<{
  fields: FieldSpec[]
  modelValue: Record<string, any>
  busy?: boolean
  /**
   * A switch or select change also emits 'change' with its key and value, for
   * the caller to persist that one key; typed fields still wait for Save,
   * which shows only while the form has one.
   */
  autoSave?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: Record<string, any>]
  submit: []
  change: [key: string, value: unknown]
}>()

function set(key: string, value: unknown) {
  emit('update:modelValue', { ...props.modelValue, [key]: value })
}

function setDiscrete(key: string, value: unknown) {
  set(key, value)
  if (props.autoSave) emit('change', key, value)
}

const DISCRETE_KINDS: ReadonlySet<FieldSpec['kind']> = new Set(['boolean', 'enum'])

const showSave = computed(
  () => !props.autoSave || props.fields.some((field) => !DISCRETE_KINDS.has(field.kind)),
)

function setNumber(key: string, value: unknown) {
  if (value === '' || value === null || value === undefined) return set(key, undefined)
  const n = Number(value)
  set(key, Number.isNaN(n) ? value : n)
}

function listText(field: FieldSpec): string {
  const v = props.modelValue[field.key]
  return Array.isArray(v) ? v.join('\n') : (v ?? '')
}

function setList(key: string, text: string) {
  set(
    key,
    text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
  )
}

// json fields keep a local draft (`jsonDraft` of @osdlc/ui) so half-typed
// (invalid) JSON doesn't get re-stringified out from under the cursor; the
// model only updates on parse.
//
// The draft outranks `modelValue`, so it has to end the moment `modelValue`
// stops being this draft's own doing: another window saving the same namespace
// replaces the whole model (useSettingsSection's channel handler), and a json
// field that kept rendering its draft would show — and re-save — a value the
// setting no longer holds. A draft holds what the model held when it last
// committed, or when it started if it has never parsed (`from`), which is the
// only way to tell that write apart from this component's own.
const jsonDrafts = reactive<Record<string, JsonDraft>>({})

watch(
  () => props.modelValue,
  (next) => {
    for (const [key, draft] of Object.entries(jsonDrafts)) {
      if (jsonDraftStale(draft, next[key])) delete jsonDrafts[key]
    }
  },
)

function jsonText(field: FieldSpec): string {
  return (jsonDrafts[field.key] ?? jsonDraftOf(props.modelValue[field.key])).text
}

// Emptied text unsets the key; any other text is written once it parses.
function setJson(key: string, text: string) {
  if (!text.trim()) {
    jsonDrafts[key] = { ...jsonDraftOf(undefined), text }
    return set(key, undefined)
  }
  const read = jsonDraftRead(text, jsonDrafts[key] ?? jsonDraftOf(props.modelValue[key]))
  jsonDrafts[key] = read.draft
  if (read.ok) set(key, read.value)
}

// A text field stores no empty string: cleared means "use the default", so
// the key leaves the note.
function setText(key: string, value: unknown) {
  const text = String(value ?? '')
  set(key, text.trim() === '' ? undefined : text)
}

// A one-line string or password field drops its key only when it is emptied
// and the setting may be absent (optional, which a default implies): cleared
// then means "use the default". Whitespace is a value here, and a required
// field with no default keeps '' so validation sees what was typed.
function setLine(field: FieldSpec, value: unknown) {
  const text = String(value ?? '')
  set(field.key, text === '' && field.optional ? undefined : text)
}

function placeholderFor(field: FieldSpec): string | undefined {
  return field.default === undefined ? undefined : String(field.default)
}
</script>

<template>
  <form class="config-form" @submit.prevent="emit('submit')">
    <UFormField
      v-for="field in fields"
      :key="field.key"
      :label="field.label"
      :description="field.description"
      :required="!field.optional"
    >
      <USwitch
        v-if="field.kind === 'boolean'"
        :model-value="Boolean(modelValue[field.key] ?? field.default ?? false)"
        :disabled="busy"
        @update:model-value="setDiscrete(field.key, $event)"
      />
      <USelect
        v-else-if="field.kind === 'enum'"
        :model-value="modelValue[field.key]"
        :items="field.options ?? []"
        :placeholder="placeholderFor(field)"
        :disabled="busy"
        class="w-full"
        @update:model-value="setDiscrete(field.key, $event)"
      />
      <UInput
        v-else-if="field.kind === 'number'"
        type="number"
        :model-value="modelValue[field.key] ?? ''"
        :placeholder="placeholderFor(field)"
        :disabled="busy"
        class="w-full"
        @update:model-value="setNumber(field.key, $event)"
      />
      <UTextarea
        v-else-if="field.kind === 'string-list'"
        :model-value="listText(field)"
        :rows="3"
        placeholder="one entry per line"
        :disabled="busy"
        class="w-full"
        @update:model-value="setList(field.key, String($event ?? ''))"
      />
      <div v-else-if="field.kind === 'text'" class="flex flex-col items-start gap-1">
        <UTextarea
          :model-value="modelValue[field.key] ?? ''"
          :rows="5"
          autoresize
          :placeholder="placeholderFor(field)"
          :disabled="busy"
          class="w-full"
          :data-config-field="field.key"
          @update:model-value="setText(field.key, $event)"
        />
        <UButton
          v-if="modelValue[field.key] !== undefined"
          size="xs"
          variant="link"
          color="neutral"
          label="Reset to default"
          :disabled="busy"
          @click="set(field.key, undefined)"
        />
        <UButton
          v-else-if="typeof field.default === 'string'"
          size="xs"
          variant="link"
          color="neutral"
          label="Edit the default"
          :disabled="busy"
          @click="set(field.key, field.default)"
        />
      </div>
      <UTextarea
        v-else-if="field.kind === 'json'"
        :model-value="jsonText(field)"
        :rows="4"
        placeholder="{ }"
        :disabled="busy"
        class="w-full font-mono"
        @update:model-value="setJson(field.key, String($event ?? ''))"
      />
      <UInput
        v-else-if="field.kind === 'password'"
        type="password"
        autocomplete="off"
        :model-value="modelValue[field.key] ?? ''"
        :placeholder="placeholderFor(field)"
        :disabled="busy"
        class="w-full"
        @update:model-value="setLine(field, $event)"
      />
      <UInput
        v-else
        :model-value="modelValue[field.key] ?? ''"
        :placeholder="placeholderFor(field)"
        :disabled="busy"
        class="w-full"
        @update:model-value="setLine(field, $event)"
      />
    </UFormField>

    <div v-if="showSave">
      <UButton type="submit" label="Save" :loading="busy" :disabled="busy" />
    </div>
  </form>
</template>

<style scoped>
.config-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 560px;
}
</style>
