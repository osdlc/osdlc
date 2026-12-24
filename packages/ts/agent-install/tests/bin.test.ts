/**
 * What `src/bin.ts` reads from the process, and what a signal does to it. A
 * script stands in for npm; nothing is downloaded.
 */

import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const posix = process.platform === 'linux' || process.platform === 'darwin'
const bin = join(import.meta.dirname, '../src/bin.ts')

let dir: string

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-install-bin-')))
  mkdirSync(join(dir, 'bin'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const options = (env: Record<string, string> = {}) => ({
  cwd: dir,
  env: {
    PATH: `${join(dir, 'bin')}:${process.env['PATH']}`,
    HOME: join(dir, 'home'),
    ...env,
  },
})

function dryRun(env: Record<string, string>): string[] {
  const run = spawnSync(process.execPath, [bin, 'codex', '--dry-run'], {
    ...options(env),
    encoding: 'utf8',
  })
  expect(run.status, run.stderr).toBe(0)
  return run.stdout.split('\n')
}

/** Whether `pid` still runs. One that ended and waits for its parent to collect it (`Z`) does not. */
const runs = (pid: string) => {
  const state = spawnSync('ps', ['-o', 'stat=', '-p', pid], { encoding: 'utf8' }).stdout.trim()
  return state !== '' && !state.startsWith('Z')
}

describe.runIf(posix)('the agent-install bin', () => {
  test("an empty HOME means the home in the user's record", () => {
    expect(dryRun({ HOME: '' })[0]).toBe(`+ mkdir -p ${join(userInfo().homedir, '.local/bin')}`)
  })

  test('a relative HOME, RUNNER_TEMP or TMPDIR starts at the current folder', () => {
    const lines = dryRun({ HOME: 'h', RUNNER_TEMP: 'r' })
    expect(lines[0]).toBe(`+ mkdir -p ${dir}/h/.local/bin`)
    expect(lines[1]).toBe(`+ mkdir -p ${dir}/r/agent-install`)
    expect(dryRun({ TMPDIR: 't' })[1]).toBe(`+ mkdir -p ${dir}/t`)
  })

  test.each([
    ['SIGTERM', 143],
    ['SIGINT', 130],
    ['SIGHUP', 129],
  ] as const)(
    '%s stops the running program, and the exit code is %i',
    async (signal, code) => {
      const npm = join(dir, 'bin/npm')
      const pids = join(dir, 'pids')
      // npm and a child of its own, both of which must go.
      writeFileSync(
        npm,
        `#!/bin/sh\nsleep 60 &\necho $$ $! > ${pids}.part\nmv ${pids}.part ${pids}\nwait\n`,
      )
      chmodSync(npm, 0o755)
      const child = spawn(process.execPath, [bin, 'codex'], {
        ...options({ RUNNER_TEMP: join(dir, 'temp') }),
        stdio: ['ignore', 'ignore', 'pipe'],
      })
      let stderr = ''
      child.stderr.on('data', (chunk) => (stderr += chunk))
      const exit = new Promise((resolve) => child.on('close', resolve))
      await vi.waitFor(() => expect(existsSync(pids)).toBe(true), { timeout: 10_000 })
      child.kill(signal)
      expect(await exit).toBe(code)
      expect(stderr).toMatch(/ failed: stopped\n$/)
      for (const pid of readFileSync(pids, 'utf8').trim().split(' ')) {
        await vi.waitFor(() => expect(runs(pid)).toBe(false), { timeout: 10_000 })
      }
    },
    30_000,
  )
})
