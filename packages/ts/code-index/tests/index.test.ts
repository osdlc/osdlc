import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { CodeIndex, findImports, indexRepo, parseSymbol, scriptsOf } from '../src/index.ts'

function write(root: string, files: Record<string, string>) {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true })
    writeFileSync(join(root, p), text)
  }
}

describe('findImports', () => {
  it('names each kind and its line', () => {
    const text = [
      "import a from './a'",
      "import type { B } from './b'",
      "export * from './c'",
      "const d = await import('./d')",
      "const e = require('e')",
    ].join('\n')
    expect(findImports({ text, lineOffset: 0 })).toEqual([
      { specifier: './a', kind: 'import', line: 1 },
      { specifier: './b', kind: 'type', line: 2 },
      { specifier: './c', kind: 'export', line: 3 },
      { specifier: './d', kind: 'dynamic', line: 4 },
      { specifier: 'e', kind: 'require', line: 5 },
    ])
  })

  it('reads the script blocks of a component, keeping file lines', () => {
    const vue =
      '<template><p/></template>\n\n<script setup lang="ts">\nimport x from \'x\'\n</script>\n'
    const [block] = scriptsOf('A.vue', vue)
    expect(findImports(block!)).toEqual([{ specifier: 'x', kind: 'import', line: 4 }])
    const astro = "---\nimport L from '../L.astro'\n---\n<L/>\n"
    expect(findImports(scriptsOf('p.astro', astro)[0]!)[0]?.line).toBe(2)
  })
})

describe('parseSymbol', () => {
  it('splits a SCIP symbol, version and all', () => {
    expect(parseSymbol('scip-typescript npm @x/y 1.2.0 src/`a.ts`/run().')).toEqual({
      packageManager: 'npm',
      packageName: '@x/y',
      packageVersion: '1.2.0',
      descriptor: 'src/`a.ts`/run().',
      displayName: 'run',
    })
    expect(parseSymbol('rust-analyzer cargo my  crate 0.1 m/T#').packageName).toBe('my crate')
  })
})

describe('indexRepo and CodeIndex', () => {
  let root: string
  let q: CodeIndex
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'code-index-'))
    write(root, {
      'tsconfig.json': JSON.stringify({
        compilerOptions: { baseUrl: '.', paths: { '@/*': ['app/*'] } },
      }),
      'app/main.ts':
        "import { util } from '@/util'\nimport Comp from '@/Comp.vue'\nimport lib from '@acme/lib'\nimport fs from 'node:fs'\nimport z from 'zod'\nexport const go = () => util(lib)\n",
      'app/util.ts': 'export function util(x: unknown) { return x } // the needle\n',
      'app/Comp.vue': '<script setup lang="ts">\nimport { util } from \'./util\'\n</script>\n',
      'packages/lib/package.json': JSON.stringify({ name: '@acme/lib', main: 'index.ts' }),
      'packages/lib/index.ts': 'export default 1\n',
      'web/nuxt.config.ts': "export default defineNuxtConfig({ alias: { '#types': './types' } })\n",
      'web/app/pages/index.vue':
        "<script setup>\nimport a from '~/utils/a'\nimport t from '#types/t'\nimport s from '#shared/s'\nimport c from 'astro:content'\nimport raw from './x.md?raw'\n</script>\n",
      'web/app/pages/x.md': '# x\n',
      'web/app/utils/a.ts': 'export default 1\n',
      'web/types/t.ts': 'export default 1\n',
      'web/shared/s.ts': 'export default 1\n',
    })
    mkdirSync(join(root, 'node_modules/@acme'), { recursive: true })
    symlinkSync(join(root, 'packages/lib'), join(root, 'node_modules/@acme/lib'))
    const out = join(root, '.index/repo.sqlite')
    await indexRepo(root, { out, repo: 'acme', revision: 'r1' })
    q = CodeIndex.open([out])
  })

  it('resolves aliases, components, workspace packages, builtins and externals', () => {
    const got = q
      .imports('app/main.ts')
      .map((i) => [i.specifier, i.resolution, i.targetPath ?? null, i.targetPackage ?? null])
    expect(got).toEqual([
      ['@/util', 'file', 'app/util.ts', null],
      ['@/Comp.vue', 'file', 'app/Comp.vue', null],
      ['@acme/lib', 'file', 'packages/lib/index.ts', '@acme/lib'],
      ['node:fs', 'builtin', null, 'fs'],
      ['zod', 'package', null, 'zod'],
    ])
  })

  it('resolves Nuxt aliases, bundler queries and virtual modules', () => {
    expect(q.imports('web/app/pages/index.vue').map((i) => i.targetPath ?? i.resolution)).toEqual([
      'web/app/utils/a.ts',
      'web/types/t.ts',
      'web/shared/s.ts',
      'virtual',
      'web/app/pages/x.md',
    ])
  })

  it('finds importers of a path and of a package', () => {
    expect(
      q
        .importers({ path: 'app/util.ts' })
        .map((i) => i.path)
        .sort(),
    ).toEqual(['app/Comp.vue', 'app/main.ts'])
    expect(q.importers({ package: 'zod' }).map((i) => i.path)).toEqual(['app/main.ts'])
  })

  it('searches text and returns the matching lines', () => {
    const hits = q.search('needle')
    expect(hits).toEqual([
      {
        repo: 'acme',
        path: 'app/util.ts',
        matches: [{ line: 1, text: expect.stringContaining('the needle') }],
      },
    ])
  })

  it('records what it is', () => {
    expect(q.repos()[0]).toMatchObject({ repo: 'acme', revision: 'r1' })
  })
})
