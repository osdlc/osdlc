/**
 * The README's example, written the way a consumer writes it: the package is
 * imported by name.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runApp } from '@osdlc/cli-tool/testing'
import { expect, test } from 'vitest'

import { app } from '@osdlc/dossier'

test('index a repository, then ask who imports a module', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dossier-example-'))
  try {
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src/a.ts'), "import { b } from './b'\nexport const a = b\n")
    writeFileSync(join(root, 'src/b.ts'), 'export const b = 1\n')
    const env = { DOSSIER_INDEX_DIR: join(root, '.dossier') }
    expect((await runApp(app, ['index', '--repo', 'example'], { cwd: root, env })).exit).toBe(0)
    const importers = await runApp(app, ['importers', 'src/b.ts'], { cwd: root, env })
    expect(importers.out).toContain('src/a.ts:1')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
