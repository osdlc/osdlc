import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkApp, runApp } from '@osdlc/cli-tool/testing'
import { describe, expect, it } from 'vitest'
import { app } from '../src/app.ts'

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'dossier-'))
  const files: Record<string, string> = {
    'src/a.ts': "import { b } from './b'\nimport z from 'zod'\nexport const a = b + z // marker\n",
    'src/b.ts': 'export const b = 1\n',
  }
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true })
    writeFileSync(join(root, p), t)
  }
  return root
}

describe('dossier', async () => {
  const root = repo()
  const env = { DOSSIER_INDEX_DIR: join(root, '.dossier') }
  const indexed = await runApp(app, ['index', '--repo', 'example', '--json'], { cwd: root, env })

  it('declares a sound command tree', () => {
    expect(checkApp(app)).toEqual([])
  })

  it('indexes a repository into the index directory', () => {
    expect(indexed.exit).toBe(0)
    expect(indexed.json()).toMatchObject({
      kind: 'indexed',
      repo: 'example',
      documents: 2,
      imports: 2,
    })
  })

  it('answers imports, importers and search', async () => {
    const imports = await runApp(app, ['imports', 'src/a.ts', '--json'], { cwd: root, env })
    expect(
      imports
        .json<{ imports: { targetPath: string | null; targetPackage: string | null }[] }>()
        .imports.map((i) => i.targetPath ?? i.targetPackage),
    ).toEqual(['src/b.ts', 'zod'])
    const importers = await runApp(app, ['importers', 'zod'], { cwd: root, env })
    expect(importers.out).toContain('src/a.ts:2')
    const search = await runApp(app, ['search', 'marker', '--json'], { cwd: root, env })
    expect(search.json<{ hits: unknown[] }>().hits[0]).toMatchObject({
      path: 'src/a.ts',
      matches: [{ line: 3 }],
    })
  })

  it('briefs a module', async () => {
    const brief = await runApp(app, ['brief', 'src/b.ts', '--json'], { cwd: root, env })
    expect(brief.json<{ importers: { path: string }[] }>().importers.map((i) => i.path)).toEqual([
      'src/a.ts',
    ])
  })

  it('says how to get an index when there is none', async () => {
    const r = await runApp(app, ['search', 'x'], {
      cwd: root,
      env: { DOSSIER_INDEX_DIR: join(root, 'none') },
    })
    expect(r.exit).toBe(1)
    expect(r.err).toContain('dossier index')
  })

  it('says a name is not a symbol when there is no SCIP', async () => {
    const r = await runApp(app, ['callers', 'a'], { cwd: root, env })
    expect(r.exit).toBe(1)
    expect(r.err).toContain('--scip')
  })
})
