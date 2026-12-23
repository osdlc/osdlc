import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Layer gotcha: `~/` in a layer resolves against the *consuming* app, so the
// layer's own assets must be referenced by absolute path.
const layerDir = dirname(fileURLToPath(import.meta.url))

// The renderer's theme contract. It defines `--markdown-*` with neutral
// fallbacks; `app/assets/css/markdown-ui.css` maps them onto `--ds-*` tokens.
// Resolved from this layer's require context because an isolated install
// keeps this layer's dependencies invisible from the consuming app's root.
const requireFromLayer = createRequire(import.meta.url)
const renderTheme = requireFromLayer.resolve('@osdlc/markdown-render/theme.css')

// KaTeX's own stylesheet, which `@osdlc/markdown-render` deliberately does NOT
// inject. `katex` is an OPTIONAL peer of the renderer, declared by this layer,
// so it is normally resolvable from here. An optional peer is exactly the
// thing a host may not have installed at all. Missing it is therefore not
// a build error: the stylesheet is omitted, math renders with the fallback
// rules in `theme.css`, and a host that wants correct glyphs declares `katex`
// itself. Both contexts are tried because which one holds the copy depends on
// how the host installed this layer.
function resolveOptional(specifier: string, contexts: NodeJS.Require[]): string | null {
  for (const context of contexts) {
    try {
      return context.resolve(specifier)
    } catch {
      // Try the next context.
    }
  }
  return null
}

// The Vue renderer's entry, for the production alias below. An isolated
// install can hold one copy of the package for each `vue` peer variant, and its `provide`/`inject` keys are plain `Symbol`s, so a host
// bundled with its own copy provides under keys this layer's components never
// inject.
const renderVueEntry = requireFromLayer.resolve('@osdlc/markdown-render-vue')

const requireFromRenderer = createRequire(requireFromLayer.resolve('@osdlc/markdown-render'))
const katexTheme = resolveOptional('katex/dist/katex.min.css', [
  requireFromLayer,
  requireFromRenderer,
])
// The same package's ESM entry, for the `katex` alias below. Optional for the
// same reason as the stylesheet, and for one more: with no katex resolvable
// there is no second copy to dedupe, so the alias has nothing to point at.
const katexPkg = resolveOptional('katex/package.json', [requireFromLayer, requireFromRenderer])
const katexEntry = katexPkg === null ? null : join(dirname(katexPkg), 'dist/katex.mjs')

// This layer declares no `ssr`. Rendering mode is the consuming app's
// decision; a layer that names it leaks the value through Nuxt's layer merge
// into every consumer that stays silent.
export default defineNuxtConfig({
  extends: ['@osdlc/ui'],
  compatibilityDate: '2026-07-01',

  // No `build.transpile`: the editor and the renderer both come compiled from
  // npm and must NOT be listed. Nuxt keeps a transpiled package out of Vite's
  // pre-bundle, and the renderer's CommonJS dependencies (`debug`, `extend`)
  // are then served untransformed, so they fail to load in dev.

  // One copy of the Vue renderer in a production build; see `renderVueEntry`.
  // Dev needs none: Vite pre-bundles a dependency once per specifier. Nuxt's
  // own `alias`, not `vite.resolve.alias`: a host layer that sets the latter as
  // an object replaces an array from this layer in the merge.
  $production: {
    alias: { '@osdlc/markdown-render-vue': renderVueEntry },
  },

  css: [renderTheme, katexTheme, join(layerDir, 'app/assets/css/markdown-ui.css')].filter(
    (href): href is string => href !== null,
  ),

  typescript: {
    tsConfig: {
      // Matches the repo's root tsconfig: packages are consumed as source and
      // genuinely write `from './util.ts'`.
      compilerOptions: { allowImportingTsExtensions: true },
      // Nuxt's generated `include` is `app/**` plus its own `tests/nuxt/**`
      // convention, so this flat `tests/` tree must be named to be typechecked
      // at all. Absolute, because this key reaches every consumer through the
      // layer merge and a relative path would resolve against THEIR build dir;
      // the `exclude` below then removes the dev-time files again for
      // consumers, so only this layer's own typecheck gains them.
      include: [join(layerDir, 'tests/**/*')],
      exclude: [
        // Two shapes, and a consumer needs both excluded. Suites and stories
        // sit beside the source under `app/`, which Nuxt's generated include
        // already reaches. The flat `tests/` tree is named ENTIRELY rather
        // than by suite glob, because the helpers and fixtures beside those
        // suites are what actually break a consumer: they import test-runner
        // types it never installs.
        join(layerDir, '**/*.stories.ts'),
        join(layerDir, '**/*.test.ts'),
        join(layerDir, '**/*.e2e.ts'),
        join(layerDir, 'tests/**/*'),
      ],
    },
  },

  vite: {
    optimizeDeps: {
      // `debug` and `extend` ship CommonJS (`unified` heads the chain and is
      // ESM). This request propagates to every host, and a bare name resolves
      // from the consuming app. Under an isolated install a host that does not
      // list the three itself may not resolve them, so such a host adds them.
      include: ['unified', 'extend', 'debug'],
      // Pre-bundling can produce a second @codemirror/state, which CodeMirror
      // hard-errors on. Excluded here so every consumer inherits the fix. A
      // host that extends another layer with CodeMirror packages gets the
      // lists merged.
      // The editor package is listed too: pre-bundled, it carries its own
      // @codemirror/state, which rejects extensions made with the excluded
      // copy, and the editor throws instead of mounting.
      exclude: [
        '@codemirror/autocomplete',
        '@codemirror/commands',
        '@codemirror/lang-markdown',
        '@codemirror/language',
        '@codemirror/search',
        '@codemirror/state',
        '@codemirror/view',
        '@lezer/common',
        '@lezer/highlight',
        '@lezer/markdown',
        '@lezer/lr',
        '@osdlc/markdown-editor',
      ],
    },
    // `exclude` covers dev, `dedupe` covers the production build. Both are
    // needed.
    resolve: {
      dedupe: ['@codemirror/state', '@codemirror/view', '@lezer/common', 'vue'],
      // mermaid depends on an older katex than the renderer takes; the bare
      // specifier resolves to the renderer's copy so one KaTeX ships. Absent
      // when katex is not resolvable at all — see `katexEntry` above.
      alias: katexEntry === null ? [] : [{ find: /^katex$/, replacement: katexEntry }],
    },
  },
})
