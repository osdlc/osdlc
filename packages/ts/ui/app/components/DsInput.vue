<script setup lang="ts">
// @experimental
// `DsInput` — compact text input for pro-tool density (filter fields,
// inline edits, settings forms). Only `xs` (default) and `sm` sizes are
// offered — this is a compact tool, not a marketing form. Do NOT use for
// multi-line text (there is no `DsTextarea` yet — reach for `UTextarea`
// directly) or for option pickers (`DsSelect`).
// Consumes: neutral/outline Nuxt UI visuals, which this layer's app.config.ts
// makes the default for every form control — so `UInput` here pins no `color`
// or `variant` and a raw `UTextarea` elsewhere gets the same chrome.
//
// All native/UInput props (`placeholder`, `disabled`, `icon`, `type`,
// `autofocus`, …) fall through via attribute inheritance.
withDefaults(defineProps<{ size?: 'xs' | 'sm' }>(), { size: 'xs' })

const model = defineModel<string | number | undefined>()
</script>

<template>
  <UInput v-model="model" :size="size">
    <template v-if="$slots.leading" #leading><slot name="leading" /></template>
    <template v-if="$slots.trailing" #trailing><slot name="trailing" /></template>
  </UInput>
</template>
