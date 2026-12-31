<script setup lang="ts">
// @experimental
// `MdModeToggle` — the segmented view-mode control. A segmented control
// rather than one toggle, because there are three modes and a two-state
// toggle cannot reach the third.
import { MD_MODES, type MdMode } from '../utils/mdTypes'

const props = withDefaults(
  defineProps<{
    modelValue: MdMode
    /** Which modes to offer, in order. */
    modes?: MdMode[]
    /** Modes greyed out, keyed to a tooltip reason (e.g. `live` on a large file). */
    disabled?: Partial<Record<MdMode, string>>
  }>(),
  { modes: () => [...MD_MODES], disabled: () => ({}) },
)

const emit = defineEmits<{ 'update:modelValue': [mode: MdMode] }>()

const META: Record<MdMode, { label: string; icon: string }> = {
  read: { label: 'Reading', icon: 'i-lucide-book-open' },
  live: { label: 'Live', icon: 'i-lucide-pencil' },
  source: { label: 'Source', icon: 'i-lucide-code' },
}

function select(mode: MdMode) {
  if (props.disabled[mode] !== undefined || mode === props.modelValue) return
  emit('update:modelValue', mode)
}
</script>

<template>
  <div
    class="inline-flex items-center gap-1 rounded-(--ds-radius-sm) border border-(--ds-border) p-0.5"
    role="group"
    aria-label="View mode"
    data-testid="md-mode-toggle"
  >
    <button
      v-for="mode in modes"
      :key="mode"
      type="button"
      class="touch-target flex items-center gap-1 rounded-(--ds-radius-xs) px-1.5 py-0.5 text-[11px] disabled:cursor-not-allowed disabled:opacity-50"
      :class="
        modelValue === mode
          ? 'bg-(--ds-accent)/12 text-(--ds-text-primary)'
          : 'text-(--ds-text-muted) hover:text-(--ds-text-primary)'
      "
      :aria-pressed="modelValue === mode"
      :data-mode="mode"
      :disabled="disabled[mode] !== undefined"
      :title="disabled[mode]"
      @click="select(mode)"
    >
      <UIcon :name="META[mode].icon" class="size-3" />
      {{ META[mode].label }}
    </button>
  </div>
</template>
