<script setup lang="ts">
/**
 * `/settings` — a real route, and the ONLY address Settings has.
 *
 * The surface itself lives in `SettingsSurface.vue` so that both containers
 * mount ONE implementation of it (see that file's header). What is left here is
 * the container the route is its own page in — which happens in exactly two
 * places:
 *
 *   - a **settings WINDOW** on the desktop (`?win=surface&item=shell.settings`),
 *     where this route is what the window is for; and
 *   - a **host that registered no surface for this path**, where nothing
 *     intercepts and the page is the ordinary page.
 *
 * In a browser the middleware presents the surface as a modal instead. On a
 * cold load it does so over this page, which is why the body below goes quiet
 * rather than rendering a second copy of the surface underneath the dialog:
 * two live navs over one registry would be one nav too many, and the one you
 * cannot see is the one that goes stale.
 *
 * # `?section=` is the page's state, and only the page's
 *
 * Where the surface owns the address bar, the section belongs in it — deep
 * links keep working, and walking the nav uses `replace` so three clicks around
 * Settings cost zero presses of Back to leave. A modal is not in the address
 * bar at all, so it owns the same state internally; the surface component takes
 * it as a prop either way and never learns which container it is in.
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
  <SettingsSurface v-if="!overlaid" :query="query" @update:query="onQuery" />
  <!-- The stage behind a cold-loaded modal. Deliberately empty of content and
       deliberately NOT empty of chrome: the shell around it — titlebar,
       experience strip, panes, status bar — is the app the dialog is over. -->
  <div v-else class="settings-behind" data-settings-behind />
</template>

<style scoped>
.settings-behind {
  height: 100%;
  background: var(--ds-bg-stage);
}
</style>
