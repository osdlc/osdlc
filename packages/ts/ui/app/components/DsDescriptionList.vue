<script setup lang="ts">
// @experimental
// `DsDescriptionList` — a real `<dl>` for detail surfaces: a nutrient panel,
// an observation's readings, an activity's summary. Term on the left,
// value on the right, an optional muted note under the value.
//
// Do NOT use for editable fields (`DsFieldRow` is the form-column layout) or
// for tabular data with a repeating row shape (`DsTable`). This is a
// read-only list of term/value pairs, which is what `<dl>` means.
//
// `columns` is a maximum, not a fixed grid: the list collapses to one column
// on a narrow surface, so a two-column nutrient panel still reads on a phone.
//
// Consumes: `--ds-text-*`, `--ds-border-subtle` tokens.
import { computed } from 'vue'

export interface DsDescriptionItem {
  term: string
  value: string
  /** What a screen reader says in place of `value`, when the value is a mark such as "…". */
  label?: string
  /** A muted line under the value — a source, a unit, a caveat. */
  note?: string
}

const props = withDefaults(
  defineProps<{
    items: DsDescriptionItem[]
    /** Column count on a wide surface. Collapses to one when narrow. */
    columns?: 1 | 2 | 3
  }>(),
  { columns: 1 },
)

const COLUMN_CLASSES: Record<1 | 2 | 3, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 sm:grid-cols-2',
  3: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
}

const gridClass = computed(() => COLUMN_CLASSES[props.columns])
</script>

<template>
  <dl class="m-0 grid gap-x-6 gap-y-2" :class="gridClass">
    <div
      v-for="item in items"
      :key="item.term"
      class="flex min-w-0 items-baseline justify-between gap-3 border-b border-(--ds-border-subtle) pb-1.5"
    >
      <dt class="shrink-0 text-xs text-(--ds-text-secondary)">{{ item.term }}</dt>
      <dd class="m-0 min-w-0 text-right">
        <span
          class="text-xs tabular-nums text-(--ds-text-primary)"
          :aria-hidden="item.label ? 'true' : undefined"
        >
          {{ item.value }}
        </span>
        <span v-if="item.label" class="sr-only">{{ item.label }}</span>
        <span v-if="item.note" class="block text-[11px] text-(--ds-text-muted)">
          {{ item.note }}
        </span>
      </dd>
    </div>
  </dl>
</template>
