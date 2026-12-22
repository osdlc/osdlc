<script setup lang="ts">
// `DButton` — the only general-purpose action button. Callers state what
// the action MEANS via `intent`; visuals resolve in `dSemantics`. Do NOT
// use for icon-only actions (`DIconButton`), selection chips, or menu rows.
// Consumes: actionButtonProps.
//
// All other `UButton` props (`icon`, `loading`, `block`, `to`, …) fall
// through via attribute inheritance — pass them directly.
import { computed } from 'vue'
import { actionButtonProps, type ActionIntent, type DSize } from '../utils/dSemantics'

const props = withDefaults(
  defineProps<{ intent?: ActionIntent; size?: DSize; disabled?: boolean }>(),
  { intent: 'neutral', size: 'sm', disabled: false },
)
const mapped = computed(() => actionButtonProps(props.intent, props.size))
</script>

<template>
  <UButton v-bind="mapped" :disabled="disabled">
    <template v-if="$slots.leading" #leading><slot name="leading" /></template>
    <slot />
    <template v-if="$slots.trailing" #trailing><slot name="trailing" /></template>
  </UButton>
</template>
