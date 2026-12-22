<script setup lang="ts">
// @experimental
// Layout-side of the pane registry. Rendered by the layout inside a pane
// region; displays whatever content a descendant page registered for `region`,
// or nothing when the region is empty. The registered function is rendered as a
// functional component (`<component :is>`), so it re-renders on its own whenever
// the page's local state it closes over changes — no store, no prop threading.
import { computed } from 'vue'
import { usePaneRegistry, type PaneRegion } from '../composables/usePaneRegistry'

const props = defineProps<{ region: PaneRegion }>()
const registry = usePaneRegistry()

// Tracks the reactive registry key: re-evaluates when a PaneContent registers
// or clears this region.
const content = computed(() => registry[props.region])
</script>

<template>
  <component :is="content" v-if="content" />
</template>
