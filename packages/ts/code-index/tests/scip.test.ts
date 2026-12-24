import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CodeIndex, indexRepo, typescriptProjects } from '../src/index.ts'

describe('typescriptProjects', () => {
  it('takes member projects over the root, and leaves fixtures out', () => {
    const paths = [
      'package.json',
      'tsconfig.json',
      'a/package.json',
      'a/tsconfig.json',
      'b/tsconfig.json',
      'a/fixtures/x/package.json',
      'a/fixtures/x/tsconfig.json',
    ]
    expect(typescriptProjects(paths)).toEqual(['a'])
    expect(typescriptProjects(['package.json', 'tsconfig.json'])).toEqual([''])
  })
})

// Runs the real indexer (npx scip-typescript): set CODE_INDEX_SCIP=1.
describe.skipIf(!process.env.CODE_INDEX_SCIP)('scip-typescript', () => {
  it(
    'yields definitions, references and calls across two packages',
    { timeout: 180_000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'code-index-scip-'))
      const tsconfig = JSON.stringify({
        compilerOptions: {
          strict: true,
          module: 'esnext',
          moduleResolution: 'bundler',
          target: 'es2022',
          allowImportingTsExtensions: true,
          noEmit: true,
        },
        include: ['src'],
      })
      const files: Record<string, string> = {
        'package.json': JSON.stringify({ name: 'ws', private: true, workspaces: ['lib', 'app'] }),
        'lib/package.json': JSON.stringify({
          name: '@ws/lib',
          version: '1.0.0',
          main: 'src/index.ts',
        }),
        'lib/tsconfig.json': tsconfig,
        'lib/src/index.ts':
          'export function greet(name: string): string {\n  return shout(name)\n}\nfunction shout(s: string) {\n  return s.toUpperCase()\n}\n',
        'app/package.json': JSON.stringify({
          name: '@ws/app',
          version: '1.0.0',
          dependencies: { '@ws/lib': '*' },
        }),
        'app/tsconfig.json': tsconfig,
        'app/src/main.ts':
          "import { greet } from '@ws/lib'\nexport function main() {\n  return greet('x')\n}\n",
      }
      for (const [p, t] of Object.entries(files)) {
        mkdirSync(dirname(join(root, p)), { recursive: true })
        writeFileSync(join(root, p), t)
      }
      mkdirSync(join(root, 'node_modules/@ws'), { recursive: true })
      symlinkSync(join(root, 'lib'), join(root, 'node_modules/@ws/lib'))
      const out = join(root, '.index/ws.sqlite')
      const r = await indexRepo(root, {
        out,
        repo: 'ws',
        scipTypescript: { outDir: join(root, '.index/scip') },
      })
      expect(r.scipFailed).toEqual([])
      const q = CodeIndex.open([out])
      const [greet] = q.symbols('greet', { kind: 'function' })
      expect(greet?.definedAt).toMatchObject({ path: 'lib/src/index.ts', line: 1 })
      expect(q.callers(greet!.symbol).map((c) => [c.symbol.name, c.at.path])).toEqual([
        ['main', 'app/src/main.ts'],
      ])
      expect(q.callees(greet!.symbol).map((c) => c.symbol.name)).toContain('shout')
      expect(q.callRollup('ws')).toContainEqual(
        expect.objectContaining({
          fromPath: 'app/src/main.ts',
          toPath: 'lib/src/index.ts',
          calls: 1,
        }),
      )
    },
  )
})
