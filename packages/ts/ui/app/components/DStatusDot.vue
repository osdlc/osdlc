<script setup lang="ts">
/**
 * DStatusDot — a small filled circle indicating a `StatusKind`, sized for
 * dense chrome (status bars, sidebar rails, list rows). It carries no
 * label — just presence + color — so pair it with adjacent text; when it
 * stands alone, pass `aria-label` at the call site for accessible meaning.
 *
 * Do NOT use this for status communication in body content — reach for
 * `DBadge` there. This is the compact 6–10px dot idiom only (zoo StatusBar /
 * instance-list idiom).
 *
 * Consumes: `--d-status-*` / `--d-text-muted` tokens (design-system.md §2).
 */
import { computed } from 'vue'
import type { DSize, StatusKind } from '../utils/dSemantics'

const props = withDefaults(
  defineProps<{
    /** Status this dot communicates. Defaults to 'neutral' (muted/off). */
    status?: StatusKind
    /** Dot diameter. 'sm' is the default everywhere. */
    size?: DSize
    /** Animate with a soft pulse — use sparingly, for "actively changing" states. */
    pulse?: boolean
  }>(),
  { status: 'neutral', size: 'sm', pulse: false },
)

const STATUS_VAR: Record<StatusKind, string> = {
  success: '--d-status-success',
  warning: '--d-status-warning',
  error: '--d-status-error',
  info: '--d-status-info',
  neutral: '--d-text-muted',
}

const SIZE_CLASS: Record<DSize, string> = {
  xs: 'size-1.5',
  sm: 'size-2',
  md: 'size-2.5',
}

const dotClass = computed(() => SIZE_CLASS[props.size])
const dotStyle = computed(() => ({ backgroundColor: `var(${STATUS_VAR[props.status]})` }))
</script>

<template>
  <span
    :class="['inline-block shrink-0 rounded-full', dotClass, pulse ? 'animate-pulse' : '']"
    :style="dotStyle"
  />
</template>
