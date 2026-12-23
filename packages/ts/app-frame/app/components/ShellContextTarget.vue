<script setup lang="ts">
// @experimental
// Wraps a slot with a `contextmenu` listener that opens the shared
// context-menu host for a given `type` + `subject`. `tag` makes this component
// BE the element it wraps (e.g. `tag="li"` inside a `<ul>`) rather than adding
// a wrapper that would break valid HTML nesting; attrs fall through to it.
withDefaults(
  defineProps<{
    type: string
    subject: unknown
    tag?: string
  }>(),
  { tag: 'div' },
)

const { openFor } = useContextMenu()
</script>

<template>
  <component
    :is="tag"
    @contextmenu.prevent="openFor(type, subject, $event.clientX, $event.clientY)"
  >
    <slot />
  </component>
</template>
