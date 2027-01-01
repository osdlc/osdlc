<script setup lang="ts">
// @experimental
/**
 * DsStatusBar — the h-7 bottom chrome bar: dense,
 * muted, three-region layout for connection/status readouts. Pair its
 * `start` / default / `end` regions with `DsStatusDot` for status
 * indicators — the bar itself renders no status logic.
 *
 * Do NOT use for transient feedback (toasts, alerts) or as a second
 * navbar — this is a read-only, always-quiet readout strip, one per
 * DsAppShell.
 *
 * Consumes: `--ds-bg-elevated`, `--ds-border`, `--ds-text-secondary` tokens
 * (design-system.md §2).
 */
</script>

<template>
  <footer
    class="flex h-7 shrink-0 items-center justify-between gap-3 border-t border-(--ds-border) bg-(--ds-bg-elevated) px-3 text-xs text-(--ds-text-secondary) pointer-coarse:h-11"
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
