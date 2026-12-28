<script setup lang="ts">
// @experimental
// `DsDataGridSummary` — one summary of `DsDataGrid`: its name and its value on
// one line. Too narrow for both, only the value shows, and hovering shows both.
// The grid formats the value and owns the cell; `--ds-grid-align` aligns this.
// Consumes: `--ds-*` tokens.
defineProps<{ name: string; text: string }>()
</script>

<template>
  <span class="dgs" :title="`${name} ${text}`">
    <span class="dgs__name">{{ name }}</span>
    {{ ' ' }}
    <span class="dgs__value">{{ text }}</span>
  </span>
</template>

<style scoped>
/*
 * The name and the value share a line while both fit. Too narrow, they wrap,
 * and `wrap-reverse` puts the value's line on top: the name's line is cut off.
 */
.dgs {
  display: flex;
  flex: 1;
  flex-wrap: wrap-reverse;
  align-content: flex-end;
  justify-content: var(--ds-grid-align, start);
  column-gap: 4px;
  min-width: 0;
  height: 18px;
  overflow: hidden;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
}
.dgs__name {
  color: var(--ds-text-muted);
  font-weight: 400;
}
.dgs__value {
  min-width: 0;
  overflow: hidden;
  color: var(--ds-text-primary);
  font-weight: 600;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}
</style>
