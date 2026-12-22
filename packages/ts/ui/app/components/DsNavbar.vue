<script setup lang="ts">
/**
 * DsNavbar — the h-12 top chrome bar (zoo `AppNavbar` idiom). Three
 * regions: `leading` (sidebar toggle / breadcrumb), the default slot
 * (title / page context — pass a string via the `title` prop for the
 * common case), and `trailing` (page-level actions).
 *
 * Do NOT use for in-page toolbars scoped to a single panel — those are a
 * consuming app's concern, not this shell-level bar. One DsNavbar per
 * DsAppShell.
 *
 * Consumes: `--ds-border`, `--ds-text-primary` tokens (design-system.md §2).
 */
withDefaults(
  defineProps<{
    /** Convenience title text. Omit and use the default slot for richer markup. */
    title?: string
  }>(),
  { title: undefined },
)
</script>

<template>
  <header
    class="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-(--ds-border) px-4"
  >
    <div class="flex min-w-0 flex-1 items-center gap-2">
      <template v-if="$slots.leading">
        <slot name="leading" />
      </template>
      <slot>
        <h1 v-if="title" class="truncate text-sm font-medium text-(--ds-text-primary)">
          {{ title }}
        </h1>
      </slot>
    </div>
    <div v-if="$slots.trailing" class="flex shrink-0 items-center gap-2">
      <slot name="trailing" />
    </div>
  </header>
</template>
