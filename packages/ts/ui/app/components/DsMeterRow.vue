<script setup lang="ts">
// @experimental
// `DsMeterRow` — one labelled row with a value and a 0–1 bar: a muscle's
// share of a session's volume, a macro against its target, a disk at 82%.
// The caller formats `value` — this component owns the bar, not the
// number's units.
//
// `fraction` is the bar's only input, already a ratio. `null` renders the
// empty track, which is what "no data yet" looks like and is not the same
// picture as `0`.
//
// Do NOT use for a headline number with no ratio behind it (`DsStatTile`),
// for a task's determinate progress (a `UProgress` is the right shape
// there), or as a chart — a column of meters is a bar chart drawn by
// hand, and §14a owns those.
//
// Consumes: statusFillVar (the fill is a `--ds-status-*` token, never a
// literal), `--ds-bg-chip`, `--ds-radius-pill`, `.ds-text-caption` (the whole
// row is caption-scale, so it follows `--ds-density-caption`), the text
// hierarchy.
import { computed } from 'vue'

import { statusFillVar, type StatusKind } from '../utils/dsSemantics'

const props = withDefaults(
  defineProps<{
    label: string
    /** Already formatted, units included. */
    value: string
    /** What a screen reader says in place of `value`, when the value is a mark such as "…". */
    valueText?: string
    /** 0–1, clamped. `null` renders an empty track. */
    fraction: number | null
    /** What the fill means. Reads the shared status vocabulary (§6). */
    status?: StatusKind
    /** Dim note to the right of the value. */
    caption?: string
    /** Track height: 4px (sm) or 6px (md). */
    size?: 'sm' | 'md'
  }>(),
  { status: 'neutral', valueText: undefined, caption: undefined, size: 'sm' },
)

const clamped = computed<number | null>(() =>
  props.fraction === null ? null : Math.min(1, Math.max(0, props.fraction)),
)

const fillStyle = computed(() => ({
  width: `${(clamped.value ?? 0) * 100}%`,
  backgroundColor: statusFillVar(props.status),
}))
</script>

<template>
  <div class="flex min-w-0 flex-col gap-1">
    <div class="flex min-w-0 items-baseline gap-2">
      <span class="ds-text-caption min-w-0 flex-1 truncate text-(--ds-text-secondary)">
        {{ label }}
      </span>
      <span
        class="ds-text-caption shrink-0 font-medium tabular-nums text-(--ds-text-primary)"
        :aria-hidden="valueText ? 'true' : undefined"
      >
        {{ value }}
      </span>
      <span v-if="valueText" class="sr-only">{{ valueText }}</span>
      <span v-if="caption" class="ds-text-caption shrink-0 text-(--ds-text-muted)">
        {{ caption }}
      </span>
    </div>
    <div
      class="w-full overflow-hidden rounded-(--ds-radius-pill) bg-(--ds-bg-chip)"
      :class="size === 'md' ? 'h-1.5' : 'h-1'"
      role="progressbar"
      :aria-label="label"
      aria-valuemin="0"
      aria-valuemax="1"
      :aria-valuenow="clamped ?? undefined"
      :aria-valuetext="valueText ?? value"
    >
      <div
        v-if="clamped !== null"
        class="h-full rounded-(--ds-radius-pill) transition-[width] duration-200 ease-out motion-reduce:transition-none"
        :style="fillStyle"
      />
    </div>
  </div>
</template>
