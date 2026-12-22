<script setup lang="ts">
// `DFilterChip` — a toggleable filter/selection pill (pumice `FilterChip`
// idiom). Caller owns the `selected` set and toggles it on `@click`; this
// component only renders the on/off visual. Do NOT use for destructive or
// navigational actions — reach for `DButton` (intent-driven) instead; a
// filter chip's only "intent" is selected vs. unselected.
// Consumes: focusRingCompact, `--d-accent` / `--d-bg-*` / `--d-border` and
// `--d-control-h-*` tokens. Renders a plain `<button>` — a pill needs no
// behaviour `UButton` would add, and going through it would mean passing
// Nuxt UI `color`/`variant` literals this layer does not own.
import { computed } from 'vue'
import { focusRingCompact, type DSize } from '../utils/dSemantics'

const props = withDefaults(
  defineProps<{
    selected: boolean
    /** 'pill' (rounded-full, default) or 'filled' (`--d-radius-xs`, denser label chip). */
    variant?: 'pill' | 'filled'
    size?: DSize
    disabled?: boolean
  }>(),
  { variant: 'pill', size: 'sm', disabled: false },
)

defineEmits<{ click: [event: MouseEvent] }>()

const shapeClass = computed(() =>
  props.variant === 'pill' ? 'rounded-full' : 'rounded-(--d-radius-xs)',
)

const stateClass = computed(() =>
  props.selected
    ? 'border-(--d-accent)/40 bg-(--d-accent)/15 text-(--d-accent-text)'
    : 'border-(--d-border) bg-(--d-bg-surface) text-(--d-text-secondary) hover:bg-(--d-bg-hover)',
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
  if (props.variant === 'filled') return padding
  const height = {
    xs: 'h-(--d-control-h-xs)',
    sm: 'h-(--d-control-h-sm)',
    md: 'h-(--d-control-h-md)',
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
