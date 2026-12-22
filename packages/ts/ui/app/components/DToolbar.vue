<script setup lang="ts">
// `DToolbar` — compact horizontal chrome bar for view-level actions
// (filters, search, view-mode toggles, primary action). Three slots lay
// out along a single row: `leading` (left-aligned, e.g. title/breadcrumb),
// default (center, grows to fill), `trailing` (right-aligned actions).
// Height rides `--d-control-h-md` as its baseline so toolbar chrome stays
// in lockstep with the control density scale (compact pro-tool density,
// design-system.md §1.4).
//
// Do NOT use DToolbar as a page header (no title/back-nav semantics) or
// as a tab strip — it has no selection state. It's chrome, not content:
// don't put paragraph text or scrolling content inside it.
//
// Consumes: tokens.css `--d-*` only (bg-surface, border, radius-sm, control-h-md).
</script>

<template>
  <div
    class="flex items-center gap-3 px-3 min-h-(--d-control-h-md) rounded-(--d-radius-sm) border border-(--d-border) bg-(--d-bg-surface)"
  >
    <div v-if="$slots.leading" class="flex items-center gap-2 shrink-0">
      <slot name="leading" />
    </div>

    <div class="flex items-center gap-2 flex-1 min-w-0">
      <slot />
    </div>

    <div v-if="$slots.trailing" class="flex items-center gap-2 shrink-0">
      <slot name="trailing" />
    </div>
  </div>
</template>
