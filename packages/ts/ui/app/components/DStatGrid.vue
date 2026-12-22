<script setup lang="ts">
// `DStatGrid` — auto-filling grid container for `DStatTile`s:
// responsive `minmax(180px,1fr)` columns, compact
// gap. It owns only grid layout; tiles style themselves. Do NOT use for
// non-tile content (row lists → DRowList, cards → a DCard grid) and do
// NOT nest it inside another stat grid. Attributes fall through onto
// the root `<div>`.
// Consumes: no tokens — literal compact-density layout only (§1.4).
</script>

<template>
  <div class="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
    <slot />
  </div>
</template>
