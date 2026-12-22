<script setup lang="ts">
/**
 * DStatusBar — the h-7 bottom chrome bar (zoo `StatusBar` idiom): dense,
 * muted, three-region layout for connection/status readouts. Pair its
 * `start` / default / `end` regions with `DStatusDot` for status
 * indicators — the bar itself renders no status logic.
 *
 * Do NOT use for transient feedback (toasts, alerts) or as a second
 * navbar — this is a read-only, always-quiet readout strip, one per
 * DAppShell.
 *
 * Consumes: `--d-bg-elevated`, `--d-border`, `--d-text-secondary` tokens
 * (design-system.md §2).
 */
</script>

<template>
  <footer
    class="flex h-7 shrink-0 items-center justify-between gap-3 border-t border-(--d-border) bg-(--d-bg-elevated) px-3 text-xs text-(--d-text-secondary)"
  >
    <div class="flex min-w-0 items-center gap-3">
      <slot name="start" />
    </div>
    <div class="flex min-w-0 items-center gap-3">
      <slot />
    </div>
    <div class="flex min-w-0 items-center gap-3">
      <slot name="end" />
    </div>
  </footer>
</template>
