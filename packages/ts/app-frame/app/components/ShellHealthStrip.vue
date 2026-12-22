<script setup lang="ts">
// @experimental
// Row of status pills, one per subsystem. Presentational only.
//
// Uses inline hex colors plus a local scoped `.dot` class rather than the
// design-system ui layer's `DsStatusDot`.
type HealthState = 'ok' | 'warn' | 'down'

defineProps<{
  items: Array<{ label: string; state: HealthState; detail?: string }>
}>()

const stateColor: Record<HealthState, string> = {
  ok: '#3fb27f',
  warn: '#e0af68',
  down: '#f7768e',
}
</script>

<template>
  <div class="health-strip">
    <span v-for="item in items" :key="item.label" class="health-item" :title="item.detail">
      <span class="dot" :style="{ background: stateColor[item.state] }" />
      <span>{{ item.label }}</span>
      <span v-if="item.detail" class="health-detail text-(--ds-text-secondary)">
        {{ item.detail }}
      </span>
    </span>
  </div>
</template>

<style scoped>
.health-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.health-item {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  background: var(--ds-bg-surface);
  border: 1px solid var(--ds-border);
  border-radius: 999px;
  padding: 4px 12px;
  font-size: 12.5px;
}
.health-detail {
  font-size: 12px;
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex: none;
}
</style>
