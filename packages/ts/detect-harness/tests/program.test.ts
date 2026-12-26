/** `harnessOfProgram`: a program's install folder, else its own help, to the harness it is. */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  asAsync,
  spawnRunner,
  type CommandResult,
  type CommandRunner,
  type NeverExitedReason,
} from '@osdlc/command-seam'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { harnessOfProgram, harnessOfProgramAsync } from '../src/index.ts'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'program-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

/** Moves the clock `ms` on. */
function later(ms: number): void {
  const now = performance.now() + ms
  vi.spyOn(performance, 'now').mockReturnValue(now)
}

/** A file at `path` under the test's folder. */
function file(path: string, text = ''): string {
  const at = join(root, path)
  mkdirSync(dirname(at), { recursive: true })
  writeFileSync(at, text)
  chmodSync(at, 0o755)
  return at
}

/** A runner that prints `stdout`, and the argument lists it was given. */
function prints(stdout: string, exitCode = 0) {
  const calls: string[][] = []
  const runner: CommandRunner = {
    run(argv) {
      calls.push(argv)
      return { exitCode, stdout, stderr: '' }
    },
  }
  return { runner, calls }
}

/** A runner whose program never exited by itself. */
function never(reason: NeverExitedReason) {
  const calls: string[][] = []
  const runner: CommandRunner = {
    run(argv) {
      calls.push(argv)
      return { exitCode: 1, stdout: GROK_HELP, stderr: '', neverExited: true, reason }
    },
  }
  return { runner, calls }
}

// The first lines of `agent --help` from Grok Build 1.0.116, run under that name.
const GROK_HELP = 'Grok Build TUI\n\nUsage: agent [OPTIONS] [PROMPT]... [COMMAND]\n'

describe('harnessOfProgram', () => {
  test('a program is asked for its help, once until the file changes', () => {
    const agent = file('bin/agent', 'one')
    const { runner, calls } = prints(GROK_HELP)
    expect(harnessOfProgram(agent, { runner })).toBe('grok')
    expect(harnessOfProgram(agent, { runner })).toBe('grok')
    expect(calls).toEqual([['--help']])

    file('bin/agent', 'another program')
    const cursor = prints('Usage: agent [options]\n\nStart the Cursor Agent\n')
    expect(harnessOfProgram(agent, cursor)).toBe('cursor')
    expect(cursor.calls).toHaveLength(1)
  })

  test('Cursor’s install folder answers through a link, and nothing is run', () => {
    const real = file('share/cursor-agent/versions/2026.11.22/cursor-agent')
    mkdirSync(join(root, 'bin'))
    const link = join(root, 'bin/agent')
    symlinkSync(real, link)
    const { runner, calls } = prints(GROK_HELP)
    expect(harnessOfProgram(link, { runner })).toBe('cursor')
    expect(calls).toEqual([])
  })

  test('null, not a guess: help that names neither, or both', () => {
    expect(harnessOfProgram(file('a/agent'), prints('Monitoring agent 7'))).toBeNull()
    expect(harnessOfProgram(file('b/agent'), prints('Grok Build, or Cursor Agent'))).toBeNull()
    // The version line of Grok Build and of an older Grok CLI alike.
    expect(harnessOfProgram(file('c/agent'), prints('grok 1.0.116 (d45bc0d81417)'))).toBeNull()
  })

  test('a program that failed is null, and is not run again for a minute', () => {
    const agent = file('bin/agent')
    const failing = prints(GROK_HELP, 1)
    // Stops the clock, so that the minute is exact.
    later(0)
    expect(harnessOfProgram(agent, failing)).toBeNull()
    later(59_999)
    expect(harnessOfProgram(agent, failing)).toBeNull()
    expect(failing.calls).toHaveLength(1)
    later(1)
    expect(harnessOfProgram(agent, prints(GROK_HELP))).toBe('grok')
  })

  test('an answer, and that a program wrote without end, are kept for good', () => {
    const grok = file('grok/agent')
    const endless = file('endless/agent')
    const { runner, calls } = prints(GROK_HELP)
    const flood = never('output')
    for (const _ of [1, 2]) {
      expect(harnessOfProgram(grok, { runner })).toBe('grok')
      expect(harnessOfProgram(endless, flood)).toBeNull()
      later(3_600_000)
    }
    expect(calls).toHaveLength(1)
    expect(flood.calls).toHaveLength(1)
  })

  test('one that did not start, or was stopped from outside, is asked again', () => {
    const agent = file('bin/agent')
    const throwing: CommandRunner = {
      run: () => {
        throw new Error('spawn EACCES')
      },
    }
    expect(harnessOfProgram(agent, { runner: throwing })).toBeNull()
    for (const reason of ['spawn', 'signal'] as const) {
      expect(harnessOfProgram(agent, never(reason))).toBeNull()
    }
    expect(harnessOfProgram(agent, prints(GROK_HELP))).toBe('grok')
  })

  test('one that took too long is asked again when it is given longer, or after a minute', () => {
    const agent = file('bin/agent')
    const slow = never('timeout')
    later(0)
    expect(harnessOfProgram(agent, { ...slow, timeoutMs: 100 })).toBeNull()
    later(59_999)
    expect(harnessOfProgram(agent, { ...slow, timeoutMs: 100 })).toBeNull()
    expect(slow.calls).toHaveLength(1)
    later(1)
    expect(harnessOfProgram(agent, { ...slow, timeoutMs: 100 })).toBeNull()
    expect(slow.calls).toHaveLength(2)
    expect(harnessOfProgram(agent, { ...prints(GROK_HELP), timeoutMs: 200 })).toBe('grok')
  })

  test('a name or a path that is not there is null, and nothing is run', () => {
    const { runner, calls } = prints(GROK_HELP)
    expect(harnessOfProgram('agent', { runner })).toBeNull()
    expect(harnessOfProgram(join(root, 'none'), { runner })).toBeNull()
    expect(calls).toEqual([])
  })
})

describe('harnessOfProgramAsync', () => {
  test('gives the same answers, and shares them', async () => {
    const agent = file('bin/agent')
    const { runner, calls } = prints(GROK_HELP)
    expect(await harnessOfProgramAsync(agent, { runner: asAsync(runner) })).toBe('grok')
    expect(harnessOfProgram(agent, { runner })).toBe('grok')
    expect(calls).toHaveLength(1)
    expect(await harnessOfProgramAsync('agent')).toBeNull()
  })

  test('an aborted call is null and keeps no answer', async () => {
    const agent = file('bin/agent')
    const { runner, calls } = prints(GROK_HELP)
    const opts = { runner: asAsync(runner) }
    expect(await harnessOfProgramAsync(agent, { ...opts, signal: AbortSignal.abort() })).toBeNull()
    expect(calls).toEqual([])
    const stop = new AbortController()
    const asked = harnessOfProgramAsync(agent, { ...opts, signal: stop.signal })
    stop.abort()
    expect(await asked).toBeNull()
    expect(await harnessOfProgramAsync(agent, opts)).toBe('grok')
  })

  test('a failure does not replace the answer of a call that ran at the same time', async () => {
    const agent = file('bin/agent')
    let end = (_: CommandResult): void => {}
    const hanging = { run: () => new Promise<CommandResult>((resolve) => (end = resolve)) }
    const first = harnessOfProgramAsync(agent, { runner: hanging })
    expect(harnessOfProgram(agent, prints(GROK_HELP))).toBe('grok')
    end({ exitCode: 1, stdout: '', stderr: '', neverExited: true, reason: 'timeout' })
    expect(await first).toBe('grok')
    const { runner, calls } = prints('')
    expect(harnessOfProgram(agent, { runner })).toBe('grok')
    expect(calls).toEqual([])
  })

  test('a runner that rejects is null', async () => {
    const runner = { run: () => Promise.reject(new Error('refused')) }
    expect(await harnessOfProgramAsync(file('bin/agent'), { runner })).toBeNull()
  })
})

describe.skipIf(process.platform === 'win32')('a real program', () => {
  const ask = {
    harnessOfProgram: async (path: string, timeoutMs?: number) =>
      harnessOfProgram(path, { timeoutMs }),
    harnessOfProgramAsync: (path: string, timeoutMs?: number) =>
      harnessOfProgramAsync(path, { timeoutMs }),
  }

  test.each(Object.entries(ask))('%s: its help, within its time', async (_, of) => {
    const agent = file('bin/agent', '#!/bin/sh\n[ "$1" = --help ] && echo "Grok Build TUI"\n')
    expect(await of(agent)).toBe('grok')
    const slow = file('slow/agent', '#!/bin/sh\nexec sleep 20\n')
    const began = performance.now()
    expect(await of(slow, 100)).toBeNull()
    expect(performance.now() - began).toBeLessThan(10_000)
  })

  test.each(Object.entries(ask))('%s: one that writes without end is stopped', async (_, of) => {
    const agent = file('bin/agent', '#!/bin/sh\nexec yes "Grok Build"\n')
    const began = performance.now()
    expect(await of(agent, 60_000)).toBeNull()
    expect(performance.now() - began).toBeLessThan(10_000)
  })

  test('harnessOfProgramAsync stops what the program started too', async () => {
    const pidFile = join(root, 'pid')
    const agent = file('bin/agent', `#!/bin/sh\nsleep 60 &\necho $! > '${pidFile}'\nwait\n`)
    expect(await harnessOfProgramAsync(agent, { timeoutMs: 1_000 })).toBeNull()
    const pid = Number(readFileSync(pidFile, 'utf8'))
    expect(pid).toBeGreaterThan(1)
    await vi.waitFor(() => expect(running(pid)).toBe(false), 5_000)
  })

  test('harnessOfProgramAsync: an abort stops it', async () => {
    const agent = file('bin/agent', '#!/bin/sh\nexec sleep 60\n')
    const began = performance.now()
    const signal = AbortSignal.timeout(100)
    expect(await harnessOfProgramAsync(agent, { timeoutMs: 60_000, signal })).toBeNull()
    expect(performance.now() - began).toBeLessThan(10_000)
  })
})

/** Whether a process runs. One that ended and was not collected yet does not. */
function running(pid: number): boolean {
  const { exitCode, stdout } = spawnRunner('ps').run(['-o', 'stat=', '-p', String(pid)], {
    cwd: root,
  })
  return exitCode === 0 && !stdout.trim().startsWith('Z')
}
