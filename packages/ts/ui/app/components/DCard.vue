<script setup lang="ts">
// `DCard` — general-purpose content card: optional title/description
// header, default body slot, optional footer slot. Use for a single
// piece of grouped content (a summary block, a form section, a preview
// tile) that doesn't need DSurfaceSection's uppercase-eyebrow header
// strip or DDataState's loading/error machinery.
//
// Tier defaults to `flat`. Reach for `raised` only when nesting inside
// another flat surface (e.g. a card inside a headline panel). Never use
// `headline` here — that tier is DSurface's hero-only affordance; if you
// need a hero card, compose `<DSurface tier="headline">` directly.
//
// Do NOT use DCard for settings-group panels with an eyebrow title (use
// DSurfaceSection) or for loading/error/empty wrapping (use DDataState).
//
// Consumes: surfaceClasses (dSemantics).
import { computed } from 'vue'
import { surfaceClasses, type DSize, type SurfaceTier } from '../utils/dSemantics'

const props = withDefaults(
  defineProps<{
    title?: string
    description?: string
    tier?: Extract<SurfaceTier, 'flat' | 'raised'>
    size?: DSize
  }>(),
  { title: undefined, description: undefined, tier: 'flat', size: 'sm' },
)

const cls = computed(() => surfaceClasses(props.tier))

const paddingClass = computed(() => {
  const map: Record<DSize, string> = { xs: 'p-2.5', sm: 'p-4', md: 'p-5' }
  return map[props.size]
})
</script>

<template>
  <div :class="[cls, paddingClass, 'flex flex-col gap-3']">
    <div v-if="title || $slots.header" class="flex flex-col gap-0.5">
      <slot name="header">
        <h3 class="text-sm font-medium text-(--d-text-primary)">{{ title }}</h3>
        <p v-if="description" class="text-xs text-(--d-text-muted)">{{ description }}</p>
      </slot>
    </div>

    <div class="flex flex-col gap-3">
      <slot />
    </div>

    <div v-if="$slots.footer" class="pt-2 border-t border-(--d-border-subtle)">
      <slot name="footer" />
    </div>
  </div>
</template>
