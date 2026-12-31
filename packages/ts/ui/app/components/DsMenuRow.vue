<script setup lang="ts">
// @experimental
// `DsMenuRow` — a single selectable row inside a menu, popover, dropdown,
// or command palette (docs/guide/design-system.md §5). Renders as a full-width
// button with leading/trailing adornment slots; selected/hover wash is
// driven entirely by `--ds-*` tokens.
//
// Do NOT use for page navigation lists (build a nav-specific component)
// or as a standalone action button (use `DsButton`) — `DsMenuRow` exists
// only to live inside `DsMenu` / `DsCommandPalette` / `DsQuickPick`.
//
// Consumes: focusRingCompact, `--ds-bg-hover`, `--ds-accent-text`,
// `--ds-status-error`, `--ds-text-primary`, `--ds-radius-sm`,
// `--ds-control-h-*`.
import { computed } from 'vue'
import { focusRingCompact, type ActionIntent, type DsSize } from '../utils/dsSemantics'

const props = withDefaults(
  defineProps<{
    /** Marks this row as the current selection (checked item, active nav). */
    selected?: boolean
    disabled?: boolean
    /** `danger` for destructive rows (e.g. "Delete"); `neutral` otherwise. */
    intent?: Extract<ActionIntent, 'neutral' | 'danger'>
    size?: DsSize
  }>(),
  { selected: false, disabled: false, intent: 'neutral', size: 'sm' },
)

defineEmits<{ click: [event: MouseEvent] }>()

const SIZE_CLASSES: Record<DsSize, string> = {
  xs: 'h-(--ds-control-h-xs) px-2 text-xs gap-1.5',
  sm: 'h-(--ds-control-h-sm) px-2.5 text-xs gap-2',
  md: 'h-(--ds-control-h-md) px-3 text-sm gap-2',
}

const sizeClasses = computed(() => SIZE_CLASSES[props.size])

const toneClasses = computed(() => {
  if (props.intent === 'danger') {
    return props.selected
      ? 'bg-(--ds-status-error)/10 text-(--ds-status-error-ink)'
      : 'text-(--ds-status-error-ink) hover:bg-(--ds-status-error)/10'
  }
  return props.selected
    ? 'bg-(--ds-bg-hover) text-(--ds-accent-text)'
    : 'text-(--ds-text-primary) hover:bg-(--ds-bg-hover)'
})
</script>

<template>
  <button
    type="button"
    :disabled="disabled"
    class="flex w-full items-center justify-between rounded-(--ds-radius-sm) text-left transition-colors pointer-coarse:min-h-11 disabled:pointer-events-none disabled:opacity-40"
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
