import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Layer gotcha: `~/` in a layer resolves against the *consuming* app, so the
// layer's own assets must be referenced by absolute path.
const layerDir = dirname(fileURLToPath(import.meta.url))

export default defineNuxtConfig({
  compatibilityDate: '2026-07-01',
  // The frame is a static SPA in every mode. Data comes from the host's transport (see
  // `useTransport`). Nitro serves no API of the frame's own.
  ssr: false,
  devtools: { enabled: false },
  typescript: {
    // Every product reaches this layer, so the compiler options that have to
    // hold for ALL of them belong here rather than repeated per app.
    //
    // `allowImportingTsExtensions` matches the repo's root tsconfig, and the
    // repo genuinely writes `from './util.ts'` — the packages are consumed as
    // source, not built. Nuxt's generated tsconfig does not set it, so without
    // this every such import is a TS5097.
    tsConfig: { compilerOptions: { allowImportingTsExtensions: true } },
  },
  // The frame extends `@osdlc/ui`, which supplies the `Ds*` components and the `--ds-*` token
  // contract that the chrome reads. A host that wants other looks adds a theme layer after it.
  extends: ['@osdlc/ui'],
  modules: ['@nuxt/ui'],
  // The ui layer's main.css (tailwind and @nuxt/ui, all inside cascade layers) loads first,
  // because that layer is lower in the chain. shell.css stays unlayered.
  css: [join(layerDir, 'app/assets/shell.css')],
  ui: {
    // Products build offline (Tauri bundles); the chrome sets its own system
    // font stack, so skip the @nuxt/fonts integration and its network fetches.
    fonts: false,
  },
  app: {
    head: {
      // Desktop window; see the overscroll opt-in in the @osdlc/ui layer.
      htmlAttrs: { 'data-ds-overscroll': 'none' },
      // `viewport-fit=cover` is what makes the safe-area insets non-zero. The chrome pads by them.
      viewport: 'width=device-width, initial-scale=1, viewport-fit=cover',
      meta: [{ name: 'color-scheme', content: 'dark light' }],
      link: [
        {
          rel: 'icon',
          href: 'data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🧩</text></svg>',
        },
      ],
    },
  },
})
