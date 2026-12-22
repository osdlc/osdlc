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

import {
  createLinkResolver,
  createVaultIndex,
  extractInlineTags,
  extractLinks,
  parseFrontmatter,
  scanVault,
} from '@osdlc/markdown-corpus'

assert.deepEqual(parseFrontmatter('---\ntitle: A\n---\nbody'), { title: 'A' })
assert.deepEqual(extractInlineTags('a #idea b'), ['idea'])
assert.equal(extractLinks('see [[B]] and ![[c.png]]').links[0]?.target, 'B')
assert.equal(createVaultIndex([{ path: 'a.md' }]).notes.length, 1)

const dir = mkdtempSync(join(tmpdir(), 'markdown-corpus-smoke-'))
try {
  mkdirSync(join(dir, 'Posts'))
  writeFileSync(join(dir, 'Posts/hello.md'), 'Hi [[world]] #greeting\n')
  writeFileSync(join(dir, 'world.md'), '---\ntitle: World\n---\nBody\n')
  const index = await scanVault(dir)
  assert.equal(index.notes.length, 2)
  const world = index.byPath.get('world.md')
  assert.deepEqual(world?.backlinks, ['Posts/hello.md'])
  assert.equal(createLinkResolver(index)('world')?.file.path, 'world.md')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
