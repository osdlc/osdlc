// Client-only boot plugin: calls `useDsOs()` once so the `data-os` stamping is
// in place before first paint. The composable owns that stamping — it installs
// one `watch(os, ..., { immediate: true })` per app on whichever call comes
// first, not per call — so this plugin's only job is to make that first call
// happen early (design-system.md §3). No theme/color-mode init is needed here,
// @nuxt/ui's color-mode module already owns applying the `.dark` class.
export default defineNuxtPlugin(() => {
  useDsOs()
})
