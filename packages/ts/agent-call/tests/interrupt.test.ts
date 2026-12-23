/**
 * With command-seam's signal forwarding installed in the host, a signal to the
 * host kills the agent's process group, and a signal to the `agent-call`
 * command does too. Each runs as a child node process, so the signal does not
 * reach the test runner.
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, expect, test } from 'vitest'

const posix = process.platform !== 'win32'
const dir = mkdtempSync(join(tmpdir(), 'agent-call-interrupt-'))

const PACKAGE_DIR = join(import.meta.dirname, '..')
const HOST = join(import.meta.dirname, 'support', 'interrupt-host.mjs')
// The host runs the emitted JavaScript: the sources use syntax that Node's
// type stripping does not run. It sits under node_modules/.cache, so the
// package's dependencies resolve from it.
const EMITTED = join(PACKAGE_DIR, 'node_modules', '.cache', 'interrupt-host')

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
  rmSync(EMITTED, { recursive: true, force: true })
})

beforeAll(() => {
  execFileSync(
    join(PACKAGE_DIR, 'node_modules', '.bin', 'tsc'),
    ['-p', 'tsconfig.build.json', '--outDir', EMITTED, '--incremental', 'false'],
    { cwd: PACKAGE_DIR, stdio: 'inherit' },
  )
}, 60_000)

/** A fake agent that writes its pid and stays alive. */
function fakeAgent(name: string): { binary: string; pidFile: string } {
  const bin = join(dir, name)
  mkdirSync(bin, { recursive: true })
  const pidFile = join(dir, `${name}.pid`)
  const binary = join(bin, 'agent')
  writeFileSync(binary, `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 30\n`, { mode: 0o755 })
  return { binary, pidFile }
}

/** The pid the fake agent wrote. Fails when `parent` ends before the agent starts. */
async function readPid(pidFile: string, parent: ChildProcess): Promise<number> {
  while (!existsSync(pidFile) || readFileSync(pidFile, 'utf8').trim() === '') {
    if (parent.exitCode !== null || parent.signalCode !== null) {
      throw new Error(`ended (${parent.exitCode ?? parent.signalCode}) before the agent started`)
    }
    await new Promise((r) => setTimeout(r, 20))
  }
  return Number(readFileSync(pidFile, 'utf8').trim())
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function gone(pid: number): Promise<boolean> {
  const end = performance.now() + 3_000
  while (performance.now() < end) {
    if (!alive(pid)) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return false
}

function startHost(binary: string, extra: string[] = []) {
  const host = spawn(process.execPath, [HOST, EMITTED, binary, ...extra], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let out = ''
  host.stdout.on('data', (d: Buffer) => (out += d.toString()))
  const exited = new Promise<number | null>((res) => host.on('exit', (code) => res(code)))
  return { host, exited, output: () => out }
}

test.skipIf(!posix)(
  'SIGINT to a host with forwarding installed kills the agent group and exits 130',
  async () => {
    const { binary, pidFile } = fakeAgent('sigint')
    const { host, exited } = startHost(binary)
    let pid = 0
    try {
      pid = await readPid(pidFile, host)
      expect(alive(pid)).toBe(true)
      host.kill('SIGINT')
      expect(await exited).toBe(130)
      expect(await gone(pid)).toBe(true)
    } finally {
      if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL')
      host.kill('SIGKILL')
    }
  },
  20_000,
)

test.skipIf(!posix)(
  'SIGTERM to the host kills the agent group and exits 143',
  async () => {
    const { binary, pidFile } = fakeAgent('sigterm')
    const { host, exited } = startHost(binary)
    let pid = 0
    try {
      pid = await readPid(pidFile, host)
      host.kill('SIGTERM')
      expect(await exited).toBe(143)
      expect(await gone(pid)).toBe(true)
    } finally {
      if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL')
      host.kill('SIGKILL')
    }
  },
  20_000,
)

test.skipIf(!posix)(
  'a host that already got the signal starts no agent: the call fails with spawn-failed',
  async () => {
    const { binary, pidFile } = fakeAgent('refused')
    const { host, exited, output } = startHost(binary, ['--again'])
    let pid = 0
    try {
      pid = await readPid(pidFile, host)
      rmSync(pidFile)
      host.kill('SIGTERM')
      expect(await exited).toBe(143)
      expect(await gone(pid)).toBe(true)
      const second = /second=(.*)/.exec(output())?.[1]
      expect(second).toBeDefined()
      expect(JSON.parse(second!)).toMatchObject({ reason: 'spawn-failed' })
      expect(second).toContain('SIGTERM')
      // The second call started nothing: the fake agent never wrote its pid.
      expect(existsSync(pidFile)).toBe(false)
    } finally {
      if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL')
      host.kill('SIGKILL')
    }
  },
  20_000,
)

/** The `agent-call run` command on a fake `claude` that stays alive. */
function startCommand(name: string, flags: string[] = []) {
  const { binary, pidFile } = fakeAgent(name)
  const cwd = join(dir, name)
  renameSync(binary, join(cwd, 'claude'))
  writeFileSync(join(cwd, 'spec.yml'), 'run:\n  prompt: [{text: hi}]\n')
  const command = spawn(
    process.execPath,
    [join(EMITTED, 'cli', 'bin.js'), 'run', 'spec.yml', '--agent', 'claude', ...flags],
    {
      cwd,
      env: { ...process.env, PATH: `${cwd}:${process.env['PATH'] ?? ''}` },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  return { command, pidFile }
}

test.skipIf(!posix).each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
  '%s to the agent-call command stops the agent, prints the result and exits 130',
  async (signal) => {
    const { command, pidFile } = startCommand(`cli-${signal}`)
    let out = ''
    command.stdout.on('data', (d: Buffer) => (out += d.toString()))
    const closed = new Promise<number | null>((res) => command.on('close', (code) => res(code)))
    let pid = 0
    try {
      pid = await readPid(pidFile, command)
      command.kill(signal)
      expect(await closed).toBe(130)
      expect(await gone(pid)).toBe(true)
      expect(JSON.parse(out)).toMatchObject({ ok: false, error: { reason: 'timeout' } })
    } finally {
      if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL')
      command.kill('SIGKILL')
    }
  },
  20_000,
)

test.skipIf(!posix)(
  'an interrupted agent-call command exits 130 when nobody reads its output any more',
  async () => {
    const { command, pidFile } = startCommand('cli-gone')
    const exited = new Promise<number | null>((res) => command.on('exit', (code) => res(code)))
    let pid = 0
    try {
      pid = await readPid(pidFile, command)
      command.stdout.destroy()
      command.kill('SIGHUP')
      expect(await exited).toBe(130)
      expect(await gone(pid)).toBe(true)
    } finally {
      if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL')
      command.kill('SIGKILL')
    }
  },
  20_000,
)

test.skipIf(!posix)(
  'agent-call stops the agent and exits 1 when a write fails with no signal',
  async () => {
    const { command, pidFile } = startCommand('cli-write', ['--explain'])
    const exited = new Promise<number | null>((res) => command.on('exit', (code) => res(code)))
    let pid = 0
    try {
      // `--explain` writes to stderr just before the agent starts.
      command.stderr.destroy()
      expect(await exited).toBe(1)
      // The agent may have been stopped before it wrote its pid. Give one that lives time to.
      await new Promise((r) => setTimeout(r, 500))
      if (existsSync(pidFile)) pid = Number(readFileSync(pidFile, 'utf8').trim())
      expect(pid > 0 && alive(pid)).toBe(false)
    } finally {
      if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL')
      command.kill('SIGKILL')
    }
  },
  20_000,
)
