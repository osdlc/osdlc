// Regression guard: `MdSurface`'s STATIC import graph must stay free of the
// editor engine, so a read-mode page never downloads or parses CodeMirror.
//
// `MdEditorPane` (the engine) and `MdViewer` (the renderer) are reached only
// through `defineAsyncComponent(() => import(...))`, which is what makes each
// its own chunk. A plain `import MdEditorPane from './MdEditorPane.vue'`
// added back would still typecheck, still pass every other test, and quietly
// put the whole engine on the critical path of every load — hence this file.
//
// A SOURCE-LEVEL pin, not a bundler assertion: the graph is walked as text
// rather than built or executed. The walk follows relative
// imports out of `MdSurface.vue`, so a new file added to the graph is covered
// without touching this test.
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'app')
const SURFACE = join(APP_DIR, 'components', 'MdSurface.vue')

/** Bare specifiers no file in the static graph may import for a VALUE. */
const FORBIDDEN = [
  '@osdlc/markdown-editor',
  '@osdlc/markdown-editor/vue',
  '@codemirror/',
  '@lezer/',
]

interface ImportRecord {
  /** The module specifier, verbatim. */
  spec: string
  /** No binding in the statement carries a runtime value. */
  typeOnly: boolean
}

/**
 * Every static `import`/`export … from` in `source`.
 *
 * Anchored to the start of a line, because a static import always is — and
 * because prose says "auto-import graph" often enough that an unanchored
 * pattern reads comments as code. The clause is matched as "no quote, no
 * semicolon", which both keeps a multi-line binding list in one match and
 * stops a side-effect `import 'x'` from swallowing the statement after it.
 * Dynamic `import(` never matches: this pattern requires whitespace after the
 * keyword.
 */
function staticImports(source: string): ImportRecord[] {
  const pattern = /^[ \t]*(?:import|export)\s+(?:([^'";]*?)\s+from\s*)?['"]([^'"]+)['"]/gm
  const found: ImportRecord[] = []
  for (const match of source.matchAll(pattern)) {
    found.push({ spec: match[2] ?? '', typeOnly: isTypeOnly(match[1]) })
  }
  return found
}

/**
 * `import type { … } from` and an `import { type A, type B } from` whose every
 * binding is a type both erase completely. A single value binding anywhere in
 * the clause makes the whole statement a value import.
 */
function isTypeOnly(clause: string | undefined): boolean {
  if (clause === undefined) return false // side-effect import
  const trimmed = clause.trim()
  if (/^type\b/.test(trimmed)) return true
  const braces = trimmed.match(/\{([\s\S]*)\}/)
  // A default or namespace binding sits outside the braces and is a value.
  if (!braces || trimmed.replace(braces[0], '').trim() !== '') return false
  const names = (braces[1] ?? '').split(',').filter((name) => name.trim() !== '')
  return names.length > 0 && names.every((name) => /^\s*type\b/.test(name))
}

/** Resolve a relative specifier the way the bundler does; null if it is bare. */
function resolveRelative(fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const base = resolve(dirname(fromFile), spec)
  for (const candidate of [base, `${base}.ts`, `${base}.vue`, join(base, 'index.ts')]) {
    if (existsSync(candidate) && !candidate.endsWith('/')) return candidate
  }
  throw new Error(`unresolved relative import "${spec}" from ${fromFile}`)
}

/** Every file reachable from `entry` through static relative imports. */
function staticGraph(entry: string): Map<string, ImportRecord[]> {
  const graph = new Map<string, ImportRecord[]>()
  const queue = [entry]
  while (queue.length > 0) {
    const file = queue.shift() as string
    if (graph.has(file)) continue
    const imports = staticImports(readFileSync(file, 'utf8'))
    graph.set(file, imports)
    for (const record of imports) {
      const target = resolveRelative(file, record.spec)
      if (target !== null && !graph.has(target)) queue.push(target)
    }
  }
  return graph
}

const short = (file: string): string => relative(APP_DIR, file)

const graph = staticGraph(SURFACE)
const surfaceSource = readFileSync(SURFACE, 'utf8')

describe('MdSurface static import graph', () => {
  it('walks past MdSurface itself', () => {
    // The forbidden-import assertion below would pass vacuously on a graph of
    // one file, so pin that the walk actually followed the relative edges.
    expect(graph.size).toBeGreaterThan(3)
    expect([...graph.keys()].map(short)).toContain('composables/useMarkdownFind.ts')
  })

  it('imports no engine value anywhere', () => {
    const offenders: string[] = []
    for (const [file, imports] of graph) {
      for (const record of imports) {
        if (record.typeOnly) continue
        if (FORBIDDEN.some((bad) => record.spec === bad || record.spec.startsWith(bad))) {
          offenders.push(`${short(file)} imports ${record.spec}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('reaches MdEditorPane and MdViewer only through defineAsyncComponent', () => {
    const statics = graph.get(SURFACE) ?? []
    expect(statics.map((record) => record.spec)).not.toContain('./MdEditorPane.vue')
    expect(statics.map((record) => record.spec)).not.toContain('./MdViewer.vue')
    expect([...graph.keys()].map(short)).not.toContain('components/MdEditorPane.vue')
    expect([...graph.keys()].map(short)).not.toContain('components/MdViewer.vue')

    for (const name of ['MdEditorPane', 'MdViewer']) {
      const lazy = new RegExp(
        `defineAsyncComponent\\(\\s*\\(\\)\\s*=>\\s*import\\('\\./${name}\\.vue'\\)\\s*\\)`,
      )
      expect(surfaceSource).toMatch(lazy)
    }
  })

  it('falls back to the plain-text placeholder, not a rendered document', () => {
    const start = surfaceSource.indexOf('<template #fallback>')
    expect(start).toBeGreaterThan(-1)
    const end = surfaceSource.indexOf('</template>', start)
    expect(end).toBeGreaterThan(start)
    const fallback = surfaceSource.slice(start, end)

    expect(fallback).toContain('md-editor-fallback')
    expect(fallback).not.toContain('MdViewer')
    expect(fallback).not.toContain('MarkdownRender')
  })

  it('also holds the placeholder for the chunk fetch, not just for hydration', () => {
    // Two different things hide the pane and they do not overlap. `ClientOnly`
    // swaps out of `#fallback` the instant the app mounts, but `MdEditorPane`
    // is async and its `import()` only starts then — so the default slot needs
    // its own copy, gated on the mirrored `view`, or the pane is blank and 0 px
    // tall for the length of the fetch (measured 2038 ms with the chunk delayed
    // 2 s). Guarded here because the failure is invisible on a warm localhost:
    // it costs ~40 ms there and the whole download on a cold cache.
    const clientOnly = surfaceSource.indexOf('<ClientOnly v-else>')
    expect(clientOnly).toBeGreaterThan(-1)
    const fallbackSlot = surfaceSource.indexOf('<template #fallback>', clientOnly)
    expect(fallbackSlot).toBeGreaterThan(clientOnly)
    // The default slot is everything between the tag and the fallback slot.
    const defaultSlot = surfaceSource.slice(clientOnly, fallbackSlot)

    expect(defaultSlot).toContain('md-editor-fallback')
    expect(defaultSlot).toMatch(/v-if="!view"/)
    expect(defaultSlot).toContain('<MdEditorPane')
  })
})
