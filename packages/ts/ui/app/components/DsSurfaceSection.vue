<script setup lang="ts">
// @experimental
// `DsSurfaceSection` — "card with header strip" container. Groups related
// controls under an uppercase eyebrow title + optional sub-description, with
// a `flat` surface shell. Use for settings panels, grouped-control cards, or
// any section that needs a named header bar over its body.
//
// Body layout is configurable: `padded` (default) wraps the slot in a
// gapped flex column; `divided` instead emits divide lines so child rows
// separate themselves — use this for list-shaped bodies.
//
// The description can be passed as a string prop or, when it needs
// inline markup (e.g. `<code>`), via the `#description` slot.
//
// Do NOT use for the single per-screen hero — that's `DsSurface` with
// `tier="headline"`. Do NOT nest a `DsSurfaceSection` inside another
// `DsSurfaceSection` — flatten the hierarchy instead.
//
// Consumes: `--ds-*` tokens (the `flat` tier's classes, written out rather
// than read from `surfaceClasses`).
withDefaults(
  defineProps<{
    title: string
    description?: string
    layout?: 'padded' | 'divided'
  }>(),
  { description: undefined, layout: 'padded' },
)
</script>

<template>
  <div
    class="rounded-(--ds-radius-md) border border-(--ds-border) bg-(--ds-bg-surface) overflow-hidden"
  >
    <div class="px-4 py-3 border-b border-(--ds-border) bg-(--ds-bg-hover)">
      <p class="text-xs font-medium text-(--ds-text-secondary) uppercase tracking-wide">
        {{ title }}
      </p>
      <p v-if="description || $slots.description" class="mt-0.5 text-xs text-(--ds-text-muted)">
        <slot name="description">{{ description }}</slot>
      </p>
    </div>

    <div
      :class="
        layout === 'divided' ? 'divide-y divide-(--ds-border-subtle)' : 'p-4 flex flex-col gap-3'
      "
    >
      <slot />
    </div>
  </div>
</template>
