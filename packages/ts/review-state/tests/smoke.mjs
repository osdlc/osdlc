// Runs the built package under Node. The unit tests run the TypeScript source
// (vitest.config.ts aliases the package name to it), so nothing else runs
// dist/. Without this check, a broken build output would pass every other
// check and fail on the consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. `pnpm run smoke` runs it here, where the name resolves to
// this package's own dist/. `package-checks ts` copies it into a clean project
// that installed the tarball, so it must not import other repo files. It is
// not a test-runner suite and is not in `files`.

import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { diffFiles, main, validateFindings } from '@osdlc/review-state'

const files = diffFiles('--- a/x.ts\n+++ b/x.ts\n')
assert.deepEqual([...files], ['x.ts'])
assert.equal(
  validateFindings({ findings: [{ severity: 'drift', file: 'x.ts', claim: 'c', why: 'w' }] }, files)
    .ok,
  true,
)

let out = ''
assert.equal(main(['--help'], { stdout: (t) => (out += t), stderr: () => {}, cwd: '.' }), 0)
assert.match(out, /claim <pr>/)

// The installed command, through the package's bin entry.
// The entry is <package>/dist/index.js.
const pkg = dirname(dirname(fileURLToPath(import.meta.resolve('@osdlc/review-state'))))
const bin = spawnSync(process.execPath, [join(pkg, 'bin', 'review-state.js'), '--help'], {
  encoding: 'utf8',
})
assert.equal(bin.status, 0, bin.stderr)
assert.match(bin.stdout, /review-state claim <pr>/)

// oxlint-disable-next-line no-console
console.log('review-state smoke: OK')
