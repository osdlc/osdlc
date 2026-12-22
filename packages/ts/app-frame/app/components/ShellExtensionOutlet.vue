<script setup lang="ts">
// @experimental
// Renders whatever other experiences contributed into a named extension
// point. In the composite product the outlet fills up; in a standalone
// product it may render nothing — same code, both shapes.
const props = defineProps<{ point: string }>()
const contributions = useExtensionPoint(props.point)
</script>

<template>
  <div class="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
    <component
      :is="contribution.component as any"
      v-for="contribution in contributions"
      :key="contribution.id"
    />
    <slot v-if="contributions.length === 0" name="empty" />
  </div>
</template>
