/**
 * The README's example, written the way a consumer writes it: the package is
 * imported by name.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'

import { CodeIndex, indexFileName, indexRepo } from '@osdlc/code-index'

test('index a repository, then ask who imports a package', async () => {
  const root = mkdtempSync(join(tmpdir(), 'code-index-example-'))
  try {
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src/a.ts'), "import z from 'zod'\nexport const a = z // marker\n")
    const out = join(root, indexFileName('example', 'abc123'))
    await indexRepo(root, { out, repo: 'example', revision: 'abc123' })
    const q = CodeIndex.open([out])
    try {
      expect(q.importers({ package: 'zod' }).map((h) => `${h.path}:${h.line}`)).toEqual([
        'src/a.ts:1',
      ])
    } finally {
      q.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
