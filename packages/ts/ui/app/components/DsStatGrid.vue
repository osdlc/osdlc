<script setup lang="ts">
// @experimental
// `DsStatGrid` — auto-filling grid container for `DsStatTile`s:
// responsive `minmax(180px,1fr)` columns, compact
// gap. It owns only grid layout; tiles style themselves. Do NOT use for
// non-tile content (row lists → DsRowList, cards → a DsCard grid) and do
// NOT nest it inside another stat grid. Attributes fall through onto
// the root `<div>`.
// Consumes: no tokens — literal compact-density layout only (§1.4).
</script>

<template>
  <div class="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
    <slot />
  </div>
</template>
