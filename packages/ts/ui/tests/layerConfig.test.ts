// Regression guard: this layer must not declare `ssr`.
//
// Nuxt merges a layer's config into every consumer that stays silent, so an
// `ssr` here silently flips a consuming web app to SPA. Rendering mode is the
// app's decision.
//
// The config is asserted as a real object, not as file text. `nuxt.config.ts`
// calls `defineNuxtConfig`, which Nuxt supplies as a global auto-import, so the
// test stubs that global with an identity function before importing the module.
// That yields the exact object Nuxt would receive, which a text search cannot.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { globSync } from 'node:fs'
import { join, matchesGlob } from 'node:path'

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

describe('@determined/ui layer config', () => {
  it('declares no ssr — the consuming app owns rendering mode', async () => {
    const mod = (await import('../nuxt.config')) as { default: Record<string, unknown> }
    const config = mod.default

    expect(typeof config).toBe('object')
    expect(config).not.toBeNull()
    // Positive anchor: proves the real layer config loaded, so the `ssr`
    // assertion below cannot pass on an empty object.
    expect(config.compatibilityDate).toBe('2026-07-01')
    expect(Object.keys(config)).toContain('modules')
    expect(Object.keys(config)).not.toContain('ssr')
  })

  // The `tsConfig.include` this layer adds exists for ONE consumer of it: this
  // package's own typecheck, which drops the generated `exclude` wholesale (see
  // tsconfig.nuxt.json). Every real consumer inherits both keys, so anything the
  // include reaches and the exclude does not remove lands in that app's type
  // program — and then needs this layer's devDependencies resolvable from the
  // app. On a scoped install (one app, not the repo root) they are not, and the
  // app's typecheck breaks on an import it never asked for. So: net zero.
  it('leaves consumers nothing from tests/ or scripts/ — every file the include reaches is excluded again', async () => {
    const mod = (await import('../nuxt.config')) as { default: Record<string, unknown> }
    const tsConfig = (
      mod.default.typescript as { tsConfig: { include: string[]; exclude: string[] } }
    ).tsConfig
    const layerDir = join(import.meta.dirname, '..')

    // Both dev-time trees Nuxt's own `include` never reaches. `scripts/` is
    // here so the token gate and its suite are typechecked at all: they were
    // outside every type program, and a signature change on the script's
    // exported helpers went uncaught in the suite that calls them.
    expect(tsConfig.include).toEqual([join(layerDir, 'tests/**/*'), join(layerDir, 'scripts/**/*')])

    // Only the extensions tsc/vue-tsc actually pull out of a glob include —
    // tests/manual/ holds .html and .swift, which no type program ever reads.
    const reached = [
      ...globSync('{tests,scripts}/**/*.{ts,tsx,mts,cts,vue}', { cwd: layerDir }),
    ].map((file) => join(layerDir, file))
    // Anchor: proves the scan found both trees rather than silently matching none.
    expect(reached.some((file) => file.includes('/tests/'))).toBe(true)
    expect(reached.some((file) => file.includes('/scripts/'))).toBe(true)

    // Two independent readings, because `path.matchesGlob` is not tsc: its `**` and
    // tsc's `exclude` semantics agree on these patterns today, and nothing
    // makes them agree tomorrow. The literal check is the one that does not
    // depend on a glob engine at all — tsc drops a whole subtree for a
    // `<dir>/**` exclude, so naming both trees outright is the guarantee.
    for (const tree of ['tests', 'scripts']) {
      expect(tsConfig.exclude).toContain(join(layerDir, `${tree}/**`))
    }

    const leaked = reached.filter(
      (file) => !tsConfig.exclude.some((pattern) => matchesGlob(file, pattern)),
    )
    expect(leaked).toEqual([])
  })
})
