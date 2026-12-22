<script setup lang="ts">
// @experimental
// `DsBadge` — status chip for compact state labels (list rows, table
// cells, headers). Callers state what the state MEANS via `status`;
// visuals resolve in `dsSemantics`. Defaults its label to
// `STATUS_LABELS[status]` — pass a default slot to override with a
// domain-specific label (e.g. a VM status string) while keeping
// the color mapped through `status`. Do NOT use for a live/blinking
// indicator with no text (`DsStatusDot`) or for action buttons.
// Consumes: STATUS_COLORS, STATUS_LABELS.
import { computed } from 'vue'
import type { BadgeProps } from '@nuxt/ui'
import { STATUS_COLORS, STATUS_LABELS, type StatusKind, type DsSize } from '../utils/dsSemantics'

const props = withDefaults(defineProps<{ status?: StatusKind; size?: DsSize }>(), {
  status: 'neutral',
  size: 'sm',
})

const color = computed(() => STATUS_COLORS[props.status] as BadgeProps['color'])
const label = computed(() => STATUS_LABELS[props.status])
</script>

<template>
  <UBadge :color="color" variant="subtle" :size="size">
    <slot>{{ label }}</slot>
  </UBadge>
</template>
