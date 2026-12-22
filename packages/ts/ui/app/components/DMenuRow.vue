<script setup lang="ts">
// `DMenuRow` — a single selectable row inside a menu, popover, dropdown,
// or command palette (docs/design-system.md §5). Renders as a full-width
// button with leading/trailing adornment slots; selected/hover wash is
// driven entirely by `--d-*` tokens.
//
// Do NOT use for page navigation lists (build a nav-specific component)
// or as a standalone action button (use `DButton`) — `DMenuRow` exists
// only to live inside `DMenu` / `DCommandPalette` / `DQuickPick`.
//
// Consumes: focusRingCompact, `--d-bg-hover`, `--d-accent-text`,
// `--d-status-error`, `--d-text-primary`, `--d-radius-sm`,
// `--d-control-h-*`.
import { computed } from 'vue'
import { focusRingCompact, type ActionIntent, type DSize } from '../utils/dSemantics'

const props = withDefaults(
  defineProps<{
    /** Marks this row as the current selection (checked item, active nav). */
    selected?: boolean
    disabled?: boolean
    /** `danger` for destructive rows (e.g. "Delete"); `neutral` otherwise. */
    intent?: Extract<ActionIntent, 'neutral' | 'danger'>
    size?: DSize
  }>(),
  { selected: false, disabled: false, intent: 'neutral', size: 'sm' },
)

defineEmits<{ click: [event: MouseEvent] }>()

const SIZE_CLASSES: Record<DSize, string> = {
  xs: 'h-(--d-control-h-xs) px-2 text-xs gap-1.5',
  sm: 'h-(--d-control-h-sm) px-2.5 text-xs gap-2',
  md: 'h-(--d-control-h-md) px-3 text-sm gap-2',
}

const sizeClasses = computed(() => SIZE_CLASSES[props.size])

const toneClasses = computed(() => {
  if (props.intent === 'danger') {
    return props.selected
      ? 'bg-(--d-status-error)/10 text-(--d-status-error-ink)'
      : 'text-(--d-status-error-ink) hover:bg-(--d-status-error)/10'
  }
  return props.selected
    ? 'bg-(--d-bg-hover) text-(--d-accent-text)'
    : 'text-(--d-text-primary) hover:bg-(--d-bg-hover)'
})
</script>

<template>
  <button
    type="button"
    :disabled="disabled"
    class="flex w-full items-center justify-between rounded-(--d-radius-sm) text-left transition-colors disabled:pointer-events-none disabled:opacity-40"
    :class="[sizeClasses, toneClasses, focusRingCompact]"
    @click="$emit('click', $event)"
  >
    <span class="inline-flex min-w-0 flex-1 items-center gap-2 truncate">
      <slot name="leading" />
      <span class="truncate"><slot /></span>
    </span>
    <span v-if="$slots.trailing" class="inline-flex shrink-0 items-center">
      <slot name="trailing" />
    </span>
  </button>
</template>
