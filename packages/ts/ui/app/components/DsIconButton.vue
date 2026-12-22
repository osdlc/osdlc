<script setup lang="ts">
// @experimental
// `DsIconButton` — a square, icon-only action button (toolbar buttons,
// status-bar controls, row actions). Callers state what the action MEANS
// via `intent`, and MUST supply `ariaLabel` since there is no visible
// text for assistive tech. Do NOT use for actions that also carry a text
// label — use `DsButton` with a `leading`/`trailing` icon slot instead.
// Consumes: actionButtonProps.
import { computed } from 'vue'
import { actionButtonProps, type ActionIntent, type DsSize } from '../utils/dsSemantics'

const props = withDefaults(
  defineProps<{
    icon: string
    ariaLabel: string
    intent?: ActionIntent
    size?: DsSize
    disabled?: boolean
  }>(),
  { intent: 'neutral', size: 'sm', disabled: false },
)
const mapped = computed(() => actionButtonProps(props.intent, props.size))
</script>

<template>
  <UButton v-bind="mapped" square :icon="icon" :disabled="disabled" :aria-label="ariaLabel" />
</template>
