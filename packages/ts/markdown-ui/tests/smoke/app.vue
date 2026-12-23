<!-- The page `package-checks layer-smoke` builds in a scratch Nuxt app that extends the packed layer.
     It mounts `MdSurface` with a stub provider and the toolbar, so the build proves the component
     and its imports compile from the tarball. -->
<script setup lang="ts">
const body = ref('# Smoke\n\nSee [[Note]].\n')
const provider = {
  searchNotes: () => Promise.resolve([]),
  searchTags: () => Promise.resolve([]),
  resolveLink: (target: string) => ({ kind: 'missing' as const, display: target }),
  assetUrl: () => null,
}
</script>

<template>
  <UApp>
    <MdSurface v-model="body" mode="read" :provider="provider" toolbar />
  </UApp>
</template>
