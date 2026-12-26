import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'

import { spawnRunner, type CommandResult, type CommandRunner } from '@osdlc/command-seam'

import { HOST_NAMES, WAIT_TIMEOUT_EXIT, hostCanWait, requirePart } from '../src/contract.ts'
import {
  makeTerminalAppOpener,
  makeWindowHost,
  TERMINAL_APP_PATH,
  terminalAppArgv,
  windowShellCommand,
  type WindowOpener,
} from '../src/hosts/window.ts'
import type { WaitRequest } from '../src/contract.ts'
import { pidAlive, sleepSync } from '../src/util.ts'

import { sleep } from './fixtures/child.ts'

const ok: CommandResult = { exitCode: 0, stdout: '', stderr: '' }

function scripted(res: CommandResult = ok): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = []
  return {
    calls,
    runner: {
      run(argv) {
        calls.push([...argv])
        return res
      },
    },
  }
}

describe('window argv builders', () => {
  test('shell command: cd, then the quoted argv', () => {
    expect(windowShellCommand({ cwd: '/my dir', argv: ['claude', 'hi there'], title: 't' })).toBe(
      "cd '/my dir' && claude 'hi there'",
    )
  })

  test('shell command: a relative cwd becomes absolute', () => {
    expect(windowShellCommand({ cwd: 'rel', argv: ['ls'], title: 't' })).toBe(
      `cd ${process.cwd()}/rel && ls`,
    )
  })

  test('Terminal.app: activate then do script, one -e per line', () => {
    expect(terminalAppArgv('cd /w && claude')).toEqual([
      'osascript',
      '-e',
      'tell application "Terminal"',
      '-e',
      'activate',
      '-e',
      'do script "cd /w && claude"',
      '-e',
      'end tell',
    ])
  })

  test('Terminal.app: newlines are escaped in the script literal', () => {
    expect(terminalAppArgv("echo 'a\nb'")).toContain('do script "echo \'a\\nb\'"')
  })

  test('Terminal.app: focus false drops activate; quotes and backslashes are escaped', () => {
    const argv = terminalAppArgv('echo "a\\b"', { focus: false })
    expect(argv).not.toContain('activate')
    expect(argv).toContain('do script "echo \\"a\\\\b\\""')
  })
})

describe('window host', () => {
  test('terminal opens one window through the runner and returns 0', () => {
    const { runner, calls } = scripted()
    const host = makeWindowHost({ runner })
    expect(host.terminal?.({ cwd: '/w', argv: ['claude'], title: 't' })).toBe(0)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain('do script "cd /w && claude"')
  })

  test('session carries env into the window command', () => {
    const { runner, calls } = scripted()
    const host = makeWindowHost({ runner })
    const res = requirePart(
      host,
      'session',
    )({
      cwd: '/w',
      harness: 'claude',
      binary: 'claude',
      prompt: 'hi',
      title: 't',
      env: { FOO: 'bar' },
    })
    expect(res.exitCode).toBe(0)
    expect(calls[0]?.join(' ')).toContain('env FOO=bar claude')
  })

  test('a failed open throws with the opener stderr', () => {
    const { runner } = scripted({ exitCode: 1, stdout: '', stderr: 'not authorized' })
    const host = makeWindowHost({ runner })
    expect(() => host.terminal?.({ cwd: '/w', argv: ['x'], title: 't' })).toThrow(/not authorized/)
  })

  test('a caller-supplied opener builds the argv', () => {
    const { runner, calls } = scripted()
    const host = makeWindowHost({
      runner,
      opener: { available: () => true, argv: (cmd) => ['open-it', '--run', cmd] },
    })
    host.terminal?.({ cwd: '/w', argv: ['claude'], title: 't' })
    expect(calls[0]).toEqual(['--run', 'cd /w && claude'])
  })

  test('available needs the platform and the opener', () => {
    const present = makeTerminalAppOpener({ exists: (p) => p === TERMINAL_APP_PATH })
    const absent = makeTerminalAppOpener({ exists: () => false })
    expect(makeWindowHost({ opener: present, platforms: [process.platform] }).available()).toBe(
      true,
    )
    expect(makeWindowHost({ opener: absent, platforms: [process.platform] }).available()).toBe(
      false,
    )
    expect(makeWindowHost({ opener: present, platforms: [] }).available()).toBe(false)
  })

  test('platforms default to macOS for the built-in opener and all for a supplied one', () => {
    expect(makeWindowHost().platforms).toEqual(['darwin'])
    const opener = { available: () => true, argv: (c: string) => ['x', c] }
    expect(makeWindowHost({ opener }).platforms).toBe('all')
  })

  test('an opener returning an empty argv throws and runs nothing', () => {
    const { runner, calls } = scripted()
    const host = makeWindowHost({ runner, opener: { available: () => true, argv: () => [] } })
    expect(() => host.terminal?.({ cwd: '/w', argv: ['claude'], title: 't' })).toThrow(/empty argv/)
    expect(calls).toHaveLength(0)
  })

  test('is a registered host name and can wait', () => {
    expect(HOST_NAMES).toContain('window')
    expect(hostCanWait('window')).toBe(true)
  })
})

/** A window stand-in: a shell in the background, with no terminal and no tie to this process. */
const background: WindowOpener = {
  available: () => true,
  argv: (line) => ['sh', '-c', '(sh -c "$1" &) </dev/null >/dev/null 2>&1', 'open', line],
}

describe.skipIf(process.platform === 'win32')('window host, waiting on a real shell', () => {
  let root = ''
  const saved = process.env['TMPDIR']
  beforeAll(() => {
    // The wait makes its folder under the temp folder, so a leftover would show here.
    root = realpathSync(mkdtempSync(join(tmpdir(), 'window-wait ')))
    process.env['TMPDIR'] = root
  })
  afterAll(() => {
    if (saved === undefined) delete process.env['TMPDIR']
    else process.env['TMPDIR'] = saved
    rmSync(root, { recursive: true, force: true })
  })
  const waitDirs = () => readdirSync(root).filter((n) => n.startsWith('agent-seat-window-'))
  const launch = (script: string, wait: WaitRequest, opener = background): number =>
    makeWindowHost({ opener }).terminal!({
      cwd: root,
      argv: ['sh', '-c', script],
      title: 't',
      sessionId: 'pr 7',
      wait,
    })

  /** Whether no process has such a command line any more: a kill takes a moment to show. */
  const gone = async (matches: (line: string) => boolean): Promise<boolean> => {
    for (const until = Date.now() + 5_000; ; await sleep(50)) {
      const ps = spawnRunner('ps').run(['-A', '-o', 'args='], { cwd: root, timeoutMs: 10_000 })
      if (ps.exitCode === 0 && !ps.stdout.split('\n').some(matches)) return true
      if (Date.now() > until) return false
    }
  }

  test("returns the command's own exit code, after it has ended", () => {
    const file = join(root, 'ran.txt')
    const script = `sleep 0.7; printf %s "$AGENT_SEAT_SESSION_ID" > '${file}'; exit 7`
    expect(launch(script, { timeoutMs: 20_000 })).toBe(7)
    expect(readFileSync(file, 'utf8')).toBe('pr 7')
    expect(waitDirs()).toEqual([])
  })

  test('a folder that is not there ends the wait', () => {
    const host = makeWindowHost({ opener: background })
    const req = { cwd: join(root, 'gone'), argv: ['true'], title: 't', wait: { timeoutMs: 20_000 } }
    const code = host.terminal!(req)
    expect([0, WAIT_TIMEOUT_EXIT]).not.toContain(code)
  })

  test('a command ended by a signal, and a window killed outright, end the wait', () => {
    expect(launch('kill -HUP $$', { timeoutMs: 20_000 })).toBe(129)
    // The window's shell is the parent of the command.
    expect(launch('kill -KILL $PPID; sleep 0.2', { timeoutMs: 20_000 })).toBe(1)
    expect(waitDirs()).toEqual([])
  })

  test('at the deadline the command and its children are stopped, also one that ignores a hangup', async () => {
    const file = join(root, 'late.txt')
    let deadlines = 0
    const script = `trap '' HUP; (sleep 60; echo late > '${file}') & sleep 60; echo late > '${file}'`
    const wait = { timeoutMs: 800, onDeadline: () => void deadlines++ }
    const from = Date.now()
    expect(launch(script, wait)).toBe(WAIT_TIMEOUT_EXIT)
    expect(Date.now() - from).toBeLessThan(15_000)
    expect(deadlines).toBe(1)
    expect(await gone((line) => line.includes(file))).toBe(true)
    expect(waitDirs()).toEqual([])
  }, 20_000)

  test('a window that starts after the deadline does not run the command', async () => {
    const file = join(root, 'never.txt')
    const slow: WindowOpener = {
      available: () => true,
      argv: (line) => background.argv(`sleep 1; ${line}`, { cwd: root, argv: [], title: '' }),
    }
    expect(launch(`echo ran > '${file}'`, { timeoutMs: 100 }, slow)).toBe(WAIT_TIMEOUT_EXIT)
    await sleep(1_500)
    expect(existsSync(file)).toBe(false)
  }, 20_000)

  test('a command that cannot be found at the deadline is an error, not a stop', () => {
    const path = process.env['PATH']
    // No `ps` from the first pause on, so the process table cannot be read.
    const pause = (ms: number): void => {
      process.env['PATH'] = root
      sleepSync(ms)
    }
    const host = makeWindowHost({ opener: background, sleep: pause })
    let message = ''
    try {
      host.terminal!({ cwd: root, argv: ['sleep', '5'], title: 't', wait: { timeoutMs: 600 } })
    } catch (error) {
      message = String(error)
    } finally {
      process.env['PATH'] = path
    }
    const shell = Number(/\(pid (\d+)\) was not stopped/.exec(message)?.[1])
    expect(pidAlive(shell)).toBe(true)
    process.kill(shell, 'SIGKILL')
    expect(waitDirs()).toEqual([])
  }, 20_000)

  test('a command that may not be killed is an error that names it', () => {
    const kill = process.kill.bind(process)
    const refused: number[] = []
    const spy = vi.spyOn(process, 'kill').mockImplementation((pid, name) => {
      if (name !== 'SIGKILL') return kill(pid, name)
      const { stdout } = spawnRunner('ps').run(['-o', 'args=', '-p', String(pid)], {
        cwd: root,
        timeoutMs: 10_000,
      })
      if (!stdout.startsWith('sleep 45.3')) return kill(pid, name)
      refused.push(pid)
      throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
    })
    let deadlines = 0
    const wait = { timeoutMs: 500, onDeadline: () => void deadlines++ }
    try {
      expect(() => launch("trap '' HUP; sleep 45.3; :", wait)).toThrow(
        /this user may not stop .*\(pid \d+\)$/,
      )
    } finally {
      spy.mockRestore()
    }
    expect(deadlines).toBe(0)
    expect(refused).toHaveLength(1)
    expect(pidAlive(refused[0]!)).toBe(true)
    process.kill(refused[0]!, 'SIGKILL')
    expect(waitDirs()).toEqual([])
  }, 20_000)

  test('a process table that can be read again in time is no error', async () => {
    const path = process.env['PATH']
    let failing = 0
    const pause = (ms: number): void => {
      // The short pauses come once the deadline has passed.
      process.env['PATH'] = ms === 100 && ++failing >= 3 ? path : root
      sleepSync(ms)
    }
    const host = makeWindowHost({ opener: background, sleep: pause })
    const req = { cwd: root, argv: ['sleep', '44.7'], title: 't', wait: { timeoutMs: 600 } }
    try {
      expect(host.terminal!(req)).toBe(WAIT_TIMEOUT_EXIT)
    } finally {
      process.env['PATH'] = path
    }
    expect(failing).toBeGreaterThanOrEqual(3)
    expect(await gone((line) => line === 'sleep 44.7')).toBe(true)
  }, 20_000)

  test('a command is stopped after something has cleared its folder', async () => {
    const file = join(root, 'cleared.txt')
    let pauses = 0
    const pause = (ms: number): void => {
      sleepSync(ms)
      if (++pauses === 2) for (const dir of waitDirs()) rmSync(join(root, dir), { recursive: true })
    }
    const argv = ['sh', '-c', `sleep 3; echo late > '${file}'`]
    const host = makeWindowHost({ opener: background, sleep: pause })
    const req = { cwd: root, argv, title: 't', wait: { timeoutMs: 1_500 } }
    expect(host.terminal!(req)).toBe(WAIT_TIMEOUT_EXIT)
    await sleep(2_000)
    expect(existsSync(file)).toBe(false)
  }, 20_000)

  test('a window that does not open leaves nothing behind', () => {
    const broken: WindowOpener = { available: () => true, argv: () => ['sh', '-c', 'exit 3'] }
    expect(() => launch('true', {}, broken)).toThrow(/opening a window failed/)
    expect(waitDirs()).toEqual([])
  })
})
