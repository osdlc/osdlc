<script setup lang="ts">
// @experimental
// `DsChipChoice` — a row of chips for a small closed set: set type, meal slot,
// RPE 6–10, lap kind. The whole row is ONE tab stop; `←`/`→` move between
// chips and `Space` (or `Enter`) toggles the focused one. Tabbing through
// eight chips to reach the ninth is the thing this avoids.
//
// Do NOT use for a long or open list (`DsQuickPick`), for a settings-row
// dropdown (`DsSelect`), or for a single on/off (a switch). Past roughly a
// dozen options a chip row stops being scannable and a picker is faster.
//
// `multiple` changes the model type: a single choice is a `string | null`, a
// multiple choice is a `string[]`. The ARIA does not change with it. The row
// is a group of toggle buttons either way, each carrying `aria-pressed` from
// `DsFilterChip`; a radiogroup would need `aria-checked` on the same elements,
// and an element cannot honestly be both.
//
// Consumes: DsFilterChip, `--ds-*` tokens via that component.
import { computed, ref, watch } from 'vue'

import DsFilterChip from './DsFilterChip.vue'
import type { DsSize } from '../utils/dsSemantics'

export interface DsChipOption {
  value: string
  label: string
  disabled?: boolean
}

const props = withDefaults(
  defineProps<{
    options: DsChipOption[]
    /** Several chips at once, and a `string[]` model. */
    multiple?: boolean
    /** Accessible name for the row. */
    label: string
    size?: DsSize
    disabled?: boolean
  }>(),
  { multiple: false, size: 'sm', disabled: false },
)

const model = defineModel<string | string[] | null>({ default: null })

const rowEl = ref<HTMLElement | null>(null)

const selected = computed<string[]>(() => {
  if (Array.isArray(model.value)) return model.value
  return model.value === null ? [] : [model.value]
})

/**
 * The chip the arrows (or a click) last moved to, or -1 for none yet. The
 * tab stop itself is `tabStop` below, which falls back from this.
 */
const focusedIndex = ref(-1)

function canFocus(index: number): boolean {
  const option = props.options[index]
  return option !== undefined && !props.disabled && !option.disabled
}

/**
 * Which chip the single tab stop lands on: the one the arrows moved to, else
 * the chosen chip so tabbing in lands on the current answer rather than always
 * on the first option, else the first chip that can take focus. A disabled
 * chip is never the tab stop, since Tab cannot reach it.
 */
const tabStop = computed<number>(() => {
  if (canFocus(focusedIndex.value)) return focusedIndex.value
  const chosen = props.options.findIndex((option) => selected.value.includes(option.value))
  if (canFocus(chosen)) return chosen
  const first = props.options.findIndex((_, index) => canFocus(index))
  return first === -1 ? Math.max(0, chosen) : first
})

// When the options or the answer change while focus is outside the row, drop
// the remembered chip so the tab stop follows the new answer. While focus is
// inside, the person is arrowing or clicking and the stop stays with them.
// Watched by content, not reference: a parent passing an inline array literal
// hands over a new array on every render, and that is not a change.
watch(
  [
    () => props.options.map((option) => option.value).join('\u0001'),
    () => selected.value.join('\u0001'),
  ],
  () => {
    if (!rowEl.value?.contains(document.activeElement)) focusedIndex.value = -1
  },
)

function isSelected(option: DsChipOption): boolean {
  return selected.value.includes(option.value)
}

function toggle(option: DsChipOption): void {
  if (props.disabled || option.disabled) return
  if (props.multiple) {
    const next = isSelected(option)
      ? selected.value.filter((value) => value !== option.value)
      : [...selected.value, option.value]
    model.value = next
    return
  }
  // Single choice: picking the selected chip again clears it. A closed set
  // with no "none" chip otherwise has no way back to unset.
  model.value = isSelected(option) ? null : option.value
}

function focusChip(index: number): void {
  focusedIndex.value = index
  const chips = rowEl.value?.querySelectorAll('button')
  chips?.[index]?.focus()
}

/** Focus the next chip that can take focus, `step` away from the tab stop, wrapping. */
function move(step: number): void {
  const count = props.options.length
  for (let i = 1; i <= count; i++) {
    const index = (((tabStop.value + step * i) % count) + count) % count
    if (canFocus(index)) return focusChip(index)
  }
}

/** Focus the first (`step` 1) or last (`step` -1) chip that can take focus. */
function focusEnd(step: 1 | -1): void {
  const count = props.options.length
  for (let i = 0; i < count; i++) {
    const index = step === 1 ? i : count - 1 - i
    if (canFocus(index)) return focusChip(index)
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    event.preventDefault()
    move(1)
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    event.preventDefault()
    move(-1)
  } else if (event.key === 'Home') {
    event.preventDefault()
    focusEnd(1)
  } else if (event.key === 'End') {
    event.preventDefault()
    focusEnd(-1)
  }
  // Space and Enter are deliberately absent: the chip is a real `<button>`,
  // which already fires `click` on both. Handling them here would toggle twice.
}
</script>

<template>
  <div
    ref="rowEl"
    class="flex flex-wrap items-center gap-1.5"
    role="group"
    :aria-label="label"
    @keydown="onKeydown"
  >
    <DsFilterChip
      v-for="(option, index) in options"
      :key="option.value"
      :selected="isSelected(option)"
      :size="size"
      :disabled="disabled || option.disabled"
      :tabindex="index === tabStop ? 0 : -1"
      @click="toggle(option)"
      @focus="focusedIndex = index"
    >
      {{ option.label }}
    </DsFilterChip>
  </div>
</template>
