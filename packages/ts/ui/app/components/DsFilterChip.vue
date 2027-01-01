<script setup lang="ts">
// @experimental
// `DsFilterChip` — a toggleable filter/selection pill. Caller owns the `selected` set and toggles it on `@click`; this
// component only renders the on/off visual. Do NOT use for destructive or
// navigational actions — reach for `DsButton` (intent-driven) instead; a
// filter chip's only "intent" is selected vs. unselected.
// Consumes: focusRingCompact, `--ds-accent` / `--ds-bg-*` / `--ds-border` and
// `--ds-control-h-*` tokens. Renders a plain `<button>` — a pill needs no
// behaviour `UButton` would add, and going through it would mean passing
// Nuxt UI `color`/`variant` literals this layer does not own.
import { computed } from 'vue'
import { focusRingCompact, type DsSize } from '../utils/dsSemantics'

const props = withDefaults(
  defineProps<{
    selected: boolean
    /** 'pill' (rounded-full, default) or 'filled' (`--ds-radius-xs`, denser label chip). */
    variant?: 'pill' | 'filled'
    size?: DsSize
    disabled?: boolean
  }>(),
  { variant: 'pill', size: 'sm', disabled: false },
)

defineEmits<{ click: [event: MouseEvent] }>()

const shapeClass = computed(() =>
  props.variant === 'pill' ? 'rounded-full' : 'rounded-(--ds-radius-xs)',
)

const stateClass = computed(() =>
  props.selected
    ? 'border-(--ds-accent)/40 bg-(--ds-accent)/15 text-(--ds-accent-text)'
    : 'border-(--ds-border) bg-(--ds-bg-surface) text-(--ds-text-secondary) hover:bg-(--ds-bg-hover)',
)

/**
 * A `pill` takes the control height for its size, so a chip row lines up
 * with the inputs and steppers beside it in a form. `filled` stays sized by
 * its padding: it is the dense label chip, and a label chip pinned to a
 * control height would tower over the text it annotates.
 */
const sizeClass = computed(() => {
  const padding = {
    xs: 'px-2 py-0.5 text-[11px]',
    sm: 'px-2.5 py-1 text-xs',
    md: 'px-3 py-1.5 text-sm',
  }[props.size]
  // Grown on a touch screen, where chips wrap into rows that a taller touch area would overlap.
  if (props.variant === 'filled') return `${padding} pointer-coarse:min-h-9`
  const height = {
    xs: 'h-(--ds-control-h-xs)',
    sm: 'h-(--ds-control-h-sm)',
    md: 'h-(--ds-control-h-md)',
  }[props.size]
  return `${padding} ${height}`
})
</script>

<template>
  <button
    type="button"
    class="inline-flex items-center gap-1 border font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50"
    :class="[shapeClass, stateClass, sizeClass, focusRingCompact]"
    :disabled="disabled"
    :aria-pressed="selected"
    @click="$emit('click', $event)"
  >
    <slot />
  </button>
</template>
