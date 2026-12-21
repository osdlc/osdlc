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

import { parseProcArgs, procArgsSupport, readProcArgs } from '@osdlc/macos-procargs'

// The parser runs on every system. The count of arguments (2, in four bytes), the path
// padded to 16 bytes, the arguments.
const bytes = new TextEncoder().encode(
  '\x02\0\0\0' + '/bin/echo\0\0\0\0\0\0\0' + 'echo\0two words\0',
)
assert.deepEqual(parseProcArgs(bytes), {
  executable: '/bin/echo',
  argv: ['echo', 'two words'],
  env: null,
})
assert.equal(parseProcArgs(new Uint8Array(2)), null)

// The real read, where this machine and runtime can make it.
const support = procArgsSupport()
const own = readProcArgs(process.pid)
if (support.supported) {
  assert.ok(own !== null, 'this process could not be read')
  // `node` and this file at least. Node.js makes `process.argv[1]` absolute, and the kernel
  // has the path as it was typed, so the two are not compared.
  assert.ok(own.argv.length >= 2, 'this process has fewer than two arguments')
  assert.ok(own.executable.startsWith('/'))
} else {
  assert.equal(own, null)
}

// oxlint-disable-next-line no-console
console.log(
  `macos-procargs smoke: OK (${support.supported ? 'read this process' : support.reason})`,
)
