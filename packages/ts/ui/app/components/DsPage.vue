<script setup lang="ts">
// @experimental
// `DsPage` — the standard page container for experience pages: centered
// column, page-level padding + gap. `width="default"` caps
// the column at max-w-5xl for reading; `width="full"` spans the stage for
// dense tool views (split panes, wide tables). It owns only page-level
// layout; content composes inside (DsPageHeader, panel sections,
// DsDataState, …). Do NOT use for full-bleed bespoke canvases (graph,
// flows) — those own their own layout. Attributes fall through onto the
// root `<div>`.
// Consumes: no tokens — literal compact-density layout only (§1.4).
withDefaults(defineProps<{ width?: 'default' | 'full' }>(), { width: 'default' })
</script>

<template>
  <div
    class="mx-auto flex w-full flex-col gap-4 px-6 py-6"
    :class="width === 'full' ? 'max-w-none' : 'max-w-5xl'"
  >
    <slot />
  </div>
</template>
