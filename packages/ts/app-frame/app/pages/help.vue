<script setup lang="ts">
/**
 * `/help` — the manual's only address, and the container it is its own page in.
 *
 * The reader itself lives in `HelpSurface.vue` so both containers mount ONE
 * implementation; what is left here is the two cases where the route renders
 * as an ordinary page: a **help WINDOW** on the desktop
 * (`?win=surface&item=shell.help`), and a host that registered no surface for
 * this path. In a browser the middleware presents the reader as a modal
 * instead, and on a cold load it does so over this page — which is why the
 * body goes quiet rather than rendering a second reader underneath the dialog.
 *
 * This file copies `settings.vue`'s shape, deliberately: the second surface is
 * meant to cost a copy of the first, not a new mechanism.
 */
const route = useRoute()
const router = useRouter()
const overlay = useSurfaceOverlay()

/** True while the modal is presenting this very route over this page. */
const overlaid = computed(
  () => overlay.surface !== null && samePath(overlay.surface.path, route.path),
)

const query = computed(() =>
  Object.fromEntries(Object.entries(route.query).map(([key, value]) => [key, String(value ?? '')])),
)

function onQuery(next: Record<string, string>) {
  void router.replace({ query: next })
}
</script>

<template>
  <HelpSurface v-if="!overlaid" :query="query" @update:query="onQuery" />
  <!-- The stage behind a cold-loaded modal. Deliberately empty of content and
       deliberately NOT empty of chrome: the shell around it is the app the
       dialog is over. -->
  <div v-else class="help-behind" data-help-behind />
</template>

<style scoped>
.help-behind {
  height: 100%;
}
</style>
