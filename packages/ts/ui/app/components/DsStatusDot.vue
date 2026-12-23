<script setup lang="ts">
// @experimental
/**
 * DsStatusDot — a small filled circle indicating a `StatusKind`, sized for
 * dense chrome (status bars, sidebar rails, list rows). It carries no
 * label — just presence + color — so pair it with adjacent text; when it
 * stands alone, pass `aria-label` at the call site for accessible meaning;
 * with one the dot is a named image (`role="img"`).
 *
 * Do NOT use this for status communication in body content — reach for
 * `DsBadge` there. This is the compact 6–10px dot idiom only (a status bar or an instance list).
 *
 * Consumes: `--ds-status-*` / `--ds-text-muted` tokens (design-system.md §2).
 */
import { computed } from 'vue'
import type { DsSize, StatusKind } from '../utils/dsSemantics'

const props = withDefaults(
  defineProps<{
    /** Status this dot communicates. Defaults to 'neutral' (muted/off). */
    status?: StatusKind
    /** Dot diameter. 'sm' is the default everywhere. */
    size?: DsSize
    /** Animate with a soft pulse — use sparingly, for "actively changing" states. */
    pulse?: boolean
  }>(),
  { status: 'neutral', size: 'sm', pulse: false },
)

const STATUS_VAR: Record<StatusKind, string> = {
  success: '--ds-status-success',
  warning: '--ds-status-warning',
  error: '--ds-status-error',
  info: '--ds-status-info',
  neutral: '--ds-text-muted',
}

const SIZE_CLASS: Record<DsSize, string> = {
  xs: 'size-1.5',
  sm: 'size-2',
  md: 'size-2.5',
}

const dotClass = computed(() => SIZE_CLASS[props.size])
const dotStyle = computed(() => ({ backgroundColor: `var(${STATUS_VAR[props.status]})` }))
</script>

<template>
  <span
    :role="$attrs['aria-label'] ? 'img' : undefined"
    :class="['inline-block shrink-0 rounded-full', dotClass, pulse ? 'animate-pulse' : '']"
    :style="dotStyle"
  />
</template>
