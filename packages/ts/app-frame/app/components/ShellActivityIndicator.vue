<script setup lang="ts">
// @experimental
/**
 * The title bar's activity indicator: a quiet icon while nothing runs, and an
 * accent spinner with a count while jobs do. A button that opens the Activity
 * view (the wrapper routes it).
 *
 * While jobs run it reads "3 running" beside the spinner, so the number is
 * never bare. The spinner is the only motion, and it stops under
 * `prefers-reduced-motion` (the words and the accessible name still say work is
 * running).
 */
import { computed } from 'vue'

const props = defineProps<{
  /** Jobs running now; 0 is idle. */
  running: number
  /** The accessible name and hover title: "Backing up 2 vaults", "Nothing running". */
  label: string
  /** The count could not be read: a warning icon instead of the idle one. */
  problem?: boolean
}>()

defineEmits<{ open: [] }>()

const icon = computed(() =>
  props.problem
    ? 'i-lucide-triangle-alert'
    : props.running > 0
      ? 'i-lucide-loader-circle'
      : 'i-lucide-activity',
)
</script>

<template>
  <button
    type="button"
    class="shell-activity"
    :class="{
      'shell-activity--running': props.running > 0,
      'shell-activity--problem': props.problem,
    }"
    :title="props.label"
    :aria-label="props.label"
    data-shell-activity
    :data-shell-activity-state="props.problem ? 'problem' : props.running > 0 ? 'running' : 'idle'"
    @click="$emit('open')"
  >
    <UIcon :name="icon" class="shell-activity__icon" />
    <span v-if="props.running > 0" class="shell-activity__count">{{ props.running }} running</span>
  </button>
</template>

<style scoped>
.shell-activity {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  height: var(--shell-titlebar-control-h, 24px);
  min-width: var(--shell-titlebar-control-h, 24px);
  justify-content: center;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: var(--ds-radius-control);
  background: none;
  color: var(--ds-text-label);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}

.shell-activity:hover {
  background: var(--ds-bg-hover, transparent);
  border-color: var(--ds-border);
}

.shell-activity:focus-visible {
  outline: 2px solid var(--ds-accent);
  outline-offset: 1px;
}

.shell-activity--problem {
  color: var(--ds-status-warning-ink);
}

.shell-activity--running {
  color: var(--ds-accent-text);
}

.shell-activity__icon {
  width: 14px;
  height: 14px;
}

.shell-activity--running .shell-activity__icon {
  animation: shell-activity-spin 1.2s linear infinite;
}

@keyframes shell-activity-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .shell-activity--running .shell-activity__icon {
    animation: none;
  }
}
</style>
