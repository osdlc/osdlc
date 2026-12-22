<script setup lang="ts">
// @experimental
// `DsKbd` — a keyboard-shortcut chip (command palette rows, tooltips,
// menu trailing hints). Renders one physical key or symbol per instance;
// compose multiple `DsKbd`s with a literal "+" between them for chords
// (e.g. `<DsKbd value="meta" /><span>+</span><DsKbd>K</DsKbd>`). Do NOT use
// for arbitrary inline code — reach for a `<code>` element there.
// Consumes: UKbd (Nuxt UI resolves platform-aware glyphs for `value`
// keys like 'meta' / 'shift' / 'enter'). Only `sm` (default) and `md`
// sizes are offered — `UKbd` has no `xs` step, and this chrome is
// already the compact end of the scale.
withDefaults(defineProps<{ value?: string; size?: 'sm' | 'md' }>(), { size: 'sm' })
</script>

<template>
  <UKbd :value="value" :size="size">
    <slot />
  </UKbd>
</template>
