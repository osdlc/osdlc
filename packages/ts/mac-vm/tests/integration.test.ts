/**
 * Opt in with `MAC_VM_INTEGRATION=1`; `MAC_VM_IMAGE` names the image (default `sequoia-base`),
 * which must be local already. Takes a few minutes and about no disk: the clone is copy-on-write.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test } from 'vitest'

import { MacVm, vmNameFor, withVm } from '../src/index.ts'

const enabled = process.env.MAC_VM_INTEGRATION === '1'
const image = process.env.MAC_VM_IMAGE ?? 'sequoia-base'

test.runIf(enabled)(
  'a real VM boots, runs commands, copies files, restarts and is deleted',
  async () => {
    const share = mkdtempSync(join(tmpdir(), 'mac-vm-it-'))
    const name = vmNameFor('it')
    await withVm(image, name, { shares: [{ name: 'rw', hostPath: share }] }, async (vm) => {
      const who = await vm.execChecked(['/usr/bin/id', '-un'])
      expect(who.stdout.trim()).not.toBe('')
      const failed = await vm.sh('echo out; echo err >&2; exit 7')
      expect(failed).toMatchObject({ exitCode: 7, stdout: 'out\n', stderr: 'err\n' })
      // The login session's launchd domain is there: what a login service needs.
      expect((await vm.sh('launchctl print gui/$(id -u) > /dev/null')).exitCode).toBe(0)

      writeFileSync(join(share, 'in.txt'), 'from the host\n')
      await vm.copyIn(join(share, 'in.txt'), '/tmp/in.txt')
      await vm.sh('tr a-z A-Z < /tmp/in.txt > /tmp/out.txt')
      await vm.copyOut('/tmp/out.txt', join(share, 'out.txt'))
      expect(readFileSync(join(share, 'out.txt'), 'utf8')).toBe('FROM THE HOST\n')

      const before = await vm.bootTime()
      const after = await vm.reboot()
      expect(after).toBeGreaterThan(before)
      expect((await vm.exec(['/usr/bin/true'])).exitCode).toBe(0)
    })
    expect(await MacVm.open(name).state()).toBeUndefined()
  },
  20 * 60 * 1000,
)
