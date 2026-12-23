/**
 * Group registry and signal forwarding: a host that gets SIGTERM must not
 * leave the process trees it started with `processGroup: true` behind.
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { constants, tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test, vi } from 'vitest'

import {
  forwardedExitCode,
  forwardedSignal,
  groupStartRefusal,
  installGroupSignalForwarding,
  liveProcessGroups,
  managedProcessRunner,
  spawnRunnerAsync,
  spawnRunnerBytesAsync,
} from '../src/index.ts'
import { alive, gone, reap } from './support/procs.ts'

const CWD = process.cwd()
const posix = process.platform !== 'win32'
const HOST = join(import.meta.dirname, 'support', 'forwarding-host.ts')
const SEQUENCE_HOST = join(import.meta.dirname, 'support', 'sequence-host.ts')

/** Spawn the host script under this runtime. Resolves with the pids it prints once ready. */
async function startHost(extra: string[] = []) {
  const host = spawn(process.execPath, [HOST, ...extra], { stdio: ['ignore', 'pipe', 'inherit'] })
  let out = ''
  const ready = new Promise<{ grandchild: number }>((resolve, reject) => {
    host.stdout.on('data', (d: Buffer) => {
      out += d.toString()
      const m = /grandchild=(\d+)/.exec(out)
      if (m) resolve({ grandchild: Number(m[1]) })
    })
    host.on('exit', () => reject(new Error(`host exited early: ${out}`)))
  })
  return { host, ready }
}

/** Wait until the group is released, so it cannot reach the next test. */
async function released(pid: number): Promise<void> {
  const end = performance.now() + 5_000
  while (liveProcessGroups().includes(pid) && performance.now() < end) {
    await new Promise((r) => setTimeout(r, 25))
  }
  expect(liveProcessGroups()).not.toContain(pid)
}

test.skipIf(!posix)(
  'the async runner registers a group and unregisters it once the group is empty',
  async () => {
    const before = liveProcessGroups().length
    const run = spawnRunnerAsync('sh').run(['-c', 'sleep 0.3'], { cwd: CWD, processGroup: true })
    expect(liveProcessGroups().length).toBe(before + 1)
    await run
    // Released once the group is empty, which may take a later poll. The async
    // runner exposes no pid, so the count is all there is to check. If the
    // wait times out, the count is still before + 1.
    const end = performance.now() + 3_000
    while (liveProcessGroups().length > before && performance.now() < end) {
      await new Promise((r) => setTimeout(r, 25))
    }
    expect(liveProcessGroups().length).toBe(before)
  },
)

test.skipIf(!posix)('a run without processGroup is not registered', async () => {
  const before = liveProcessGroups().length
  const run = spawnRunnerAsync('sh').run(['-c', 'true'], { cwd: CWD })
  expect(liveProcessGroups().length).toBe(before)
  await run
})

test.skipIf(!posix)('the listeners are armed before a group child is spawned', async () => {
  // The child can run and the host be signalled before spawn returns.
  const { spawnTrackedGroup } = await import('../src/groups.ts')
  expect(liveProcessGroups()).toEqual([])
  const uninstall = installGroupSignalForwarding({ exit: () => {} })
  try {
    const before = process.listenerCount('SIGTERM')
    let during = -1
    const { untrack } = spawnTrackedGroup(() => {
      during = process.listenerCount('SIGTERM')
      return { pid: undefined }
    })
    expect(during).toBe(before + 1)
    // No pid, so nothing is registered, and the listeners are removed again.
    expect(untrack).toBeUndefined()
    expect(process.listenerCount('SIGTERM')).toBe(before)
  } finally {
    uninstall()
  }
})

test.skipIf(!posix)('the managed runner registers a group until the leader exits', async () => {
  const before = liveProcessGroups().length
  const h = managedProcessRunner('sh').run(['-c', 'sleep 30'], { cwd: CWD, processGroup: true })
  expect(liveProcessGroups()).toContain(h.pid)
  h.kill('SIGKILL')
  await h.exited
  // The group is released once it is empty. It can still answer
  // `kill(-pid, 0)` for a moment after the leader's exit is reported, and the
  // release then waits for the next poll. Wait for the release itself.
  const end = performance.now() + 3_000
  while (liveProcessGroups().includes(h.pid) && performance.now() < end) {
    await new Promise((r) => setTimeout(r, 25))
  }
  expect(liveProcessGroups()).not.toContain(h.pid)
  expect(liveProcessGroups().length).toBe(before)
})

test.skipIf(!posix)(
  "an unref'd managed group is not registered: it may outlive the host",
  async () => {
    const before = liveProcessGroups().length
    const h = managedProcessRunner('sh').run(['-c', 'sleep 30'], {
      cwd: CWD,
      processGroup: true,
      unref: true,
    })
    expect(liveProcessGroups().length).toBe(before)
    h.kill('SIGKILL')
    await h.exited
  },
)

test.skipIf(!posix)(
  "a signal to the host leaves an unref'd group alive: it may outlive the host",
  async () => {
    const { host, ready } = await startHost(['--unref'])
    const exited = new Promise<number | null>((res) => host.on('exit', (code) => res(code)))
    const { grandchild } = await ready
    try {
      expect(alive(grandchild)).toBe(true)
      host.kill('SIGTERM')
      await exited
      // Forwarding would have killed it within the 500 ms grace; wait past that.
      await new Promise((res) => setTimeout(res, 1_000))
      expect(alive(grandchild)).toBe(true)
    } finally {
      reap(grandchild)
      host.kill('SIGKILL')
    }
  },
  20_000,
)

for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  test.skipIf(!posix)(
    `${sig} to the host kills a grandchild and exits 128+signo`,
    async () => {
      const { host, ready } = await startHost()
      const exited = new Promise<number | null>((res) => host.on('exit', (code) => res(code)))
      const { grandchild } = await ready
      try {
        expect(alive(grandchild)).toBe(true)
        host.kill(sig)
        const code = await exited
        expect(code).toBe(128 + { SIGTERM: 15, SIGINT: 2, SIGHUP: 1 }[sig])
        expect(await gone(grandchild)).toBe(true)
      } finally {
        reap(grandchild)
        host.kill('SIGKILL')
      }
    },
    20_000,
  )
}

test.skipIf(!posix)(
  'a detached child the caller spawned and registered through the public API is killed with the host',
  async () => {
    const { host, ready } = await startHost(['--own-spawn'])
    const exited = new Promise<number | null>((res) => host.on('exit', (code) => res(code)))
    const { grandchild } = await ready
    try {
      expect(alive(grandchild)).toBe(true)
      host.kill('SIGTERM')
      expect(await exited).toBe(143)
      expect(await gone(grandchild)).toBe(true)
    } finally {
      reap(grandchild)
      host.kill('SIGKILL')
    }
  },
  20_000,
)

test.skipIf(!posix)('groupStartRefusal is undefined until a signal has been forwarded', () => {
  expect(groupStartRefusal()).toBeUndefined()
})

test.skipIf(!posix)(
  'an async group stays registered after the run settles, so SIGTERM still kills a background member',
  async () => {
    const { host, ready } = await startHost(['--async-background'])
    const exited = new Promise<number | null>((res) => host.on('exit', (code) => res(code)))
    const { grandchild } = await ready
    try {
      expect(alive(grandchild)).toBe(true)
      host.kill('SIGTERM')
      expect(await exited).toBe(143)
      expect(await gone(grandchild)).toBe(true)
    } finally {
      reap(grandchild)
      host.kill('SIGKILL')
    }
  },
  20_000,
)

test.skipIf(!posix)(
  "a normal host exit leaves a settled async run's background member running",
  async () => {
    const { host, ready } = await startHost(['--async-background', '--exit'])
    const exited = new Promise<number | null>((res) => host.on('exit', (code) => res(code)))
    const { grandchild } = await ready
    try {
      expect(await exited).toBe(0)
      expect(alive(grandchild)).toBe(true)
    } finally {
      reap(grandchild)
    }
  },
  20_000,
)

test.skipIf(!posix)(
  'a normal host exit kills the group of an async run still in flight',
  async () => {
    const { host, ready } = await startHost(['--in-flight', '--exit'])
    const exited = new Promise<number | null>((res) => host.on('exit', (code) => res(code)))
    const { grandchild } = await ready
    try {
      expect(await exited).toBe(0)
      expect(await gone(grandchild)).toBe(true)
    } finally {
      reap(grandchild)
    }
  },
  20_000,
)

test.skipIf(!posix)(
  'a grandchild that ignores SIGTERM gets SIGKILL after the grace',
  async () => {
    const { host, ready } = await startHost(['--stubborn'])
    const exited = new Promise<number | null>((res) => host.on('exit', (code) => res(code)))
    const { grandchild } = await ready
    try {
      host.kill('SIGTERM')
      expect(await exited).toBe(143)
      expect(await gone(grandchild, 4_000)).toBe(true)
    } finally {
      reap(grandchild)
      host.kill('SIGKILL')
    }
  },
  20_000,
)

test.skipIf(!posix)(
  'a host with its own SIGTERM listener keeps the exit but groups still die',
  async () => {
    const { host, ready } = await startHost(['--own-handler'])
    const exited = new Promise<number | null>((res) => host.on('exit', (code) => res(code)))
    const { grandchild } = await ready
    try {
      host.kill('SIGTERM')
      // The host's own handler exits 7 after the forwarded kill.
      expect(await exited).toBe(7)
      expect(await gone(grandchild)).toBe(true)
    } finally {
      reap(grandchild)
      host.kill('SIGKILL')
    }
  },
  20_000,
)

test.skipIf(!posix)(
  'a host process.once listener keeps the exit, and a later run is not refused',
  async () => {
    const { host, ready } = await startHost(['--own-once'])
    let out = ''
    host.stdout.on('data', (d: Buffer) => (out += d.toString()))
    const exited = new Promise<number | null>((res) => host.on('exit', (code) => res(code)))
    const { grandchild } = await ready
    try {
      host.kill('SIGTERM')
      expect(await exited).toBe(7)
      expect(out).toContain('later=0')
      expect(await gone(grandchild)).toBe(true)
    } finally {
      reap(grandchild)
      host.kill('SIGKILL')
    }
  },
  20_000,
)

test.skipIf(!posix)(
  "a second signal the host does not listen for starts the stopping state, after the host's own",
  async () => {
    const codes: number[] = []
    const uninstall = installGroupSignalForwarding({
      graceMs: 5_000,
      exit: (code) => codes.push(code),
    })
    const own = () => {}
    process.on('SIGINT', own)
    const run = { cwd: CWD, processGroup: true }
    const h = managedProcessRunner('sh').run(['-c', 'sleep 30'], run)
    try {
      // The host's listener owns this one's exit: no stopping state.
      process.emit('SIGINT')
      expect(codes).toEqual([])
      expect(forwardedSignal()).toBeUndefined()
      // Nothing else listens for this one, so forwarding ends the host.
      process.emit('SIGTERM')
      expect(codes).toEqual([143])
      expect(forwardedSignal()).toBe('SIGTERM')
      expect(forwardedExitCode()).toBe(143)
      const refused = await managedProcessRunner('sh').run(['-c', 'true'], run).exited
      expect(refused).toMatchObject({ neverExited: true, reason: 'abort' })
    } finally {
      process.off('SIGINT', own)
      h.kill('SIGKILL')
      await released(h.pid)
      uninstall()
    }
  },
)

test.skipIf(!posix)(
  'a second signal that the host listens for does not keep a stopping host alive',
  async () => {
    const codes: number[] = []
    const uninstall = installGroupSignalForwarding({
      graceMs: 5_000,
      exit: (code) => codes.push(code),
    })
    let own = 0
    const listener = () => own++
    process.on('SIGINT', listener)
    const h = managedProcessRunner('sh').run(['-c', 'trap "" TERM; sleep 30 & wait; wait'], {
      cwd: CWD,
      processGroup: true,
    })
    try {
      // Nothing else listens for this one, so forwarding is ending the host.
      process.emit('SIGTERM')
      process.emit('SIGINT')
      expect(own).toBe(1)
      await released(h.pid)
      // Well inside the 5 s grace: the second signal cut it short.
      await vi.waitFor(() => expect(codes).toEqual([143]), { timeout: 2_000 })
      expect(forwardedExitCode()).toBe(143)
    } finally {
      process.off('SIGINT', listener)
      h.kill('SIGKILL')
      await released(h.pid)
      uninstall()
    }
    expect(codes).toEqual([143])
  },
)

test.skipIf(!posix)('an uninstall after a repeat signal does not exit the host twice', async () => {
  const codes: number[] = []
  const uninstall = installGroupSignalForwarding({ graceMs: 100, exit: (c) => codes.push(c) })
  const h = managedProcessRunner('sh').run(['-c', 'sleep 30'], { cwd: CWD, processGroup: true })
  try {
    process.emit('SIGTERM')
    process.emit('SIGTERM')
    expect(codes).toEqual([143])
  } finally {
    uninstall()
    await released(h.pid)
  }
  // Past the grace: the first signal's kill has ended too.
  await new Promise((r) => setTimeout(r, 200))
  expect(codes).toEqual([143])
})

test.skipIf(!posix)('listeners are armed only while a group is live', async () => {
  const before = process.listenerCount('SIGTERM')
  const uninstall = installGroupSignalForwarding({ exit: () => {} })
  try {
    expect(process.listenerCount('SIGTERM')).toBe(before)
    const run = spawnRunnerAsync('sh').run(['-c', 'sleep 0.3'], { cwd: CWD, processGroup: true })
    expect(process.listenerCount('SIGTERM')).toBe(before + 1)
    expect(process.listenerCount('exit')).toBeGreaterThan(0)
    await run
    expect(process.listenerCount('SIGTERM')).toBe(before)
  } finally {
    uninstall()
  }
})

test.skipIf(!posix)(
  'a managed group stays registered after its leader exits until it is empty',
  async () => {
    const before = liveProcessGroups().length
    const h = managedProcessRunner('sh').run(['-c', 'sleep 30 & echo $!'], {
      cwd: CWD,
      processGroup: true,
    })
    await h.exited
    try {
      expect(liveProcessGroups()).toContain(h.pid)
      process.kill(-h.pid, 'SIGKILL')
      const end = performance.now() + 3000
      while (liveProcessGroups().includes(h.pid) && performance.now() < end) {
        await new Promise((r) => setTimeout(r, 50))
      }
      expect(liveProcessGroups().length).toBe(before)
    } finally {
      try {
        process.kill(-h.pid, 'SIGKILL')
      } catch {}
    }
  },
  10_000,
)

test.skipIf(!posix)(
  'a host that exits first still SIGKILLs a SIGTERM-ignoring group',
  async () => {
    const { host, ready } = await startHost(['--stubborn', '--own-handler-immediate'])
    const exited = new Promise<number | null>((res) => host.on('exit', (code) => res(code)))
    const { grandchild } = await ready
    try {
      host.kill('SIGTERM')
      expect(await exited).toBe(9)
      expect(await gone(grandchild)).toBe(true)
    } finally {
      reap(grandchild)
      host.kill('SIGKILL')
    }
  },
  20_000,
)

test.skipIf(!posix)(
  'a repeat signal during the grace window kills at once and exits',
  async () => {
    // graceMs is 30 s in this host, so only the escalation can end it quickly.
    const { host, ready } = await startHost(['--stubborn', '--long-grace'])
    const exited = new Promise<number | null>((res) => host.on('exit', (code) => res(code)))
    const { grandchild } = await ready
    try {
      const start = performance.now()
      host.kill('SIGTERM')
      await new Promise((r) => setTimeout(r, 300))
      host.kill('SIGTERM')
      expect(await exited).toBe(143)
      expect(performance.now() - start).toBeLessThan(10_000)
      expect(await gone(grandchild)).toBe(true)
    } finally {
      reap(grandchild)
      host.kill('SIGKILL')
    }
  },
  20_000,
)

test.skipIf(!posix)('a group unregistered during the grace window is not SIGKILLed', async () => {
  // A group that ignores SIGTERM, standing in for a pid the OS has since reused.
  const bystander = spawn('sh', ['-c', 'trap "" TERM; sleep 30'], {
    detached: true,
    stdio: 'ignore',
  })
  const pid = bystander.pid!
  // Let sh install its trap before the first SIGTERM.
  await new Promise((r) => setTimeout(r, 200))
  const { trackGroup } = await import('../src/groups.ts')
  const uninstall = installGroupSignalForwarding({ graceMs: 300, exit: () => {} })
  const untrack = trackGroup(pid)
  try {
    process.emit('SIGTERM')
    untrack()
    await new Promise((r) => setTimeout(r, 700))
    expect(alive(pid)).toBe(true)
  } finally {
    uninstall()
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {}
  }
})

test.skipIf(!posix)(
  'after a forwarded signal, a host that goes on to a second run starts nothing',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'command-seam-sequence-'))
    const marker = join(dir, 'second-ran')
    const host = spawn(process.execPath, [SEQUENCE_HOST, marker], {
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    let out = ''
    const started = new Promise<void>((resolve) => {
      host.stdout.on('data', (d: Buffer) => {
        out += d.toString()
        if (out.includes('first-started')) resolve()
      })
    })
    const exited = new Promise<number | null>((res) => host.on('exit', (code) => res(code)))
    try {
      await started
      host.kill('SIGTERM')
      expect(await exited).toBe(143)
      // Give a second run that did start time to write its marker.
      await new Promise((r) => setTimeout(r, 300))
      expect(existsSync(marker)).toBe(false)
      expect(out).toContain('second=abort')
    } finally {
      host.kill('SIGKILL')
      rmSync(dir, { recursive: true, force: true })
    }
  },
  20_000,
)

test.skipIf(!posix)(
  'once a signal is forwarded, new group runs are refused and forwardedSignal names it',
  async () => {
    const uninstall = installGroupSignalForwarding({ graceMs: 300, exit: () => {} })
    try {
      expect(forwardedSignal()).toBeUndefined()
      const first = spawnRunnerAsync('sh').run(['-c', 'sleep 30'], { cwd: CWD, processGroup: true })
      process.emit('SIGTERM')
      expect(forwardedSignal()).toBe('SIGTERM')
      expect(forwardedExitCode()).toBe(143)
      expect((await first).reason).toBe('signal')

      const refused = await spawnRunnerAsync('sh').run(['-c', 'echo ran'], {
        cwd: CWD,
        processGroup: true,
      })
      expect(refused).toMatchObject({ neverExited: true, reason: 'abort', stdout: '' })
      expect(refused.error).toBe('not started: the host got SIGTERM and is stopping')
      const managed = managedProcessRunner('sh').run(['-c', 'sleep 30'], {
        cwd: CWD,
        processGroup: true,
      })
      expect(managed.pid).toBe(-1)
      expect(await managed.exited).toMatchObject({ reason: 'abort', neverExited: true })
      // `killTree` runs in a group on POSIX, so it is refused too.
      const tree = await spawnRunnerAsync('sh').run(['-c', 'echo ran'], {
        cwd: CWD,
        killTree: true,
      })
      expect(tree).toMatchObject({ neverExited: true, reason: 'abort', stdout: '' })
      // A bytes runner's refused run still has a Buffer for stdout.
      const raw = await spawnRunnerBytesAsync('sh').run(['-c', 'echo ran'], {
        cwd: CWD,
        processGroup: true,
      })
      expect(raw).toMatchObject({ neverExited: true, reason: 'abort' })
      expect(raw.stdout).toEqual(Buffer.alloc(0))
      // A run without a group is not the forwarding's to refuse.
      expect((await spawnRunnerAsync('sh').run(['-c', 'echo ran'], { cwd: CWD })).stdout).toBe(
        'ran\n',
      )
    } finally {
      uninstall()
    }
    expect(forwardedSignal()).toBeUndefined()
    expect(forwardedExitCode()).toBeUndefined()
  },
  10_000,
)

test.skipIf(!posix)(
  'an aborted group stays registered until its SIGKILL follow-up empties it',
  async () => {
    const controller = new AbortController()
    let pid = 0
    const run = spawnRunnerAsync('sh').run(['-c', 'trap "" TERM; sleep 30'], {
      cwd: CWD,
      processGroup: true,
      signal: controller.signal,
      onSpawn: (p) => {
        pid = p
      },
    })
    // Let sh install its trap before the abort's SIGTERM.
    await new Promise((r) => setTimeout(r, 200))
    controller.abort()
    expect((await run).reason).toBe('abort')
    try {
      expect(liveProcessGroups()).toContain(pid)
      const end = performance.now() + 4_000
      while (liveProcessGroups().includes(pid) && performance.now() < end) {
        await new Promise((r) => setTimeout(r, 50))
      }
      expect(liveProcessGroups()).not.toContain(pid)
    } finally {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {}
    }
  },
  10_000,
)

test.skipIf(!posix)(
  'a host whose own listener keeps running gets its groups killed but can start new ones',
  async () => {
    const own = () => {}
    process.on('SIGTERM', own)
    const uninstall = installGroupSignalForwarding({ graceMs: 300, exit: () => {} })
    try {
      const first = spawnRunnerAsync('sh').run(['-c', 'sleep 30'], { cwd: CWD, processGroup: true })
      process.emit('SIGTERM')
      expect((await first).reason).toBe('signal')
      expect(forwardedSignal()).toBeUndefined()
      const next = await spawnRunnerAsync('sh').run(['-c', 'echo ran'], {
        cwd: CWD,
        processGroup: true,
      })
      expect(next).toMatchObject({ exitCode: 0, stdout: 'ran\n' })
    } finally {
      uninstall()
      process.off('SIGTERM', own)
    }
  },
  10_000,
)

test.skipIf(!posix)(
  'signals limits forwarding to the signals named, and leaves the others alone',
  async () => {
    const term = process.listenerCount('SIGTERM')
    const usr2 = process.listenerCount('SIGUSR2')
    const uninstall = installGroupSignalForwarding({
      signals: ['SIGUSR2'],
      graceMs: 300,
      exit: () => {},
    })
    try {
      const first = spawnRunnerAsync('sh').run(['-c', 'sleep 30'], { cwd: CWD, processGroup: true })
      expect(process.listenerCount('SIGTERM')).toBe(term)
      expect(process.listenerCount('SIGUSR2')).toBe(usr2 + 1)
      process.emit('SIGUSR2')
      expect(forwardedSignal()).toBe('SIGUSR2')
      expect(forwardedExitCode()).toBe(128 + constants.signals.SIGUSR2)
      expect((await first).reason).toBe('signal')
    } finally {
      uninstall()
    }
    expect(forwardedSignal()).toBeUndefined()
  },
  10_000,
)

test.skipIf(!posix)(
  'a second install returns the same uninstall and keeps the first options',
  async () => {
    let exits = 0
    const before = process.listenerCount('SIGTERM')
    const first = installGroupSignalForwarding({ signals: ['SIGUSR2'], exit: () => {} })
    try {
      const second = installGroupSignalForwarding({ signals: ['SIGTERM'], exit: () => exits++ })
      expect(second).toBe(first)
      // The first install's signal list still applies while a group is live.
      const run = spawnRunnerAsync('sh').run(['-c', 'true'], { cwd: CWD, processGroup: true })
      expect(process.listenerCount('SIGTERM')).toBe(before)
      await run
    } finally {
      first()
    }
    expect(forwardedSignal()).toBeUndefined()
    expect(exits).toBe(0)
  },
)
