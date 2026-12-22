<script setup lang="ts">
// @experimental
// `DsSelect` — compact single/multi option picker (settings rows, filter
// bars, inline pickers). Only `xs` (default) and `sm` sizes are offered —
// this is a compact tool, not a marketing form. Do NOT use for large
// searchable lists with async fetch (reach for `UInputMenu` directly) or
// for a handful of mutually-exclusive inline choices (a segmented
// control fits better there).
// Consumes: neutral/outline Nuxt UI visuals, which this layer's app.config.ts
// makes the default for every form control — so `USelect` here pins no `color`
// or `variant`.
//
// `items` follows `USelect`'s shape (array of primitives or
// `{ label, value, ... }` objects); all other `USelect` props
// (`placeholder`, `disabled`, `multiple`, `icon`, …) fall through via
// attribute inheritance.
import type { SelectItem, AcceptableValue } from '@nuxt/ui'

withDefaults(defineProps<{ items?: SelectItem[]; size?: 'xs' | 'sm' }>(), {
  items: () => [],
  size: 'xs',
})

const model = defineModel<AcceptableValue | undefined>()
</script>

<template>
  <USelect v-model="model" :items="items" :size="size" />
</template>
