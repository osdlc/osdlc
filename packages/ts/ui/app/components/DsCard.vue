<script setup lang="ts">
// @experimental
// `DsCard` — general-purpose content card: optional title/description
// header, default body slot, optional footer slot. Use for a single
// piece of grouped content (a summary block, a form section, a preview
// tile) that doesn't need DsSurfaceSection's uppercase-eyebrow header
// strip or DsDataState's loading/error machinery.
//
// Tier defaults to `flat`. Reach for `raised` only when nesting inside
// another flat surface (e.g. a card inside a headline panel). Never use
// `headline` here — that tier is DsSurface's hero-only affordance; if you
// need a hero card, compose `<DsSurface tier="headline">` directly.
//
// Do NOT use DsCard for settings-group panels with an eyebrow title (use
// DsSurfaceSection) or for loading/error/empty wrapping (use DsDataState).
//
// Consumes: surfaceClasses (dsSemantics).
import { computed } from 'vue'
import { surfaceClasses, type DsSize, type SurfaceTier } from '../utils/dsSemantics'

const props = withDefaults(
  defineProps<{
    title?: string
    description?: string
    tier?: Extract<SurfaceTier, 'flat' | 'raised'>
    size?: DsSize
  }>(),
  { title: undefined, description: undefined, tier: 'flat', size: 'sm' },
)

const cls = computed(() => surfaceClasses(props.tier))

const paddingClass = computed(() => {
  const map: Record<DsSize, string> = { xs: 'p-2.5', sm: 'p-4', md: 'p-5' }
  return map[props.size]
})
</script>

<template>
  <div :class="[cls, paddingClass, 'flex flex-col gap-3']">
    <div v-if="title || description || $slots.header" class="flex flex-col gap-0.5">
      <slot name="header">
        <h3 v-if="title" class="text-sm font-medium text-(--ds-text-primary)">{{ title }}</h3>
        <p v-if="description" class="text-xs text-(--ds-text-muted)">{{ description }}</p>
      </slot>
    </div>

    <div class="flex flex-col gap-3">
      <slot />
    </div>

    <div v-if="$slots.footer" class="pt-2 border-t border-(--ds-border-subtle)">
      <slot name="footer" />
    </div>
  </div>
</template>
