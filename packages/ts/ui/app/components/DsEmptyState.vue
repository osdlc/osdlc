<script setup lang="ts">
// @experimental
// `DsEmptyState` — centered icon + title + description block for "nothing
// here yet" states inside a list, panel, or page section. Renders an
// optional `action` slot below the copy for a single recovery affordance
// (e.g. a `DsButton intent="primary"` to create the first item).
//
// Do NOT use DsEmptyState for loading or error states — those are
// `DsDataState`'s job; DsDataState delegates to DsEmptyState internally for
// its own `empty` branch. Do NOT stack more than one action in the
// `action` slot — empty states get exactly one primary affordance.
//
// Consumes: tokens.css `--ds-*` (text hierarchy) only.
withDefaults(
  defineProps<{
    icon?: string
    title: string
    description?: string
  }>(),
  { icon: undefined, description: undefined },
)
</script>

<template>
  <div class="flex flex-col items-center gap-2 py-10 px-4 text-center">
    <UIcon v-if="icon" :name="icon" class="size-8 text-(--ds-text-muted)" />
    <p class="text-sm font-medium text-(--ds-text-primary)">{{ title }}</p>
    <p v-if="description" class="max-w-sm text-xs text-(--ds-text-muted)">
      {{ description }}
    </p>
    <div v-if="$slots.action" class="mt-2">
      <slot name="action" />
    </div>
  </div>
</template>
