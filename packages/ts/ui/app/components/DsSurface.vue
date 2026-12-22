<script setup lang="ts">
// @experimental
// `DsSurface` — the generic surface-tier container (design-system.md §1.3,
// §5). Wraps content in the flat/raised/headline/overlay treatment via
// `surfaceClasses`.
//
// Tier discipline: default to `flat`. Use `raised` for a nested grouping
// step inside a flat parent. `headline` is a HERO — at most one per screen.
// `overlay` is reserved for floating chrome (menus, dialogs, toasts) — do
// not use it for rooted page content.
//
// Do NOT use DsSurface for a bare list row or an interactive control —
// it renders no interaction affordances (no hover/focus states). For a
// clickable card, wrap DsSurface content in your own button/link and
// apply `focusRing` there.
//
// Consumes: surfaceClasses (dsSemantics).
import { computed } from 'vue'
import { surfaceClasses, type SurfaceTier } from '../utils/dsSemantics'

const props = withDefaults(defineProps<{ tier?: SurfaceTier }>(), {
  tier: 'flat',
})

const cls = computed(() => surfaceClasses(props.tier))
</script>

<template>
  <div :class="cls">
    <slot />
  </div>
</template>
