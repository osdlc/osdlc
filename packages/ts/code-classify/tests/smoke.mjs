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

import { fileRole, languageOf, scanFile } from '@osdlc/code-classify'
import { isCommentLine } from '@osdlc/code-classify/heuristic'

assert.equal(languageOf('src/a.ts')?.name, 'TypeScript')
assert.equal(fileRole('package-lock.json').role, 'generated')
assert.equal(fileRole('src/a.ts', { text: 'export const a = 1\n' }).role, 'source')

const scanned = scanFile('a.ts', '// hello\n\nexport const a = 1\n')
assert.deepEqual(
  scanned.lines.map((l) => l.kind),
  ['comment', 'blank', 'logic'],
)
assert.equal(isCommentLine('// x'), true)
