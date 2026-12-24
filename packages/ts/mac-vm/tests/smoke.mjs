// Runs the built package under Node. The unit tests resolve the package name to
// the TypeScript source, so a broken emit could pass them and fail on the
// consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. `pnpm run smoke` runs it here, where the name resolves to
// this package's own dist/. `package-checks ts` copies it into a clean project
// that installed the tarball, so it must not import other repo files. It is
// not a test-runner suite and is not in `files`.
//
// It calls only what needs no `tart`: no VM is cloned, started or touched. The
// bin runs `--version` alone, which answers before any command.

import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import {
  checkVmName,
  defaultStateDir,
  dirArg,
  parseBootTime,
  VmNameError,
  vmNameFor,
} from '@osdlc/mac-vm'

assert.equal(checkVmName('macvm-smoke'), 'macvm-smoke')
assert.throws(() => checkVmName('sequoia-base'), VmNameError)
assert.equal(vmNameFor('smoke', new Date(2026, 11, 19, 1, 30)), 'macvm-smoke-20261219-0130')
assert.equal(dirArg({ name: 'rw', hostPath: '/tmp/x', readOnly: true }), '--dir=rw:/tmp/x:ro')
assert.equal(parseBootTime('{ sec = 1797661613, usec = 213760 }'), 1797661613)
assert.equal(defaultStateDir({ MAC_VM_STATE_DIR: '/tmp/mac-vm-smoke' }), '/tmp/mac-vm-smoke')

const bin = fileURLToPath(new URL('../bin/mac-vm.js', import.meta.resolve('@osdlc/mac-vm')))
const version = execFileSync(process.execPath, [bin, '--version'], { encoding: 'utf8' })
assert.match(version, /^mac-vm \d+\.\d+\.\d+/)

console.log('smoke ok')
