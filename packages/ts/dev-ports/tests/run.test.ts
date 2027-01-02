/**
 * Tests for `dev-ports run`, through the real CLI and real child processes.
 *
 * The point of `run` is that the lease outlives the resolve, which only a
 * second process can observe. So each test starts the CLI with a
 * throwaway registry and a `node -e` child, and checks the lease files.
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { managedProcessRunner, spawnRunner } from '@osdlc/command-seam'

import { leaseDir } from '../src/resolve.ts'
import { runHolding } from '../src/run.ts'

const CLI = join(import.meta.dirname, '..', 'src', 'bin.ts')

// Its own band, apart from resolve.test.ts, since vitest runs files in parallel.
const SAMPLE = `
bands:
  testing:
    range: [29420, 29430]
    owner: packages/ts/dev-ports

ports:
  gamma:
    port: 29420
    band: testing
    project: packages/ts/dev-ports
  gamma-two:
    port: 29425
    band: testing
    project: packages/ts/dev-ports
`

let dir: string

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'dev-ports-run-'))
  writeFileSync(join(dir, 'dev-ports.yaml'), SAMPLE)
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** Start `dev-ports run <names> -- <command>`. `group` makes run lead its own process group. */
function startRunWith(names: string[], command: string[], group = false) {
  return managedProcessRunner(process.execPath).run([CLI, 'run', ...names, '--', ...command], {
    cwd: dir,
    env: { DEV_PORT_GAMMA: undefined, DEV_PORT_GAMMA_TWO: undefined },
    stdio: 'ignore',
    processGroup: group,
  })
}

/** Start `dev-ports run gamma -- node -e <script>`. */
function startRun(script: string, group = false) {
  return startRunWith(['gamma'], [process.execPath, '-e', script], group)
}

/** A child that writes its env and pid (as `CHILD_PID`) to `out`. */
function writeEnv(out: string): string {
  return `require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify({ ...process.env, CHILD_PID: String(process.pid) }));`
}

/** A child that writes its env to `out`, then waits until killed. */
function writeEnvThenWait(out: string): string {
  return `${writeEnv(out)} setInterval(() => {}, 1000)`
}

function readEnv(path: string): Record<string, string> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>
}

type LeaseRecord = { pid: number; holders?: { pid: number }[] }

/** Every lease on disk, by file name. */
function leases(): Map<string, LeaseRecord> {
  const found = new Map<string, LeaseRecord>()
  if (!existsSync(leaseDir())) return found
  for (const f of readdirSync(leaseDir())) {
    if (!f.endsWith('.lease')) continue
    found.set(f, JSON.parse(readFileSync(join(leaseDir(), f), 'utf8')) as LeaseRecord)
  }
  return found
}

function leasesOwnedBy(pid: number): string[] {
  return [...leases()].filter(([, l]) => l.pid === pid).map(([f]) => f)
}

async function waitFor(path: string, ms = 10_000): Promise<void> {
  const until = Date.now() + ms
  while (!existsSync(path)) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${path}`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function leaseFile(port: number): string {
  return join(leaseDir(), `${port}.lease`)
}

test('passes the ports to the child, holds the lease while it runs, releases it after', async () => {
  const out = join(dir, 'env-1.json')
  const run = startRun(writeEnvThenWait(out))
  try {
    await waitFor(out)
    const env = JSON.parse(readFileSync(out, 'utf8')) as Record<string, string>
    const port = Number(env['gamma'])
    expect(port).toBeGreaterThanOrEqual(29420)
    expect(env['DEV_PORT_GAMMA']).toBe(String(port))

    const lease = JSON.parse(readFileSync(leaseFile(port), 'utf8')) as { pid: number }
    expect(lease.pid).toBe(run.pid)

    // A resolve while the child runs must not hand out the same port.
    const resolved = spawnRunner(process.execPath).run([CLI, 'resolve', 'gamma'], {
      cwd: dir,
      env: { DEV_PORT_GAMMA: undefined },
      timeoutMs: 10_000,
    })
    expect(resolved.exitCode).toBe(0)
    const other = Number(resolved.stdout.trim().split('=')[1])
    expect(other).not.toBe(port)

    run.kill('SIGTERM')
    await run.exited
    expect(existsSync(leaseFile(port))).toBe(false)
  } finally {
    run.kill('SIGKILL')
  }
}, 20_000)

test('resolve leaves no lease behind, and a name given twice is one port', async () => {
  const resolved = spawnRunner(process.execPath).run([CLI, 'resolve', 'gamma-two', 'gamma-two'], {
    cwd: dir,
    env: { DEV_PORT_GAMMA_TWO: undefined },
    timeoutMs: 10_000,
  })
  const [first, second] = resolved.stdout.trim().split('\n')
  expect(first).toMatch(/^gamma-two=294\d\d$/)
  expect(second).toBe(first)
  expect(existsSync(leaseFile(Number(first!.split('=')[1])))).toBe(false)
}, 20_000)

test("passes through the child's exit code", async () => {
  const run = startRun('process.exit(7)')
  const exit = await run.exited
  expect(exit.exitCode).toBe(7)
}, 20_000)

test('releases the leases after a normal exit, and sets bare NAME only for identifiers', async () => {
  const out = join(dir, 'env-normal.json')
  const run = startRunWith(['gamma', 'gamma-two'], [process.execPath, '-e', writeEnv(out)])
  const exit = await run.exited
  expect(exit.exitCode).toBe(0)

  const env = readEnv(out)
  const port = Number(env['DEV_PORT_GAMMA'])
  const portTwo = Number(env['DEV_PORT_GAMMA_TWO'])
  expect(port).toBeGreaterThanOrEqual(29420)
  expect(portTwo).toBeGreaterThanOrEqual(29420)
  expect(env['gamma']).toBe(String(port))
  expect('gamma-two' in env).toBe(false)

  expect(existsSync(leaseFile(port))).toBe(false)
  expect(existsSync(leaseFile(portTwo))).toBe(false)
  expect(leasesOwnedBy(run.pid)).toEqual([])
}, 20_000)

test('exits 127 and leaves no lease when the command cannot start', async () => {
  const run = startRunWith(['gamma'], [join(dir, 'no-such-command')])
  const exit = await run.exited
  expect(exit.exitCode).toBe(127)
  expect(leasesOwnedBy(run.pid)).toEqual([])
}, 20_000)

test('releases the leases when the spawn itself throws', async () => {
  let released = 0
  const before = process.listenerCount('SIGTERM')
  await expect(
    runHolding('x', [], {
      env: {},
      release: () => released++,
      runner: () => ({
        run: () => {
          throw new Error('boom')
        },
      }),
    }),
  ).rejects.toThrow('boom')
  expect(released).toBe(1)
  expect(process.listenerCount('SIGTERM')).toBe(before)
})

test('a nested dev-ports call reuses the port and takes no second lease', async () => {
  const out = join(dir, 'env-nested.json')
  const inner = [
    process.execPath,
    CLI,
    'run',
    'gamma',
    '--',
    process.execPath,
    '-e',
    writeEnvThenWait(out),
  ]
  const run = startRunWith(['gamma'], inner)
  try {
    await waitFor(out)
    const env = readEnv(out)
    const port = Number(env['DEV_PORT_GAMMA'])
    expect(env['gamma']).toBe(String(port))

    // This file's band only: other test files lease ports at the same time.
    const live = [...leases()].filter(
      ([file, l]) => /^294[23]\d\.lease$/.test(file) && l.pid !== run.pid && isAlive(l.pid),
    )
    expect(live).toEqual([])
    const owned = leasesOwnedBy(run.pid)
    expect(owned).toEqual([`${port}.lease`])

    run.kill('SIGTERM')
    const exit = await run.exited
    expect(exit.exitCode).toBe(128 + 15)
    expect(existsSync(leaseFile(port))).toBe(false)
  } finally {
    run.kill('SIGKILL')
  }
}, 20_000)

test('forwards SIGTERM to the child', async () => {
  const out = join(dir, 'env-2.json')
  const got = join(dir, 'got-sigterm')
  // The child handles SIGTERM and exits 3, so a 3 from run proves the signal
  // reached the child and was not just run itself stopping.
  const script = `
    const fs = require('fs')
    process.on('SIGTERM', () => { fs.writeFileSync(${JSON.stringify(got)}, ''); process.exit(3) })
    fs.writeFileSync(${JSON.stringify(out)}, '')
    setInterval(() => {}, 1000)
  `
  const run = startRun(script)
  try {
    await waitFor(out)
    run.kill('SIGTERM')
    const exit = await run.exited
    expect(existsSync(got)).toBe(true)
    expect(exit.exitCode).toBe(3)
  } finally {
    run.kill('SIGKILL')
  }
}, 20_000)

test('exits 128+15 when the forwarded SIGTERM kills the child', async () => {
  const out = join(dir, 'env-3.json')
  const run = startRun(writeEnvThenWait(out))
  try {
    await waitFor(out)
    run.kill('SIGTERM')
    const exit = await run.exited
    expect(exit.signal).toBeNull()
    expect(exit.exitCode).toBe(128 + 15)
  } finally {
    run.kill('SIGKILL')
  }
}, 20_000)

test('a Ctrl-C to the process group reaches the child once', async () => {
  const ready = join(dir, 'ready-sigint')
  const log = join(dir, 'sigint-log')
  // The child exits 10 + the number of SIGINTs it saw, 500 ms after the first.
  const script = `
    const fs = require('fs')
    let n = 0
    process.on('SIGINT', () => {
      n++
      fs.appendFileSync(${JSON.stringify(log)}, 'i')
      if (n === 1) setTimeout(() => process.exit(10 + n), 500)
    })
    fs.writeFileSync(${JSON.stringify(ready)}, '')
    setInterval(() => {}, 1000)
  `
  const run = startRun(script, true)
  try {
    await waitFor(ready)
    // What the terminal does on Ctrl-C: signal every process in the group.
    process.kill(-run.pid, 'SIGINT')
    const exit = await run.exited
    expect(readFileSync(log, 'utf8')).toBe('i')
    expect(exit.exitCode).toBe(11)
  } finally {
    run.kill('SIGKILL')
  }
}, 20_000)

test('a SIGKILLed run leaves the lease held while its child lives', async () => {
  const out = join(dir, 'env-orphan.json')
  const run = startRun(writeEnvThenWait(out))
  let childPid = 0
  let port = 0
  try {
    await waitFor(out)
    const env = readEnv(out)
    childPid = Number(env['CHILD_PID'])
    port = Number(env['DEV_PORT_GAMMA'])
    // The child can write its file before run has recorded it in the lease.
    const read = () => JSON.parse(readFileSync(leaseFile(port), 'utf8')) as LeaseRecord
    await vi.waitFor(() => expect(read().holders).toBeDefined(), 10_000)
    const lease = read()
    expect(lease.pid).toBe(run.pid)
    expect(lease.holders?.map((h) => h.pid)).toEqual([childPid])

    run.kill('SIGKILL')
    await run.exited
    expect(isAlive(childPid)).toBe(true)

    const resolved = spawnRunner(process.execPath).run([CLI, 'resolve', 'gamma'], {
      cwd: dir,
      env: { DEV_PORT_GAMMA: undefined },
      timeoutMs: 10_000,
    })
    expect(resolved.exitCode).toBe(0)
    expect(Number(resolved.stdout.trim().split('=')[1])).not.toBe(port)
  } finally {
    run.kill('SIGKILL')
    if (childPid > 0 && isAlive(childPid)) process.kill(childPid, 'SIGKILL')
    if (port > 0) rmSync(leaseFile(port), { force: true })
  }
}, 20_000)
