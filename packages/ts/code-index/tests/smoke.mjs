// Runs the BUILT package under Node. The unit tests resolve the package name to
// the TypeScript source, so a broken emit could pass them and fail on the
// consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. `pnpm run smoke` runs it here, where the name resolves to
// this package's own dist/. package-checks copies it into a clean project
// that installed the tarball, so it must not import other repo files. It is
// not a test-runner suite and is not in `files`.

import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { CodeIndex, findImports, indexRepo } from '@osdlc/code-index'

assert.equal(findImports({ text: "import a from './a'", lineOffset: 0 })[0]?.specifier, './a')

const dir = mkdtempSync(join(tmpdir(), 'code-index-smoke-'))
try {
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'src/a.ts'), "import { b } from './b'\nexport const a = b // marker\n")
  writeFileSync(join(dir, 'src/b.ts'), 'export const b = 1\n')
  const out = join(dir, 'index.sqlite')
  await indexRepo(dir, { out, repo: 'example', revision: 'r1' })
  const index = CodeIndex.open([out])
  try {
    assert.equal(index.importers({ path: 'src/b.ts' })[0]?.path, 'src/a.ts')
    assert.equal(index.search('marker')[0]?.path, 'src/a.ts')
  } finally {
    index.close()
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
