<script setup lang="ts">
// `DSchemaSection` — the frame of an object, a list, a map and a union of `DSchemaForm`: a header
// (label, required mark, "Remove"), then the body indented under a line: description, issues, the
// rows (the default slot), "Add". The issues describe the header, or the section where the header
// is plain text. A folded body stays in the DOM (`v-show`).
//
// Its one root is the `section`, so the attributes a part is given, its marks and its "All fields"
// look among them, land there.
//
// Consumes: DButton, DIconButton, DSchemaIssues, UIcon, focusRing, schemaForm, `--d-*` tokens.
import { computed, useId } from 'vue'

import DButton from './DButton.vue'
import DIconButton from './DIconButton.vue'
import DSchemaIssues from './DSchemaIssues.vue'
import { focusRing } from '../utils/dSemantics'
import { schemaFormDescription, type DSchema, type DSchemaIssue } from '../utils/schemaForm'

const props = withDefaults(
  defineProps<{
    /** The part's schema, its `$ref` already followed: its description is shown. */
    schema: DSchema
    label: string
    required?: boolean
    /** An optional field that is set: shows "Remove". */
    removable?: boolean
    /** The body's rows further apart. */
    spaced?: boolean
    /** The issues the part draws itself, under its description. */
    issues?: readonly DSchemaIssue[]
    /** The issues after the rows instead of before them. */
    issuesLast?: boolean
    /** The body says it holds nothing, in place of the rows. */
    empty?: boolean
    /** Shows "Add" under the rows. */
    adds?: boolean
    /** The header folds the body. */
    foldable?: boolean
    /** No header, no line and no description. */
    bare?: boolean
  }>(),
  { issues: () => [] },
)

const emit = defineEmits<{ remove: []; add: [] }>()

/** Whether a foldable section's body is shown. */
const open = defineModel<boolean>('open', { default: true })

const description = computed(() => (props.bare ? undefined : schemaFormDescription(props.schema)))
const issuesId = useId()
const bodyId = useId()
const describedBy = computed(() => (props.issues.length ? issuesId : undefined))
</script>

<template>
  <section
    class="flex min-w-0 flex-col gap-2"
    :aria-label="bare ? undefined : label"
    :aria-describedby="bare || foldable ? undefined : describedBy"
  >
    <div v-if="!bare" class="flex items-center gap-1">
      <button
        v-if="foldable"
        type="button"
        class="flex min-w-0 flex-1 items-center gap-1 rounded-(--d-radius-sm) py-0.5 text-left text-[13px] font-medium text-(--d-text-primary) hover:bg-(--d-bg-hover)"
        :class="focusRing"
        :aria-expanded="open"
        :aria-controls="bodyId"
        :aria-describedby="describedBy"
        data-schema-fold
        @click="open = !open"
      >
        <UIcon
          :name="open ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
          class="size-3.5 shrink-0 text-(--d-text-secondary)"
        />
        <span class="truncate">{{ label }}</span>
        <span v-if="required" aria-hidden="true" class="text-(--d-status-error-ink)">*</span>
      </button>
      <span v-else class="min-w-0 flex-1 truncate text-[13px] font-medium text-(--d-text-primary)">
        {{ label }}
        <span v-if="required" aria-hidden="true" class="text-(--d-status-error-ink)">*</span>
      </span>
      <DIconButton
        v-if="removable"
        icon="i-lucide-x"
        size="xs"
        :ariaLabel="`Remove ${label}`"
        data-schema-remove
        @click="emit('remove')"
      />
    </div>
    <div
      v-show="!foldable || open"
      :id="foldable ? bodyId : undefined"
      class="flex min-w-0 flex-col"
      :class="[spaced ? 'gap-3' : 'gap-2', bare ? '' : 'ml-1.5 border-l border-(--d-border) pl-3']"
    >
      <p v-if="description" class="m-0 text-xs text-(--d-text-secondary)">{{ description }}</p>
      <DSchemaIssues v-if="!issuesLast" :id="issuesId" :issues="issues" />
      <p v-if="empty" class="m-0 text-xs text-(--d-text-secondary)">None yet</p>
      <slot v-else />
      <DSchemaIssues v-if="issuesLast" :id="issuesId" :issues="issues" />
      <div v-if="adds">
        <DButton
          size="xs"
          icon="i-lucide-plus"
          :aria-label="`Add to ${label}`"
          data-schema-add
          @click="emit('add')"
        >
          Add
        </DButton>
      </div>
    </div>
  </section>
</template>
