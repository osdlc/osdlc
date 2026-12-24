// Runs the BUILT binary under Node. The unit tests run the TypeScript source,
// so dist/ is compiled but never run anywhere else.
//
// `pnpm run smoke` runs it here. `package-checks ts` copies it into a clean
// project that installed the tarball, so it must not import other repo files.
// It is not a test-runner suite and is not in `files`.

import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Installed, the package resolves by name. In this repo nothing installs it,
// so fall back to the directory above.
function packageDir() {
  try {
    return dirname(fileURLToPath(import.meta.resolve('@osdlc/dossier/package.json')))
  } catch {
    return fileURLToPath(new URL('..', import.meta.url))
  }
}

const bin = join(packageDir(), 'bin', 'dossier.js')
const dir = mkdtempSync(join(tmpdir(), 'dossier-smoke-'))
const env = { ...process.env, DOSSIER_INDEX_DIR: join(dir, '.dossier') }
const dossier = (args) =>
  spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env, cwd: dir })

try {
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'src/a.ts'), "import { b } from './b'\nexport const a = b // marker\n")
  writeFileSync(join(dir, 'src/b.ts'), 'export const b = 1\n')

  const help = dossier(['--help'])
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /dossier/)

  const indexed = dossier(['index', '--repo', 'example'])
  assert.equal(indexed.status, 0, indexed.stderr)

  const importers = dossier(['importers', 'src/b.ts'])
  assert.equal(importers.status, 0, importers.stderr)
  assert.match(importers.stdout, /src\/a\.ts:1/)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
