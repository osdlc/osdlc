<script setup lang="ts">
// @experimental
// Registrant-side of the pane SECTION registry, and the exact analogue of
// <PaneContent>: it registers its default slot's render function as one named,
// collapsible section of `region` on mount and gives it up on unmount. It
// renders nothing in place — the content surfaces wherever the layout put a
// <PaneSectionStack :region>. Because the stored function is the slot's own
// render function, it closes over the registrant's setup scope and stays
// reactive to that scope's local state with no shared store.
//
// The title, icon and order are the REGISTRANT's, not the frame's: a section
// names itself, which is what lets one region carry several unrelated things
// without the layout knowing what any of them are.
import { onMounted, onUnmounted, useSlots, watch } from 'vue'
import type { PaneRegion } from '../composables/usePaneRegistry'
import {
  claimPaneSection,
  createPaneSectionToken,
  releasePaneSection,
  usePaneSections,
} from '../composables/usePaneSections'

const props = withDefaults(
  defineProps<{
    /** The region to stack into (e.g. 'secondary'). */
    region: PaneRegion
    /** Stable id, unique within `region`. Also the persisted collapse key. */
    sectionId: string
    /** The section's heading. */
    title: string
    /** Ascending sort key among the region's sections. */
    order?: number
    /** Optional heading icon (a `UIcon` name). */
    icon?: string
  }>(),
  { order: 0, icon: undefined },
)

const { sections } = usePaneSections()
const slots = useSlots()

/**
 * This instance's registration identity, so unmount releases only its own
 * entry when two pages register the same section id — the mount-before-unmount
 * race described at `PaneToken` in `../composables/usePaneRegistry.ts`.
 */
const token = createPaneSectionToken()

function claim(): void {
  claimPaneSection(sections, props.region, token, {
    id: props.sectionId,
    title: props.title,
    order: props.order,
    icon: props.icon,
    render: () => slots.default?.(),
  })
}

onMounted(claim)

// Re-claim when the section's own description changes without a remount — a
// title that follows page state, a reordering. A change of region or id moves
// the registration, so the slot it left has to be given up first.
watch(
  () => [props.region, props.sectionId, props.title, props.order, props.icon] as const,
  (_next, prev) => {
    const [prevRegion, prevId] = prev ?? []
    if (prevRegion !== undefined && (prevRegion !== props.region || prevId !== props.sectionId)) {
      releasePaneSection(sections, prevRegion, prevId!, token)
    }
    claim()
  },
)

onUnmounted(() => {
  // Only give up what is still ours — see `token` above.
  releasePaneSection(sections, props.region, props.sectionId, token)
})
</script>

<template>
  <!-- Registers into the layout's section stack; renders nothing here. -->
</template>
