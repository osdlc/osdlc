---
title: The code editor with Vite and Nuxt
description: Keeping one copy of CodeMirror in a Vite or Nuxt app, and registering the component in Nuxt.
---

CodeMirror works only when every extension comes from the same copy of `@codemirror/state`. With two
copies it throws "Unrecognized extension value in extension set", and the editor does not mount.

## One copy of CodeMirror

`@codemirror/state`, `@codemirror/view` and `@codemirror/language` are peer dependencies, so install
them in the app. If a production build still holds two copies, list them in `resolve.dedupe`:

```ts
// vite.config.ts
export default defineConfig({
  resolve: {
    dedupe: [
      '@codemirror/state',
      '@codemirror/view',
      '@codemirror/language',
      '@lezer/common',
      '@lezer/highlight',
      'vue',
    ],
  },
})
```

In development, Vite bundles dependencies ahead of time, and the editor needs no setting for that,
also beside `@osdlc/markdown-ui`, which keeps CodeMirror out of the bundles. If your own
`optimizeDeps.exclude` lists some CodeMirror packages but not `@lezer/highlight`, the page loads two
copies of that one and the text has no syntax colours. List this package too, and one copy is left:

```ts
export default defineConfig({
  optimizeDeps: {
    exclude: ['@codemirror/state', '@codemirror/view', '@osdlc/code-editor'],
  },
})
```

In Nuxt, both settings go under `vite` in `nuxt.config.ts`.

## Nuxt

The package is a Vue library and not a layer, so it does not go in `extends`. Add the stylesheet
once:

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  css: ['@osdlc/code-editor/style.css'],
})
```

Then import `CodeSurface` where you use it, or register it for every template in a plugin:

```ts
// app/plugins/code-editor.ts
import { CodeSurface } from '@osdlc/code-editor/vue'

export default defineNuxtPlugin((nuxtApp) => {
  nuxtApp.vueApp.component('CodeSurface', CodeSurface)
})
```

A registered component is in the app's first download, with CodeMirror. An import in the page or
component that needs it keeps it out of the others.

On a server the component renders its empty frame. The editor and its text appear in the browser.
