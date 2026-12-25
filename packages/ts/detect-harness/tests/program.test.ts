/** `harnessOfProgram`: a program's install folder, else its own help, to the harness it is. */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { asAsync, type CommandRunner } from '@osdlc/command-seam'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { harnessOfProgram, harnessOfProgramAsync } from '../src/index.ts'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'program-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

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

  test('a program that failed is null, and is asked again', () => {
    const agent = file('bin/agent')
    expect(harnessOfProgram(agent, prints(GROK_HELP, 1))).toBeNull()
    const throwing: CommandRunner = {
      run: () => {
        throw new Error('spawn EACCES')
      },
    }
    expect(harnessOfProgram(agent, { runner: throwing })).toBeNull()
    expect(harnessOfProgram(agent, prints(GROK_HELP))).toBe('grok')
  })

  test('a name or a path that is not there is null, and nothing is run', () => {
    const { runner, calls } = prints(GROK_HELP)
    expect(harnessOfProgram('agent', { runner })).toBeNull()
    expect(harnessOfProgram(join(root, 'none'), { runner })).toBeNull()
    expect(calls).toEqual([])
  })

  test.skipIf(process.platform === 'win32')('runs a real program, within its time', () => {
    const agent = file('bin/agent', '#!/bin/sh\n[ "$1" = --help ] && echo "Grok Build TUI"\n')
    expect(harnessOfProgram(agent)).toBe('grok')
    const slow = file('slow/agent', '#!/bin/sh\nexec sleep 20\n')
    const began = performance.now()
    expect(harnessOfProgram(slow, { timeoutMs: 100 })).toBeNull()
    expect(performance.now() - began).toBeLessThan(10_000)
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
})
