/**
 * The README's `withVm` example, run through the package name the way a consumer imports it. It
 * runs against the fake `tart` in tests/fake-tart.ts, so no VM is touched.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test } from 'vitest'

import { withVm, vmNameFor } from '@osdlc/mac-vm'

import { fakeTart } from '../tests/fake-tart.ts'

test('README: withVm clones, runs the work and deletes the VM', async () => {
  const fake = fakeTart({ 'tahoe-base': 'stopped' })
  let boot = 100
  fake.onExec = (argv) => {
    if (argv.includes('/sbin/shutdown')) boot = 200
    return argv.includes('kern.boottime') ? { stdout: `{ sec = ${boot}, usec = 0 }\n` } : {}
  }
  const share = mkdtempSync(join(tmpdir(), 'mac-vm-readme-'))
  const tool = join(share, 'tool')
  writeFileSync(tool, '')
  const name = vmNameFor('my-test')

  const exitCode = await withVm(
    'tahoe-base',
    name,
    {
      shares: [{ name: 'rw', hostPath: share }],
      tart: fake.tart,
      stateDir: fake.stateDir,
      pollMs: 0,
    },
    async (vm) => {
      await vm.copyIn(tool, '/Users/admin/tool')
      const run = await vm.exec(['/Users/admin/tool', 'install'])
      await vm.reboot()
      await vm.execChecked(['/bin/launchctl', 'print', 'gui/501/my.label'])
      return run.exitCode
    },
  )

  expect(exitCode).toBe(0)
  expect(fake.calls).toContainEqual(['exec', name, '/Users/admin/tool', 'install'])
  expect(fake.vms.has(name)).toBe(false)
})
