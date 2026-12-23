import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import { runApp, type AppRun } from '@osdlc/cli-tool/testing'
import { describe, expect, test } from 'vitest'

import { makeApp, parseShare } from '../src/cli.ts'
import { fakeTart, type FakeTart } from './fake-tart.ts'

const VM = 'macvm-a'
const SHARED = '/Volumes/My Shared Files'

function run(fake: FakeTart, argv: string[]): Promise<AppRun> {
  const app = makeApp({ tart: fake.tart, stateDir: fake.stateDir, pollMs: 0 })
  return runApp(app, argv, { cwd: '/', env: {} })
}

/** A VM started by the CLI with two read-write shares, `one` and `two`, and the guest's `cp`. */
async function startedWithShares(): Promise<{ fake: FakeTart; two: string }> {
  const fake = fakeTart({ [VM]: 'stopped' })
  const one = mkdtempSync(join(tmpdir(), 'mac-vm-one-'))
  const two = mkdtempSync(join(tmpdir(), 'mac-vm-two-'))
  // A cp into share `two` leaves a file there, as the guest's would; any other cp just succeeds.
  fake.onExec = (argv) => {
    if (argv[0] === '/bin/cp' && argv[2]?.startsWith(`${SHARED}/two/`)) {
      writeFileSync(join(two, basename(argv[2])), 'from the guest')
    }
    return {}
  }
  expect((await run(fake, ['start', VM, '--dir', `one:${one}`, '--dir', `two:${two}`])).exit).toBe(
    0,
  )
  return { fake, two }
}

describe('mac-vm', () => {
  test('exec prints both streams and exits with the guest command code', async () => {
    const fake = fakeTart({ 'macvm-a': 'running' })
    fake.onExec = () => ({ exitCode: 3, stdout: 'out\n', stderr: 'err\n' })
    const r = await run(fake, ['exec', 'macvm-a', '--', '/bin/sh', '-c', 'exit 3'])
    expect(r.exit).toBe(3)
    expect(r.out).toBe('out\n')
    expect(r.err).toBe('err\n')
    expect(fake.calls.at(-1)).toEqual(['exec', 'macvm-a', '/bin/sh', '-c', 'exit 3'])
  })

  test('a VM name without the prefix is refused before tart runs', async () => {
    const fake = fakeTart()
    const r = await run(fake, ['exec', 'sequoia-base', '--', 'true'])
    expect(r.exit).toBe(1)
    expect(r.err).toMatch(/must start with 'macvm-'/)
    expect(fake.calls).toEqual([])
  })

  test('list shows only the prefixed VMs', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped', 'macvm-a': 'running' })
    const r = await run(fake, ['list'])
    expect(r.exit).toBe(0)
    expect(r.out).toBe('macvm-a\trunning\n')
  })

  test('an unknown command is a usage error', async () => {
    const fake = fakeTart()
    const r = await run(fake, ['launchctl'])
    expect(r.exit).toBe(2)
    expect(r.err).toMatch(/unknown command 'launchctl'/)
    expect(fake.calls).toEqual([])
  })

  test('image --pull pulls an OCI reference', async () => {
    const fake = fakeTart()
    const r = await run(fake, ['image', 'ghcr.io/x/y:latest', '--pull'])
    expect(r.exit).toBe(0)
    expect(fake.calls.at(-1)).toEqual(['pull', 'ghcr.io/x/y:latest'])
    expect(r.out).toBe('ghcr.io/x/y:latest: pulled\n')
  })

  test('clone clones the image as the VM', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    expect((await run(fake, ['clone', 'sequoia-base', VM])).exit).toBe(0)
    expect(fake.calls.at(-1)).toEqual(['clone', 'sequoia-base', VM])
  })

  test('start runs tart headless with each --dir, then waits for the guest', async () => {
    const fake = fakeTart({ [VM]: 'stopped' })
    const r = await run(fake, ['start', VM, '--dir', 'rw:/tmp/x', '--dir', 'src:/tmp/y:ro'])
    expect(r.exit).toBe(0)
    expect(fake.calls).toContainEqual([
      'run',
      '--no-graphics',
      '--dir=rw:/tmp/x',
      '--dir=src:/tmp/y:ro',
      VM,
    ])
    expect(fake.calls.at(-1)).toEqual(['exec', VM, '/usr/bin/true'])
    expect(r.out).toMatch(/macvm-a is running \(tart run pid 777\) and answers/)
  })

  test('start waits as long as --wait-secs says', async () => {
    const fake = fakeTart({ [VM]: 'stopped' })
    fake.onExec = () => ({ exitCode: 1, stderr: 'agent not ready' })
    const r = await run(fake, ['start', VM, '--wait-secs', '0.001'])
    expect(r.exit).toBe(1)
    expect(r.err).toMatch(/did not answer within 0.001 s/)
  })

  test.each(['0', '-5', 'soon', 'Infinity'])('--wait-secs %s is a usage error', async (secs) => {
    const fake = fakeTart({ [VM]: 'running' })
    const r = await run(fake, ['wait', VM, `--wait-secs=${secs}`])
    expect(r.exit).toBe(2)
    expect(r.err).toMatch(/--wait-secs takes a number of seconds above 0/)
    expect(r.err).toMatch(/mac-vm wait/)
    expect(fake.calls).toEqual([])
  })

  test('a --wait-secs value given as the next word is checked too', async () => {
    const fake = fakeTart({ [VM]: 'running' })
    const r = await run(fake, ['wait', VM, '--wait-secs', '-5'])
    expect(r.exit).toBe(2)
    expect(r.err).toMatch(/--wait-secs/)
    expect(fake.calls).toEqual([])
  })

  test('copy-in goes through the --share named', async () => {
    const { fake } = await startedWithShares()
    const host = join(mkdtempSync(join(tmpdir(), 'mac-vm-host-')), 'in.txt')
    writeFileSync(host, 'to the guest')
    expect(
      (await run(fake, ['copy-in', VM, host, '/Users/admin/in.txt', '--share', 'two'])).exit,
    ).toBe(0)
    const cp = fake.calls.at(-1) ?? []
    expect(cp.slice(0, 3)).toEqual(['exec', VM, '/bin/cp'])
    expect(cp[3]).toMatch(/^\/Volumes\/My Shared Files\/two\/\.mac-vm-[0-9a-f]+$/)
    expect(cp[4]).toBe('/Users/admin/in.txt')
  })

  test('copy-out goes through the --share named', async () => {
    const { fake } = await startedWithShares()
    const host = join(mkdtempSync(join(tmpdir(), 'mac-vm-host-')), 'out.txt')
    expect(
      (await run(fake, ['copy-out', VM, '/Users/admin/out.txt', host, '--share', 'two'])).exit,
    ).toBe(0)
    const cp = fake.calls.at(-1) ?? []
    expect(cp.slice(0, 4)).toEqual(['exec', VM, '/bin/cp', '/Users/admin/out.txt'])
    expect(cp[4]).toMatch(/^\/Volumes\/My Shared Files\/two\/\.mac-vm-[0-9a-f]+$/)
    expect(readFileSync(host, 'utf8')).toBe('from the guest')
  })

  test('reboot restarts the guest and prints the new boot time', async () => {
    const fake = fakeTart({ [VM]: 'running' })
    let boot = 100
    fake.onExec = (argv) => {
      if (argv.includes('/sbin/shutdown')) boot = 1797667402
      return argv.includes('kern.boottime') ? { stdout: `{ sec = ${boot}, usec = 0 }\n` } : {}
    }
    const r = await run(fake, ['reboot', VM])
    expect(r.exit).toBe(0)
    expect(fake.calls).toContainEqual([
      'exec',
      VM,
      '/usr/bin/sudo',
      '-n',
      '/sbin/shutdown',
      '-r',
      'now',
    ])
    expect(r.out).toBe('macvm-a booted again at 2026-12-19T08:03:22.000Z\n')
  })

  test('stop stops a running VM', async () => {
    const fake = fakeTart({ [VM]: 'running' })
    expect((await run(fake, ['stop', VM])).exit).toBe(0)
    expect(fake.calls.at(-1)).toEqual(['stop', VM])
  })

  test('delete stops and deletes the VM', async () => {
    const fake = fakeTart({ [VM]: 'running' })
    const r = await run(fake, ['delete', VM])
    expect(r.exit).toBe(0)
    expect(fake.calls.filter((argv) => argv[0] !== 'list')).toEqual([
      ['stop', VM],
      ['delete', VM],
    ])
    expect(r.out).toBe('deleted macvm-a\n')
  })

  test("the state directory comes from the context's MAC_VM_STATE_DIR", async () => {
    const fake = fakeTart({ [VM]: 'stopped' })
    const stateDir = mkdtempSync(join(tmpdir(), 'mac-vm-ctx-state-'))
    const app = makeApp({ tart: fake.tart, pollMs: 0 })
    const r = await runApp(app, ['start', VM], { cwd: '/', env: { MAC_VM_STATE_DIR: stateDir } })
    expect(r.exit).toBe(0)
    expect(existsSync(join(stateDir, `${VM}.json`))).toBe(true)
  })

  test('--dir reads name:path and name:path:ro', () => {
    expect(parseShare('rw:/tmp/x')).toEqual({ name: 'rw', hostPath: '/tmp/x', readOnly: false })
    expect(parseShare('src:/tmp/y:ro')).toEqual({ name: 'src', hostPath: '/tmp/y', readOnly: true })
    expect(() => parseShare('/tmp/x')).toThrow(/name:path/)
    expect(() => parseShare('a:/b:rw')).toThrow(/name:path/)
    expect(() => parseShare('run:share')).toThrow(/refusing share path/)
  })
})
