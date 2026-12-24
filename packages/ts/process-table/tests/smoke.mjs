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

import {
  commandWords,
  psProcessTableArgv,
  readProcessTable,
  readProcessTableAsync,
} from '@osdlc/process-table'

assert.deepEqual(commandWords('node  server.js --port 8080'), [
  'node',
  'server.js',
  '--port',
  '8080',
])
assert.equal(psProcessTableArgv('linux').at(-1), 'pid=,ppid=,tty=,args=')

// Over a fake `ps`, so the check does not depend on the machine.
const table = readProcessTable({
  platform: 'linux',
  ps: { run: () => ({ exitCode: 0, stdout: '  501   500 pts/3    node server.js\n', stderr: '' }) },
  readText: (path) => (path === '/proc/501/cmdline' ? 'node\0server.js\0' : null),
  readLink: () => '/work/app',
})
assert.deepEqual([...table.rows.values()], [{ pid: 501, ppid: 500, command: 'node server.js' }])
assert.deepEqual(table.argv([501]).get(501), {
  first: 'node',
  argv: ['node', 'server.js'],
  words: ['node', 'server.js'],
  tty: '/dev/pts/3',
})
assert.equal(table.cwds([501]).get(501), '/work/app')
assert.equal(readProcessTable({ platform: 'win32' }), null)

// The real table, where there is one to read.
const real = readProcessTable()
if (process.platform === 'darwin' || process.platform === 'linux') {
  assert.ok(real !== null, 'the process table could not be read')
  assert.equal(real.rows.get(process.pid)?.ppid, process.ppid)
  const later = await readProcessTableAsync()
  assert.equal(
    (await later?.cwds([process.pid]))?.get(process.pid),
    real.cwds([process.pid]).get(process.pid),
  )
} else {
  assert.equal(real, null)
}

console.log('process-table smoke: OK')
