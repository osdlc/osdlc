<script setup lang="ts">
// @experimental
// Declarative/zod-mode settings section body: wires useSettingsSection's
// load/save lifecycle through DsDataState (error branch + retry) and renders
// the model through zodToFields + ShellConfigNoteForm.
//
// `auto-save`: a switch or select persists its own key on change, through
// `saveKey`, leaving unsaved typed fields pending. The Settings surface sits
// beside panes that apply on change (Appearance, Effects) and closes without
// asking, so a toggle that waited for Save was lost on close.
import type { Permission } from '../utils/access'
import { permitted } from '../composables/useContributions'
import { zodToFields } from '../utils/zodFields'

const props = defineProps<{
  namespace: string
  schema: unknown
  /** Permissions per field key; a field whose permissions fail is not rendered. */
  fieldRequires?: Readonly<Record<string, readonly Permission[]>>
  /** Titles by field key, for a key that is not a plain word. */
  fieldLabels?: Readonly<Record<string, string>>
}>()

// A getter, not `props.namespace`: this component instance is REUSED across
// the settings nav (Vue patches props rather than remounting when you click
// from one declarative section to the next), so the composable has to see the
// namespace move. Passing the value would bind it to whichever section
// happened to be open first.
const { model, status, error, saving, save, saveKey, load } = useSettingsSection(
  () => props.namespace,
)
const fields = computed(() =>
  zodToFields(props.schema, props.fieldLabels).filter((field) =>
    permitted(props.fieldRequires?.[field.key]),
  ),
)
</script>

<template>
  <DsDataState :status="status" :error="error" @retry="load">
    <ShellConfigNoteForm
      v-model="model"
      :fields="fields"
      :busy="saving"
      auto-save
      @submit="save"
      @change="saveKey"
    />
  </DsDataState>
</template>
