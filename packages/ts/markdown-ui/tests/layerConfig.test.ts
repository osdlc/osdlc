// Regression guards on the layer's `nuxt.config.ts`; the reason behind each
// pinned key is the comment on that key there.
//
// The config is asserted as a real object, not as file text. `nuxt.config.ts`
// calls `defineNuxtConfig`, which Nuxt supplies as a global auto-import, so the
// test stubs that global with an identity function before importing the module.
// That yields the exact object Nuxt would receive, which a text search cannot.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const globals = globalThis as Record<string, unknown>
let hadStub = false
let previous: unknown

beforeAll(() => {
  hadStub = 'defineNuxtConfig' in globals
  previous = globals.defineNuxtConfig
  globals.defineNuxtConfig = (config: unknown) => config
})

afterAll(() => {
  if (hadStub) globals.defineNuxtConfig = previous
  else delete globals.defineNuxtConfig
})

describe('@osdlc/markdown-ui layer config', () => {
  it('declares no ssr — the consuming app owns rendering mode', async () => {
    const mod = (await import('../nuxt.config')) as { default: Record<string, unknown> }
    const config = mod.default

    expect(typeof config).toBe('object')
    // Positive anchors: prove the real layer config loaded, so the `ssr`
    // assertion below cannot pass on an empty object.
    expect(config.compatibilityDate).toBe('2026-07-01')
    expect(config.extends).toContain('@osdlc/ui')
    expect(Object.keys(config)).not.toContain('ssr')
  })

  it('transpiles neither the editor nor the renderer, and carries the three-stylesheet css contract', async () => {
    const mod = (await import('../nuxt.config')) as { default: Record<string, unknown> }
    const config = mod.default

    // Why nothing is listed: the `build.transpile` comment in ../nuxt.config.ts.
    expect(JSON.stringify(config.build ?? {})).not.toContain('@osdlc')
    // Renderer theme.css, KaTeX css, and the layer's own markdown-ui.css.
    // KaTeX is an optional peer: its stylesheet drops out of the list rather
    // than throwing when no context has it, so assert no hole was left behind.
    expect(config.css).toHaveLength(3)
    for (const href of config.css as unknown[]) expect(typeof href).toBe('string')
  })

  it('aliases the bare `katex` specifier to one 0.19 copy', async () => {
    const mod = (await import('../nuxt.config')) as { default: Record<string, unknown> }
    const vite = mod.default.vite as {
      resolve: { alias: Array<{ find: RegExp; replacement: string }> }
    }
    const alias = vite.resolve.alias.find((a) => a.find.test('katex'))
    expect(alias).toBeDefined()
    // Bare specifier only: subpath imports like katex/dist/katex.min.css stay.
    expect(alias?.find.test('katex/dist/katex.min.css')).toBe(false)
    expect(alias?.replacement).toMatch(/katex@0\.19\.\d+\/node_modules\/katex\/dist\/katex\.mjs$/)
  })

  it('keeps the editor and the CodeMirror packages it uses out of pre-bundling', async () => {
    const mod = (await import('../nuxt.config')) as { default: Record<string, unknown> }
    const vite = mod.default.vite as { optimizeDeps: { exclude: string[] } }
    expect(vite.optimizeDeps.exclude).toEqual(
      expect.arrayContaining(['@osdlc/markdown-editor', '@codemirror/language']),
    )
  })

  it('aliases the Vue renderer to this layer copy in a production build', async () => {
    const mod = (await import('../nuxt.config')) as { default: Record<string, unknown> }
    const production = mod.default.$production as { alias: Record<string, string> }
    expect(production.alias['@osdlc/markdown-render-vue']).toMatch(
      /markdown-render-vue\/dist\/index\.js$/,
    )
  })
})

describe('markdown-ui.css', () => {
  it('the editor re-declares the themed chrome radius', async () => {
    const { readFileSync } = await import('node:fs')
    const css = readFileSync('app/assets/css/markdown-ui.css', 'utf8')
    expect(css).toMatch(
      /\.md-editor \{[^}]*--markdown-chrome-radius: var\(--markdown-chrome-radius-override\)/,
    )
  })
})
