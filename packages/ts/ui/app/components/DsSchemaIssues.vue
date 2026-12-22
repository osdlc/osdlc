<script setup lang="ts">
// @experimental
// `DsSchemaIssues` — a list of `DsSchemaForm`'s issues: each one's icon and message, in the ink of
// its severity. A node's list sits under its control or its header, each item marked
// `data-schema-issue` with its severity. With `labels` it is the form's list above the root: in a
// box, each issue after the label of the field it names. With no issue it draws nothing.
//
// Consumes: UIcon, schemaForm, `--ds-*` tokens.
import type { DsSchemaIssue } from '../utils/schemaForm'

/** Each severity's icon and ink: the icon tells them apart without the colour. */
const SCHEMA_ISSUE_TONE = {
  error: { icon: 'i-lucide-circle-alert', ink: 'text-(--ds-status-error-ink)' },
  warning: { icon: 'i-lucide-triangle-alert', ink: 'text-(--ds-status-warning-ink)' },
  info: { icon: 'i-lucide-info', ink: 'text-(--ds-status-info-ink)' },
} as const

defineProps<{
  issues: readonly DsSchemaIssue[]
  /** The label of the field each issue names, by index: given, this is the form's list. */
  labels?: readonly string[]
}>()
</script>

<template>
  <ul
    v-if="issues.length"
    :class="
      labels
        ? 'm-0 flex list-none flex-col gap-1 rounded-(--ds-radius-sm) border border-(--ds-border) bg-(--ds-bg-surface) p-2'
        : 'm-0 flex list-none flex-col gap-0.5 p-0'
    "
    :aria-label="labels ? 'Issues' : undefined"
    :data-schema-issues="labels ? '' : undefined"
  >
    <li
      v-for="(issue, i) in issues"
      :key="i"
      class="flex items-start text-xs"
      :class="[labels ? 'gap-1.5' : 'gap-1', SCHEMA_ISSUE_TONE[issue.severity].ink]"
      :data-schema-issue="labels ? undefined : issue.severity"
    >
      <UIcon :name="SCHEMA_ISSUE_TONE[issue.severity].icon" class="mt-0.5 size-3 shrink-0" />
      <span v-if="labels">
        <span class="font-medium">{{ labels[i] }}</span>
        — {{ issue.message }}
      </span>
      <span v-else>{{ issue.message }}</span>
    </li>
  </ul>
</template>
