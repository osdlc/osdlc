// Runs the built package under Node. The unit tests resolve the package name to
// the TypeScript source, so a broken emit could pass them and fail on the
// consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. `pnpm run smoke` runs it here, where the name resolves to
// this package's own dist/. `package-checks ts` copies it into a clean project
// that installed the tarball, so it must not import other repo files. It is
// not a test-runner suite and is not in `files`.

import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { scanVault } from '@osdlc/markdown-corpus'
import { parseBase, parseExpression, queryExpression, runView } from '@osdlc/markdown-vault-bases'

assert.equal(parseExpression('1 + 2').kind, 'binary')

const dir = mkdtempSync(join(tmpdir(), 'markdown-vault-bases-smoke-'))
try {
  writeFileSync(join(dir, 'a.md'), '---\nstatus: done\n---\nA\n')
  writeFileSync(join(dir, 'b.md'), '---\nstatus: open\n---\nB\n')
  const vault = await scanVault(dir)

  const open = queryExpression(vault, 'status == "open"')
  assert.deepEqual(
    open.map((n) => n.file.path),
    ['b.md'],
  )

  const base = parseBase(
    [
      'filters:',
      '  and:',
      '    - status != "done"',
      'views:',
      '  - type: table',
      '    name: Open',
      '    order:',
      '      - file.name',
      '      - status',
      '',
    ].join('\n'),
  )
  const result = runView(vault, base, 'Open')
  assert.equal(result.total, 1)
  assert.equal(result.rows[0]?.note.file.path, 'b.md')
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log('smoke ok')
