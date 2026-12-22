<script setup lang="ts">
// @experimental
/**
 * The title bar's health pill: one dot and a few plain words, as a button.
 *
 * Purely presentational. The experience decides the level and the words
 * (`registerStatusItem`); `ShellTitlebarReadouts` wires the click. The label is
 * the accessible name and the dot is `aria-hidden`, so the words carry the
 * meaning (see `ShellStatusItem.label` for why each level needs its own).
 *
 * `detail` is real text, visually hidden and tied in with `aria-describedby`, so
 * keyboard, touch and screen-reader users get it as well as hover.
 */
import { useId } from 'vue'
import type { ShellStatusLevel } from '../composables/useStatusItems'

const props = defineProps<{
  level: ShellStatusLevel
  label: string
  /** Longer explanation, shown as the hover title. */
  detail?: string
}>()

defineEmits<{ open: [] }>()
const detailId = useId()
</script>

<template>
  <button
    type="button"
    class="shell-status-pill"
    :class="`shell-status-pill--${props.level}`"
    :title="props.detail ?? props.label"
    :aria-describedby="props.detail ? detailId : undefined"
    data-shell-status-pill
    :data-shell-status-level="props.level"
    @click="$emit('open')"
  >
    <span class="shell-status-pill__dot" aria-hidden="true" />
    <span class="shell-status-pill__label">{{ props.label }}</span>
    <span v-if="props.detail" :id="detailId" class="shell-status-pill__detail">
      {{ props.detail }}
    </span>
  </button>
</template>

<style scoped>
.shell-status-pill {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
  height: var(--shell-titlebar-control-h, 24px);
  max-width: 260px;
  padding: 0 10px 0 8px;
  border: 1px solid var(--shell-pill-edge, var(--ds-border));
  border-radius: 999px;
  background: var(--shell-pill-wash, transparent);
  color: var(--ds-text-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.shell-status-pill:hover {
  border-color: var(--shell-pill-dot, var(--ds-border-strong, var(--ds-border)));
}

.shell-status-pill:focus-visible {
  outline: 2px solid var(--ds-accent);
  outline-offset: 1px;
}

.shell-status-pill__dot {
  flex: 0 0 auto;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--shell-pill-dot, var(--ds-text-label));
}

.shell-status-pill__label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shell-status-pill--ok {
  --shell-pill-dot: var(--ds-status-success);
  --shell-pill-wash: var(--ds-status-success-wash);
}

.shell-status-pill--warn {
  --shell-pill-dot: var(--ds-status-warning);
  --shell-pill-wash: var(--ds-status-warning-wash);
  --shell-pill-edge: var(--ds-status-warning-edge);
}

.shell-status-pill--error {
  --shell-pill-dot: var(--ds-status-error);
  --shell-pill-wash: var(--ds-status-error-wash);
}

.shell-status-pill--busy {
  --shell-pill-dot: var(--ds-status-info);
}

/* idle: the neutral dot, no wash. */

.shell-status-pill__detail {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
