import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { addOldComponentNames } from './compat/oldComponentNames'

// Layer gotcha: `~/` in a layer resolves against the *consuming* app, so the
// layer's own assets must be referenced by absolute path.
const layerDir = dirname(fileURLToPath(import.meta.url))

// This layer declares no `ssr`. Rendering mode is the consuming app's
// decision. A layer that names it leaks the value through Nuxt's layer merge
// into every consumer that stays silent.
export default defineNuxtConfig({
  compatibilityDate: '2026-07-01',
  devtools: { enabled: false },
  modules: ['@nuxt/ui'],
  hooks: { 'components:extend': addOldComponentNames },
  css: [join(layerDir, 'app/assets/css/main.css')],
  typescript: {
    // Nuxt sweeps a layer's WHOLE `app/` tree into every consumer's generated
    // tsconfig, so the layer's Storybook stories, test files and Playwright
    // e2e files would be typechecked by each app that extends it — and would
    // then need the layer's own devDependencies (`@storybook/vue3-vite`,
    // `vitest`, `@playwright/test`) resolvable from the app. They are
    // the layer's dev-time files; consumers should not pay for them. This
    // exclude reaches consumers through Nuxt's layer merge, so no app has to
    // name these patterns itself.
    //
    // The patterns MUST be absolute. Nuxt resolves a relative `tsConfig.exclude`
    // entry against the consuming app's rootDir and then relativizes it to
    // `.nuxt/`. The layer installs at `<app>/node_modules/@osdlc/ui` —
    // outside rootDir — so no rootDir-anchored glob can reach it. Absolute
    // paths sidestep that resolution; Nuxt relativizes them correctly per
    // consumer when it writes the file.
    tsConfig: {
      // Nuxt's generated `include` is `app/**` plus its own `tests/nuxt/**`
      // convention, so without this the package's `tests/` tree sits outside
      // the typecheck program and `nuxi typecheck` passes without reading it.
      // `typescript.tsConfig` is defu-merged and defu concatenates arrays, so
      // this APPENDS.
      //
      // Absolute, and that matters more here than for an app: this key reaches
      // every consumer through the layer merge. A relative `../tests/**/*`
      // would resolve against each CONSUMER's build dir and quietly drag that
      // app's own test tree into its program. The absolute form names this
      // layer's tests specifically, and the `exclude` below then removes them
      // again for consumers — so consumers net zero and only this package's own
      // typecheck gains them.
      //
      // `scripts/` is here for the same reason: without it the token contrast
      // gate and the suite that calls its exported helpers are in no type
      // program, so a change to a helper's signature leaves its caller
      // uncompiled and passing by accident.
      include: [join(layerDir, 'tests/**/*'), join(layerDir, 'scripts/**/*')],
      // The whole `tests/` and `scripts/` trees, not just the three suffixes:
      // tests/ also holds helpers a suite imports (the mount helper in
      // tests/setup/, the page-injected rasteriser in tests/e2e/) whose names
      // match no suffix. The suites import `vitest` and `@playwright/test`,
      // and scripts/ imports `@playwright/test`; neither resolves from a
      // scoped install of a consuming app.
      // The suffix patterns stay for the dev-time files under `app/`, which the
      // include cannot be narrowed to exclude. tsconfig.nuxt.json replaces
      // `exclude` outright, so the layer's own typecheck still reads everything
      // here.
      exclude: [
        // Two shapes, and a consumer needs both excluded. Stories sit beside
        // the source under `app/`, which Nuxt's generated include already
        // reaches, so they need the suffix globs (as would a suite or e2e file
        // that strayed there).
        //
        // The flat `tests/` and `scripts/` trees are each named twice on
        // purpose. `<dir>/**` is the form tsc drops a whole subtree for, and it
        // depends on no glob engine's `**` semantics; `<dir>/**/*` is what the
        // rest of this list and Nuxt's own conventions use. Keeping both makes
        // the exclusion hold whichever reading a consumer's toolchain applies —
        // layerConfig.test.ts pins both shapes.
        join(layerDir, 'tests/**'),
        join(layerDir, 'scripts/**'),
        join(layerDir, '**/*.stories.ts'),
        join(layerDir, '**/*.test.ts'),
        join(layerDir, '**/*.e2e.ts'),
        join(layerDir, 'tests/**/*'),
        join(layerDir, 'scripts/**/*'),
      ],
    },
  },
})
