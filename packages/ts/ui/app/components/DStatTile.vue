<script setup lang="ts">
// `DStatTile` — dumb label + value (+ optional hint) widget for stat
// grids and status summaries. Data comes in via props only — no fetching,
// no formatting logic beyond stringifying `value`. Compose several inside
// `DStatGrid` for a stats row/panel.
//
// Do NOT use DStatTile for an interactive control (it has no click/focus
// affordance) or for a single hero metric that needs emphasis beyond the
// grid idiom — reach for a custom `DCard` layout there instead.
//
// Consumes: tokens.css `--d-*` only.
withDefaults(
  defineProps<{
    label: string
    value: string | number
    hint?: string
  }>(),
  { hint: undefined },
)
</script>

<template>
  <div
    class="flex flex-col gap-0.5 rounded-(--d-radius-sm) border border-(--d-border-subtle) bg-(--d-bg-surface) px-3 py-2"
  >
    <span class="text-[11px] font-medium uppercase tracking-wide text-(--d-text-muted)">
      {{ label }}
    </span>
    <span class="text-lg font-semibold text-(--d-text-primary) leading-tight">
      {{ value }}
    </span>
    <span v-if="hint" class="text-xs text-(--d-text-secondary)">{{ hint }}</span>
  </div>
</template>
