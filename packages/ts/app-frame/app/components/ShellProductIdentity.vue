<script setup lang="ts">
// @experimental
/**
 * The product's identity at the title bar's leading edge, for a one-experience
 * product (`profile.preset: 'single-experience'`): an optional mark and the
 * product's name. It replaces the workbench's vault switcher there.
 */
const props = defineProps<{
  name: string
  /** An icon name; omitted draws the name alone. */
  icon?: string
}>()
</script>

<template>
  <div class="shell-identity" data-shell-identity>
    <UIcon v-if="props.icon" :name="props.icon" class="shell-identity__mark" aria-hidden="true" />
    <span class="shell-identity__name">{{ props.name }}</span>
  </div>
</template>

<style scoped>
.shell-identity {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--ds-text-primary);
  font-size: 13px;
  font-weight: 600;
}

.shell-identity__mark {
  width: 16px;
  height: 16px;
  color: var(--ds-accent-text);
}

.shell-identity__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
