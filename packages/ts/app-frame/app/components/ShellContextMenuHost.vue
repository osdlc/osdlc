<script setup lang="ts">
// @experimental
// Mounted ONCE (in layouts/default.vue), renders the single `DsContextMenu`
// bound to `useContextMenu()`'s shared open-state. `DsContextMenu` already
// Teleports its rendered output to `body` internally, so this host does
// NOT need its own `<Teleport>` — it just needs to live once, anywhere,
// in the component tree.
const { state, dispatch } = useContextMenu()
</script>

<template>
  <DsContextMenu
    v-model="state.open"
    :x="state.x"
    :y="state.y"
    :groups="state.groups"
    @select="dispatch"
  />
</template>
