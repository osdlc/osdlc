import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fakeProcess } from '@osdlc/command-seam/testing'
import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  bootVm,
  checkVmName,
  defaultStateDir,
  dirArg,
  ensureImage,
  MacVm,
  parseBootTime,
  vmNameFor,
  VmNameError,
  withVm,
} from '../src/index.ts'
import { fakeTart, type FakeTart } from './fake-tart.ts'

const VM = 'macvm-test'
const BOOT = (sec: number) => ({ stdout: `{ sec = ${sec}, usec = 1 } Sat Dec 19 06:26:53 2026\n` })

function opts(fake: FakeTart) {
  return { tart: fake.tart, stateDir: fake.stateDir, pollMs: 0 }
}

/** A running VM named `VM`, started with one read-write share at a fresh host folder. */
async function running(fake: FakeTart): Promise<{ vm: MacVm; shareDir: string }> {
  fake.vms.set(VM, 'stopped')
  const shareDir = mkdtempSync(join(tmpdir(), 'mac-vm-share-'))
  const vm = MacVm.open(VM, opts(fake))
  await vm.start({ shares: [{ name: 'rw', hostPath: shareDir }] })
  return { vm, shareDir }
}

describe('names', () => {
  test.each(['macvm-a', 'macvm-accept-20261219-0130', 'macvm-0'])('%s is taken', (name) => {
    expect(checkVmName(name)).toBe(name)
  })

  test.each(['sequoia-base', 'macvm-', 'MACVM-a', 'macvm-A', 'macvm--a', 'macvm-a b', 'macvm-a;x'])(
    '%s is refused',
    (name) => {
      expect(() => checkVmName(name)).toThrow(VmNameError)
    },
  )

  test('open refuses a name without the prefix, and runs nothing', () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    expect(() => MacVm.open('sequoia-base', opts(fake))).toThrow(VmNameError)
    expect(fake.calls).toEqual([])
  })

  test('vmNameFor stamps the label with the local time', () => {
    expect(vmNameFor('accept', new Date(2026, 11, 19, 1, 30))).toBe('macvm-accept-20261219-0130')
  })
})

describe('tart', () => {
  test('a share is name:path, with :ro when read-only', () => {
    expect(dirArg({ name: 'rw', hostPath: '/tmp/x' })).toBe('--dir=rw:/tmp/x')
    expect(dirArg({ name: 'w', hostPath: '/tmp/y', readOnly: true })).toBe('--dir=w:/tmp/y:ro')
  })

  test.each(['relative/path', '/a:b', '/a,b'])('a share path %s is refused', (hostPath) => {
    expect(() => dirArg({ name: 'rw', hostPath })).toThrow(/refusing share path/)
  })

  test('a share name with a colon is refused', () => {
    expect(() => dirArg({ name: 'a:b', hostPath: '/tmp' })).toThrow(/refusing share name/)
  })

  test('ensureImage finds a local image, and pulls only an OCI reference when asked', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    const t = fake.tart
    expect(await ensureImage(t, fake.stateDir, 'sequoia-base')).toBe('present')
    await expect(ensureImage(t, fake.stateDir, 'tahoe-base', { pull: true })).rejects.toThrow(
      /only an OCI reference/,
    )
    await expect(ensureImage(t, fake.stateDir, 'ghcr.io/x/y:latest')).rejects.toThrow(/pass pull/)
    expect(fake.calls.some((argv) => argv[0] === 'pull')).toBe(false)
    expect(await ensureImage(t, fake.stateDir, 'ghcr.io/x/y:latest', { pull: true })).toBe('pulled')
    expect(fake.calls.at(-1)).toEqual(['pull', 'ghcr.io/x/y:latest'])
  })
})

describe('MacVm', () => {
  test('clone clones the image under the name, with Tart pruning nothing', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    await MacVm.clone('sequoia-base', VM, opts(fake))
    const at = fake.calls.findIndex((argv) => argv[0] === 'clone')
    expect(fake.calls[at]).toEqual(['clone', 'sequoia-base', VM])
    expect(fake.envs[at]).toEqual({ TART_NO_AUTO_PRUNE: '1' })
  })

  test('clone refuses a name Tart already has', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped', [VM]: 'stopped' })
    await expect(MacVm.clone('sequoia-base', VM, opts(fake))).rejects.toThrow(/already exists/)
    expect(fake.calls.some((argv) => argv[0] === 'clone')).toBe(false)
  })

  test('start runs tart headless with the shares, in a group that outlives this process', async () => {
    const fake = fakeTart()
    const { vm, shareDir } = await running(fake)
    expect(fake.process.calls[0]?.argv).toEqual([
      'run',
      '--no-graphics',
      `--dir=rw:${shareDir}`,
      VM,
    ])
    expect(fake.process.calls[0]?.opts).toMatchObject({ processGroup: true, unref: true })
    expect(vm.shares()).toEqual([{ name: 'rw', hostPath: shareDir }])
    // A later process finds the shares in the record.
    expect(MacVm.open(VM, opts(fake)).shares()).toEqual(vm.shares())
  })

  test('start throws when tart run cannot be spawned, and writes no record', async () => {
    const fake = fakeTart({ [VM]: 'stopped' })
    const never = fakeProcess({ pid: -1 })
    never.exit({ exitCode: 1, neverExited: true, reason: 'spawn', error: 'spawn tart ENOENT' })
    fake.tart = { ...fake.tart, process: never.runner }
    const vm = MacVm.open(VM, opts(fake))
    await expect(vm.start()).rejects.toThrow(/did not start: .*tart.*not installed/)
    expect(vm.shares()).toEqual([])
  })

  test('start refuses a VM that runs already', async () => {
    const fake = fakeTart({ [VM]: 'running' })
    await expect(MacVm.open(VM, opts(fake)).start()).rejects.toThrow(/already running/)
  })

  test('exec names the VM, returns the exit code and both streams, and -i carries input', async () => {
    const fake = fakeTart()
    const { vm } = await running(fake)
    fake.onExec = () => ({ exitCode: 7, stdout: 'out\n', stderr: 'err\n' })
    const result = await vm.exec(['/bin/sh', '-c', 'exit 7'])
    expect(result).toMatchObject({ exitCode: 7, stdout: 'out\n', stderr: 'err\n' })
    expect(fake.calls.at(-1)).toEqual(['exec', VM, '/bin/sh', '-c', 'exit 7'])
    await vm.exec(['/bin/cat'], { input: 'x' })
    expect(fake.calls.at(-1)).toEqual(['exec', '-i', VM, '/bin/cat'])
    await expect(vm.execChecked(['/usr/bin/false'])).rejects.toThrow()
  })

  test('waitReady tries until the agent answers', async () => {
    const fake = fakeTart()
    const { vm } = await running(fake)
    let tries = 0
    fake.onExec = () => (++tries < 3 ? { exitCode: 1, stderr: 'agent not ready' } : {})
    await vm.waitReady(10_000)
    expect(tries).toBe(3)
  })

  test('waitReady gives up at its deadline, saying why', async () => {
    const fake = fakeTart()
    const { vm } = await running(fake)
    fake.onExec = () => ({ exitCode: 1, stderr: 'agent not ready' })
    await expect(vm.waitReady(1)).rejects.toThrow(/did not answer within .*agent not ready/)
  })

  test('waitReady stops waiting when tart run ends', async () => {
    const fake = fakeTart()
    const { vm } = await running(fake)
    fake.onExec = () => ({ exitCode: 1, stderr: 'agent not ready' })
    fake.process.exit({ exitCode: 1 })
    await expect(vm.waitReady(60_000)).rejects.toThrow(/ended \(exit 1\)/)
  })

  test('reboot restarts the guest and waits for a later boot time', async () => {
    const fake = fakeTart()
    const { vm } = await running(fake)
    let booted = 100
    const reads: number[] = []
    fake.onExec = (argv) => {
      if (argv.includes('/sbin/shutdown')) {
        booted = 200
        return { exitCode: 1, stderr: 'Transport became inactive' }
      }
      if (argv.includes('/usr/bin/true')) return {}
      reads.push(booted)
      // The first read after the restart finds the agent gone.
      return reads.length === 2 ? { exitCode: 1, stderr: 'unavailable' } : BOOT(booted)
    }
    expect(await vm.reboot(10_000)).toBe(200)
    expect(fake.calls.filter((argv) => argv.includes('/sbin/shutdown'))).toEqual([
      ['exec', VM, '/usr/bin/sudo', '-n', '/sbin/shutdown', '-r', 'now'],
    ])
  })

  test('reboot throws with stderr when sudo is refused, before any shutdown', async () => {
    const fake = fakeTart()
    const { vm } = await running(fake)
    fake.onExec = (argv) =>
      argv.includes('/usr/bin/true')
        ? { exitCode: 1, stderr: 'sudo: a password is required' }
        : BOOT(100)
    await expect(vm.reboot(10_000)).rejects.toThrow(/a password is required/)
    expect(fake.calls.some((argv) => argv.includes('/sbin/shutdown'))).toBe(false)
  })

  test('reboot throws with the shutdown stderr when the guest does not restart', async () => {
    const fake = fakeTart()
    const { vm } = await running(fake)
    fake.onExec = (argv) =>
      argv.includes('/sbin/shutdown')
        ? { exitCode: 1, stderr: 'shutdown: NOT super-user' }
        : argv.includes('/usr/bin/true')
          ? {}
          : BOOT(100)
    await expect(vm.reboot(0)).rejects.toThrow(
      /did not come back.*exited 1: shutdown: NOT super-user/,
    )
  })

  test('parseBootTime reads the seconds', () => {
    expect(parseBootTime(BOOT(1797661613).stdout)).toBe(1797661613)
    expect(parseBootTime('nonsense')).toBeUndefined()
  })

  test('copyIn and copyOut go through the read-write share and leave nothing in it', async () => {
    const fake = fakeTart()
    const { vm, shareDir } = await running(fake)
    const guest = new Map<string, string>()
    const shared = '/Volumes/My Shared Files/rw/'
    fake.onExec = ([cmd, from, to]) => {
      if (cmd !== '/bin/cp' || !from || !to) return { exitCode: 1 }
      const read = (p: string) =>
        p.startsWith(shared)
          ? readFileSync(join(shareDir, p.slice(shared.length)), 'utf8')
          : guest.get(p)
      const body = read(from)
      if (body === undefined) return { exitCode: 1, stderr: 'no such file' }
      if (to.startsWith(shared)) writeFileSync(join(shareDir, to.slice(shared.length)), body)
      else guest.set(to, body)
      return {}
    }
    const hostDir = mkdtempSync(join(tmpdir(), 'mac-vm-host-'))
    writeFileSync(join(hostDir, 'in.txt'), 'hello')
    await vm.copyIn(join(hostDir, 'in.txt'), '/Users/admin/in.txt')
    expect(guest.get('/Users/admin/in.txt')).toBe('hello')
    await vm.copyOut('/Users/admin/in.txt', join(hostDir, 'out.txt'))
    expect(readFileSync(join(hostDir, 'out.txt'), 'utf8')).toBe('hello')
    expect(readdirSync(shareDir)).toEqual([])
  })

  test('a copy needs a read-write share', async () => {
    const fake = fakeTart({ [VM]: 'stopped' })
    const vm = MacVm.open(VM, opts(fake))
    await vm.start({ shares: [{ name: 'ro', hostPath: '/tmp', readOnly: true }] })
    await expect(vm.copyIn('/etc/hosts', '/tmp/hosts')).rejects.toThrow(/no read-write share/)
  })

  test('delete stops a running VM, deletes it and its record', async () => {
    const fake = fakeTart()
    const { vm } = await running(fake)
    await vm.delete()
    expect(fake.calls.filter((argv) => argv[0] !== 'list')).toEqual([
      ['run', '--no-graphics', expect.stringMatching(/^--dir=rw:/), VM],
      ['stop', VM],
      ['delete', VM],
    ])
    expect(fake.vms.has(VM)).toBe(false)
    expect(existsSync(join(fake.stateDir, `${VM}.json`))).toBe(false)
  })
})

describe('defaultStateDir', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test('reads MAC_VM_STATE_DIR', () => {
    vi.stubEnv('MAC_VM_STATE_DIR', '/tmp/mac-vm-state')
    expect(defaultStateDir()).toBe('/tmp/mac-vm-state')
  })

  test('a relative MAC_VM_STATE_DIR is refused', () => {
    expect(() => defaultStateDir({ MAC_VM_STATE_DIR: '.state', HOME: '/h' })).toThrow(
      /MAC_VM_STATE_DIR must be an absolute path, not '.state'/,
    )
  })

  test('MAC_VM_STATE_DIR wins over the osdlc variables', () => {
    expect(defaultStateDir({ MAC_VM_STATE_DIR: '/m', OSDLC_ROOT: '/r', HOME: '/h' })).toBe('/m')
  })

  // The osdlc homes are pinned to Xdg, so macOS and Linux share these paths; Windows has its own.
  describe.skipIf(process.platform === 'win32')('else the osdlc state home', () => {
    test('is ~/.local/state/osdlc/mac-vm with no variable set', () => {
      expect(defaultStateDir({ HOME: '/h' })).toBe('/h/.local/state/osdlc/mac-vm')
    })

    test('XDG_STATE_HOME moves it', () => {
      expect(defaultStateDir({ HOME: '/h', XDG_STATE_HOME: '/x' })).toBe('/x/osdlc/mac-vm')
    })

    test('OSDLC_STATE_DIR moves it', () => {
      expect(defaultStateDir({ HOME: '/h', OSDLC_STATE_DIR: '/s' })).toBe('/s/osdlc/mac-vm')
    })

    test('OSDLC_ROOT moves it', () => {
      expect(defaultStateDir({ HOME: '/h', OSDLC_ROOT: '/r' })).toBe('/r/state/osdlc/mac-vm')
    })
  })
})

describe('records', () => {
  test('a record that is not JSON is an error, not a VM with no shares', async () => {
    const fake = fakeTart()
    const { vm } = await running(fake)
    writeFileSync(join(fake.stateDir, `${VM}.json`), '{"shares": [')
    expect(() => vm.shares()).toThrow(/the record of 'macvm-test' at .* is not JSON/)
  })

  test('a record that cannot be read is an error with its path', async () => {
    const fake = fakeTart({ [VM]: 'stopped' })
    mkdirSync(join(fake.stateDir, `${VM}.json`))
    expect(() => MacVm.open(VM, opts(fake)).shares()).toThrow(
      /cannot read the record of 'macvm-test' at .*macvm-test\.json/,
    )
  })

  test('waitReady still says tart run ended when the record is not JSON', async () => {
    const fake = fakeTart()
    const { vm } = await running(fake)
    writeFileSync(join(fake.stateDir, `${VM}.json`), '{"shares": [')
    fake.onExec = () => ({ exitCode: 1, stderr: 'agent not ready' })
    fake.process.exit({ exitCode: 1 })
    await expect(vm.waitReady(60_000)).rejects.toThrow(/ended \(exit 1\).*see its log/)
  })

  test('no record is no shares', () => {
    const fake = fakeTart({ [VM]: 'stopped' })
    expect(MacVm.open(VM, opts(fake)).shares()).toEqual([])
  })
})

describe('bootVm', () => {
  test('clones, starts and waits, and leaves the VM running', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    const vm = await bootVm('sequoia-base', VM, opts(fake))
    expect(vm.name).toBe(VM)
    expect(fake.vms.get(VM)).toBe('running')
  })

  test('deletes the VM it cloned when the guest never answers', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    fake.onExec = () => ({ exitCode: 1, stderr: 'agent not ready' })
    await expect(bootVm('sequoia-base', VM, { ...opts(fake), readyMs: 1 })).rejects.toThrow(
      /did not answer/,
    )
    expect(fake.vms.has(VM)).toBe(false)
  })

  test('leaves the VM when its own clone failed', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    fake.fail.clone = { exitCode: 1, stderr: `VM "${VM}" already exists` }
    await expect(bootVm('sequoia-base', VM, opts(fake))).rejects.toThrow(/already exists/)
    expect(fake.vms.has(VM)).toBe(true)
    expect(fake.calls).not.toContainEqual(['delete', VM])
  })
})

describe('withVm', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('refuses a name Tart has, and leaves that VM alone', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped', [VM]: 'running' })
    await expect(withVm('sequoia-base', VM, opts(fake), async () => 1)).rejects.toThrow(
      /already exists/,
    )
    expect(fake.vms.get(VM)).toBe('running')
    expect(fake.calls.filter((argv) => argv[0] !== 'list')).toEqual([])
  })

  test('a clone that fails, as when another run cloned the name first, leaves the VM', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    // The other run's VM appears between our check and our clone, and our clone fails.
    fake.fail.clone = { exitCode: 1, stderr: `VM "${VM}" already exists` }
    await expect(withVm('sequoia-base', VM, opts(fake), async () => 1)).rejects.toThrow(
      /already exists/,
    )
    expect(fake.vms.has(VM)).toBe(true)
    expect(fake.calls.filter((argv) => argv[0] === 'stop' || argv[0] === 'delete')).toEqual([])
  })

  test('a signal before the clone returns deletes nothing', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    let atExit: string[][] = []
    let exited: (code: number) => void = () => {}
    const exit = new Promise<number>((resolve) => {
      exited = resolve
    })
    vi.spyOn(process, 'exit').mockImplementation(((n?: number) => {
      atExit = [...fake.calls]
      exited(n ?? 0)
    }) as typeof process.exit)
    fake.onCall = (argv) => {
      if (argv[0] === 'clone') process.emit('SIGTERM', 'SIGTERM')
    }
    const run = withVm('sequoia-base', VM, opts(fake), async () => 1)
    expect(await exit).toBe(143)
    expect(atExit.filter((argv) => argv[0] === 'stop' || argv[0] === 'delete')).toEqual([])
    // process.exit is mocked, so the run goes on; its own end deletes the VM it cloned.
    await run
    expect(fake.vms.has(VM)).toBe(false)
  })

  test('deletes the VM when the guest never answers', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    fake.onExec = () => ({ exitCode: 1, stderr: 'agent not ready' })
    await expect(
      withVm('sequoia-base', VM, { ...opts(fake), readyMs: 1 }, async () => 1),
    ).rejects.toThrow(/did not answer/)
    expect(fake.vms.has(VM)).toBe(false)
    expect(fake.calls.filter((argv) => argv[0] === 'delete')).toEqual([['delete', VM]])
  })

  test('a delete that fails after the work threw is logged, and the work error thrown', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    fake.fail.delete = { exitCode: 1, stderr: 'VM is busy' }
    const written: string[] = []
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      written.push(String(chunk))
      return true
    })
    await expect(
      withVm('sequoia-base', VM, opts(fake), async () => {
        throw new Error('the work failed')
      }),
    ).rejects.toThrow('the work failed')
    expect(written.join('')).toMatch(/could not delete 'macvm-test'/)
  })

  test.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const)('on %s deletes the VM and exits %i', async (signal, code) => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    const before = process.listenerCount(signal)
    let exited: (code: number) => void = () => {}
    const exit = new Promise<number>((resolve) => {
      exited = resolve
    })
    vi.spyOn(process, 'exit').mockImplementation(((n?: number) => {
      exited(n ?? 0)
    }) as typeof process.exit)
    let release: () => void = () => {}
    const run = withVm('sequoia-base', VM, opts(fake), async () => {
      process.emit(signal, signal)
      // A second signal while the delete runs changes nothing.
      process.emit(signal, signal)
      await new Promise<void>((resolve) => {
        release = resolve
      })
    })
    expect(await exit).toBe(code)
    expect(fake.vms.has(VM)).toBe(false)
    expect(fake.calls.filter((argv) => argv[0] === 'delete')).toEqual([['delete', VM]])
    release()
    await run
    expect(process.listenerCount(signal)).toBe(before)
  })

  test('a signal as the work throws deletes the VM once, then exits', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    const events: string[] = []
    vi.spyOn(process, 'exit').mockImplementation(((n?: number) => {
      events.push(`exit ${n}`)
    }) as typeof process.exit)
    // A terminal's Ctrl-C reaches the `tart exec` too, so the work fails in the same moment.
    const run = withVm('sequoia-base', VM, opts(fake), async () => {
      process.emit('SIGINT', 'SIGINT')
      throw new Error('tart exec was killed')
    }).catch((error: Error) => {
      events.push(error.message)
    })
    await run
    expect(events).toEqual(['exit 130', 'tart exec was killed'])
    expect(fake.vms.has(VM)).toBe(false)
    expect(fake.calls.filter((argv) => argv[0] === 'stop' || argv[0] === 'delete')).toEqual([
      ['stop', VM],
      ['delete', VM],
    ])
  })

  test("a signal that kills the run's own tart stop gets the VM deleted on a second try", async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    const exits: number[] = []
    vi.spyOn(process, 'exit').mockImplementation(((n?: number) => {
      exits.push(n ?? 0)
    }) as typeof process.exit)
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    let stops = 0
    fake.onCall = (argv) => {
      if (argv[0] !== 'stop') return
      stops += 1
      // The first stop dies of the signal that the terminal sends the whole process group.
      if (stops === 1) {
        fake.fail.stop = { exitCode: 143, stderr: 'terminated' }
        process.emit('SIGHUP', 'SIGHUP')
      } else {
        delete fake.fail.stop
      }
    }
    await expect(withVm('sequoia-base', VM, opts(fake), async () => 1)).rejects.toThrow()
    expect(exits).toEqual([129])
    expect(fake.vms.has(VM)).toBe(false)
    // The first delete ended at its failed stop; only the retry reaches `tart delete`.
    expect(fake.calls.filter((argv) => argv[0] === 'delete')).toEqual([['delete', VM]])
  })

  test('with two runs, a signal exits only when both have cleaned up', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    const other = 'macvm-test-b'
    const atExit: boolean[] = []
    vi.spyOn(process, 'exit').mockImplementation((() => {
      atExit.push(fake.vms.has(other))
    }) as typeof process.exit)
    let release: () => void = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    const entered: Promise<void>[] = []
    const work = () => {
      let enter: () => void = () => {}
      entered.push(new Promise<void>((resolve) => (enter = resolve)))
      return async () => {
        enter()
        await released
      }
    }
    // The kept run has nothing to delete, so its handler is done at once.
    const kept = withVm('sequoia-base', VM, { ...opts(fake), keep: true }, work())
    const deleted = withVm('sequoia-base', other, opts(fake), work())
    await vi.waitFor(() => expect(entered.length).toBe(2))
    await Promise.all(entered)
    process.emit('SIGINT', 'SIGINT')
    await vi.waitFor(() => expect(atExit.length).toBe(2))
    expect(atExit).toEqual([false, false])
    release()
    await Promise.all([kept, deleted])
    expect(fake.vms.get(VM)).toBe('running')
  })

  test('deletes the VM when the work throws', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    await expect(
      withVm('sequoia-base', VM, opts(fake), async () => {
        throw new Error('the work failed')
      }),
    ).rejects.toThrow('the work failed')
    expect(fake.vms.has(VM)).toBe(false)
  })

  test('keep leaves the VM running', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    const answer = await withVm('sequoia-base', VM, { ...opts(fake), keep: true }, async (vm) => {
      return (await vm.exec(['/usr/bin/true'])).exitCode
    })
    expect(answer).toBe(0)
    expect(fake.vms.get(VM)).toBe('running')
  })

  test('every exec of a whole run names the prefixed VM', async () => {
    const fake = fakeTart({ 'sequoia-base': 'stopped' })
    fake.onExec = (argv) => (argv.includes('kern.boottime') ? BOOT(fake.calls.length) : {})
    await withVm('sequoia-base', VM, opts(fake), async (vm) => {
      await vm.sh('launchctl print gui/$(id -u)')
      await vm.reboot(10_000)
    })
    const execs = fake.calls.filter((argv) => argv[0] === 'exec')
    expect(execs.length).toBeGreaterThan(3)
    for (const argv of execs) expect(argv[1]).toBe(VM)
  })
})
