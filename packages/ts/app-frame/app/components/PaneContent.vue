<script setup lang="ts">
// @experimental
// Page-side of the pane registry. Placed inside a routed page's default region;
// registers its default slot's render function into the registry entry for
// `region` on mount and clears it on unmount (navigating away). Renders nothing
// in place — the content surfaces wherever the layout put a <PaneOutlet
// :region>. Because the stored function is the slot's own render function, it
// closes over the page's setup scope and stays reactive to the page's local
// state with no shared store.
import { onMounted, onUnmounted, watch, useSlots } from 'vue'
import {
  claimPaneRegion,
  createPaneToken,
  releasePaneRegion,
  setPaneTitle,
  usePaneRegistry,
  usePaneTitleRegistry,
  type PaneRegion,
} from '../composables/usePaneRegistry'

// `title` is an optional per-view override for the region's pane header/rail.
// Omitting it leaves the pane's base title in place.
const props = defineProps<{ region: PaneRegion; title?: string }>()
const registry = usePaneRegistry()
const titles = usePaneTitleRegistry()
const slots = useSlots()

/**
 * This instance's registration identity. Vue mounts the incoming page before
 * unmounting the outgoing one, so unmount must clear only its own entry, not a
 * successor's — see `PaneToken` in `../composables/usePaneRegistry.ts`.
 */
const token = createPaneToken()

onMounted(() => {
  claimPaneRegion(registry, titles, props.region, token, () => slots.default?.(), props.title)
})

// Keep the registered title in sync when the page's `title` changes without a
// remount (e.g. the entity browser switching `:type` on the same component).
watch(
  () => props.title,
  (title) => setPaneTitle(registry, titles, props.region, token, title),
)

onUnmounted(() => {
  // Only clear what is still ours — see `token` above.
  releasePaneRegion(registry, titles, props.region, token)
})
</script>

<template>
  <!-- Registers into the layout's pane region; renders nothing here. -->
</template>
