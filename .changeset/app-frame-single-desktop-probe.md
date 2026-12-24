---
"@osdlc/app-frame": patch
---

Stop `useShellWindow.ts` re-exporting `isDesktopRuntime`. Nuxt's auto-import scan saw the name in both `composables/` and `utils/` and warned "Duplicated imports" in every app that extends the layer. The function is still auto-imported, from `utils/runtime.ts`.
