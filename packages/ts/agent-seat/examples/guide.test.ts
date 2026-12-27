/**
 * The examples in docs/guide/, run through the package name. A recording command runner stands
 * in for tmux, so no app is needed.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { asAsync, type CommandResult, type CommandRunner } from '@osdlc/command-seam'
import { describe, expect, test } from 'vitest'

import {
  HOST_NAMES,
  HostPartMissing,
  WAIT_TIMEOUT_EXIT,
  checkFocus,
  hostCanWait,
  hostRegistry,
  listHarnessProcesses,
  makeCmuxHost,
  listHarnessProcessesAsync,
  makeTmuxHost,
  requirePart,
  supportsPlatform,
  tryFocus,
  type HarnessProcess,
  type HarnessProcessListing,
  type Host,
  type HostRegistry,
  type ListHarnessProcessesOptions,
  type SessionProgress,
} from '@osdlc/agent-seat'

const runtimeDir = () => mkdtempSync(join(tmpdir(), 'agent-seat-guide-'))
const ok = (stdout = ''): CommandResult => ({ exitCode: 0, stdout, stderr: '' })

/** A tmux stand-in: records each call and knows which sessions exist. */
function fakeTmux(live: string[] = []) {
  const sessions = new Set(live)
  const calls: string[][] = []
  const runner: CommandRunner = {
    run: (argv) => {
      calls.push(argv)
      const target = argv[argv.indexOf('-t') + 1]?.replace(/^=/, '').replace(/:$/, '')
      if (argv[0] === 'new-session') sessions.add(argv[argv.indexOf('-s') + 1]!)
      if (argv[0] === 'has-session') return sessions.has(target!) ? ok() : { ...ok(), exitCode: 1 }
      if (argv[0] === 'kill-session') sessions.delete(target!)
      if (argv[0] === 'capture-pane') return ok(`screen of ${target}`)
      // The pane's process, its terminal and the window's name.
      if (argv.includes('display-message')) return ok('4242\t/dev/ttys004\tclaude\n')
      return ok()
    },
  }
  return { runner, calls, sessions }
}

describe('getting started', () => {
  test('a missing part is a named error', () => {
    const hosts = hostRegistry({ runtimeDir: runtimeDir() })
    try {
      requirePart(hosts.vscode, 'capture')
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(HostPartMissing)
      const missing = e as HostPartMissing
      expect(missing.message).toBe("host 'vscode' cannot read the recent screen text of a session")
      expect([missing.host, missing.part]).toEqual(['vscode', 'capture'])
    }
  })

  test('open a claude session in tmux, bound to an id', () => {
    const { runner, calls } = fakeTmux()
    const tmux = makeTmuxHost({ runner, available: () => true })
    expect(tmux.available()).toBe(true)
    const { exitCode, conversationId } = requirePart(
      tmux,
      'session',
    )({
      cwd: '/work/my-repo',
      harness: 'claude',
      binary: 'claude',
      prompt: 'Read TODO.md and fix the first item.',
      title: 'todo 1',
      sessionId: 'todo-1',
    })
    expect(exitCode).toBe(0)
    expect(conversationId).toBeNull()
    // Before this call it asks tmux whether the id is open already.
    expect(calls[1]).toEqual([
      'new-session',
      '-d',
      '-s',
      'sd-todo-1-d7071d09',
      '-c',
      '/work/my-repo',
      '--',
      // The session finds its id in AGENT_SEAT_SESSION_ID (POSIX).
      ...(process.platform === 'win32' ? [] : ['env', 'AGENT_SEAT_SESSION_ID=todo-1']),
      'claude',
      '--',
      'Read TODO.md and fix the first item.',
      // tmux keeps the id on the session (base64url), so `list` can report it.
      ';',
      'set-option',
      '-t',
      'sd-todo-1-d7071d09',
      '@agent-seat-session',
      'dG9kby0x',
    ])
  })

  test('every built-in host is in the registry, and supportsPlatform reads its platforms', () => {
    const hosts = hostRegistry({ runtimeDir: runtimeDir() })
    expect(HOST_NAMES.every((name) => hosts[name].name === name)).toBe(true)
    expect(supportsPlatform(hosts.terminal)).toBe(true)
    expect(supportsPlatform(hosts.cmux, 'linux')).toBe(false)
    expect(hosts.tmux.platformHint?.win32).toBe('run inside WSL')
  })
})

describe('working with open sessions', () => {
  const query = { cwd: '/work/my-repo', sessionId: 'todo-1' }

  test('send types into the bound session; tmux cannot confirm, so ack is false', () => {
    const { runner, calls } = fakeTmux(['sd-todo-1-d7071d09'])
    const tmux = makeTmuxHost({ runner })
    const receipt = requirePart(
      tmux,
      'send',
    )({
      ...query,
      text: 'The tests in auth.test.ts fail; please fix them.',
    })
    expect(receipt).toEqual({ accepted: true, ack: false })
    expect(tmux.acksSend).toBeFalsy()
    expect(calls.map((c) => c[0])).toEqual([
      'has-session',
      'load-buffer',
      'paste-buffer',
      'send-keys',
    ])
  })

  test('send to no session is not accepted, and never throws', () => {
    const tmux = makeTmuxHost({ runner: fakeTmux().runner })
    expect(requirePart(tmux, 'send')({ ...query, text: 'hi' })).toEqual({
      accepted: false,
      ack: false,
    })
  })

  test('find, capture, interrupt and close', () => {
    const { runner, sessions } = fakeTmux(['sd-todo-1-d7071d09'])
    const tmux = makeTmuxHost({ runner, inside: () => false })
    expect(requirePart(tmux, 'find')(query)).toEqual([
      {
        cwd: '/work/my-repo',
        harness: null,
        alive: true,
        lastOutputAt: null,
        handle: 'sd-todo-1-d7071d09',
        sessionId: 'todo-1',
        // What the host shows for the session now: on tmux, the window's name.
        title: 'claude',
        // The process tmux started in the pane, and the pane's terminal.
        pid: 4242,
        tty: '/dev/ttys004',
      },
    ])
    expect(requirePart(tmux, 'capture')(query)).toBe('screen of sd-todo-1-d7071d09')
    // focus switches the current tmux client, so outside tmux there is nothing to switch.
    expect(requirePart(tmux, 'focus')(query)).toBe(false)
    // tryFocus says why, and checkFocus asks without moving anything.
    const why = {
      ok: false,
      error: {
        kind: 'unsupported',
        message: 'Only a program inside tmux can switch to a session.',
      },
    }
    expect(tryFocus(tmux, query)).toEqual(why)
    expect(checkFocus(tmux, query)).toEqual(why)
    // interrupt presses Escape in the pane: the agent stops its turn and the session stays open.
    expect(requirePart(tmux, 'interrupt')(query)).toBe(true)
    expect(sessions.has('sd-todo-1-d7071d09')).toBe(true)
    expect(requirePart(tmux, 'close')(query)).toBe(true)
    expect(sessions.has('sd-todo-1-d7071d09')).toBe(false)
    expect(requirePart(tmux, 'close')(query)).toBe(false)
  })

  test('a name for the person, and a title that follows the work', () => {
    const { runner, sessions, calls } = fakeTmux()
    const tmux = makeTmuxHost({ runner, inside: () => false })
    requirePart(
      tmux,
      'session',
    )({
      cwd: '/work/my-repo',
      harness: 'claude',
      binary: 'claude',
      prompt: 'Fix the login redirect.',
      title: 'fix login',
      name: 'PR-1234-fix-login',
    })
    expect(sessions.has('PR-1234-fix-login')).toBe(true)

    requirePart(tmux, 'terminal')({ ...query, argv: ['claude'], title: 'todo' })
    expect(requirePart(tmux, 'retitle')(query, 'step 2 of 3: tests')).toBe(true)
    expect(calls.at(-1)?.slice(-2)).toEqual(['--', 'step 2 of 3: tests'])
    expect(requirePart(tmux, 'retitle')(query, '')).toBe(false)
  })

  test('progress on the row of a cmux workspace', () => {
    const calls: string[][] = []
    const row = { agent: 'claude', cwd: '/work/my-repo', workspace_id: 'ws1' }
    const runner: CommandRunner = {
      run(argv) {
        calls.push([...argv])
        return ok(argv[0] === 'sessions' ? JSON.stringify({ sessions: [row] }) : '')
      },
    }
    const cmux = makeCmuxHost({ runner, binary: 'cmux' })
    const step: SessionProgress = { fraction: 0.4, label: 'running tests' }
    expect(cmux.progress?.({ cwd: '/work/my-repo' }, step)).toBe(true)
    expect(calls.at(-1)?.slice(0, 4)).toEqual(['set-progress', '0.4', '--label', 'running tests'])
  })

  test('a waited launch is named after the run', () => {
    expect(hostCanWait('tmux')).toBe(true)
    expect(hostCanWait('wezterm')).toBe(false)
    expect(WAIT_TIMEOUT_EXIT).toBe(124)
    const { runner, calls } = fakeTmux()
    // The pane reports itself dead with status 0 on the first poll.
    const waiting: CommandRunner = {
      run: (argv, o) => (argv[0] === 'display-message' ? ok('1 0\n') : runner.run(argv, o)),
    }
    const tmux = makeTmuxHost({ runner: waiting, sleep: () => {} })
    const { exitCode } = requirePart(
      tmux,
      'session',
    )({
      cwd: '/work/my-repo',
      harness: 'codex',
      binary: 'codex',
      prompt: 'Run the nightly dependency check.',
      title: 'nightly',
      wait: { runId: 'nightly-2026-11-07', timeoutMs: 30 * 60_000 },
    })
    expect(exitCode).toBe(0)
    expect(calls[0]?.slice(0, 4)).toEqual(['new-session', '-d', '-s', 'sd-nightly-2026-11-07'])
  })
})

describe('testing', () => {
  test('a fake host carries only the parts a test needs', () => {
    const sent: string[] = []
    const fake: Host = {
      name: 'tmux',
      platforms: 'all',
      available: () => true,
      send: (req) => {
        sent.push(req.text)
        return { accepted: true, ack: false }
      },
    }
    const hosts: HostRegistry = { ...hostRegistry({ runtimeDir: runtimeDir() }), tmux: fake }
    expect(requirePart(hosts.tmux, 'send')({ cwd: '/w', text: 'go' })).toEqual({
      accepted: true,
      ack: false,
    })
    expect(sent).toEqual(['go'])
    expect(() => requirePart(hosts.tmux, 'capture')).toThrow(HostPartMissing)
  })
})

describe('harness processes', () => {
  // A macOS machine with one claude, in a tmux session this package opened for `todo-1`.
  // `ps` answers twice: the whole table, then the terminal, start time and environment of
  // the harness processes.
  const machine = {
    platform: 'darwin',
    ps: {
      run: (argv: string[]) =>
        ok(
          argv[0] === '-A'
            ? '  500     1 -zsh\n  501   500 claude\n'
            : '501 ttys004  Sun Dec  6 07:05:09 2026     claude AGENT_SEAT_SESSION_ID=todo-1 HOME=/h\n',
        ),
    },
    lsof: { run: () => ok('p501\nfcwd\nn/work/my-repo\n') },
    readText: () => null,
  } satisfies ListHarnessProcessesOptions

  test('list them', () => {
    const { processes, complete }: HarnessProcessListing = listHarnessProcesses(machine)
    expect(complete).toBe(true)
    const expected: HarnessProcess[] = [
      {
        harness: 'claude',
        pid: 501,
        ppid: 500,
        cwd: '/work/my-repo',
        tty: '/dev/ttys004',
        conversationId: null,
        sessionId: 'todo-1',
      },
    ]
    expect(processes).toEqual(expected)
  })

  test('without blocking', async () => {
    const stop = new AbortController()
    const { ps, lsof, ...rest } = machine
    const { processes, complete } = await listHarnessProcessesAsync({
      ...rest,
      ps: asAsync(ps),
      lsof: asAsync(lsof),
      signal: stop.signal,
    })
    expect(complete).toBe(true)
    expect(processes).toEqual(listHarnessProcesses(machine).processes)
  })

  test('a program called agent', () => {
    // The process is claude, so there is no program to ask, and none is run.
    const { processes } = listHarnessProcesses({ ...machine, allowExec: true })
    expect(processes.map((p) => p.harness)).toEqual(['claude'])
  })

  test('your own variables', () => {
    const tagged: ListHarnessProcessesOptions = {
      ...machine,
      ps: {
        run: (argv) =>
          ok(
            argv[0] === '-A'
              ? '  501   500 claude\n'
              : '501 ttys004  Sun Dec  6 07:05:09 2026     claude TOOL_WORK_ID=item-42 TOOL_ROLE=reviewer HOME=/h\n',
          ),
      },
    }
    const { processes } = listHarnessProcesses({
      ...tagged,
      envKeys: ['TOOL_WORK_ID', 'TOOL_ROLE'],
    })
    const mine = processes.filter((p) => p.env?.['TOOL_WORK_ID'] === 'item-42')
    expect(mine[0]?.env).toEqual({ TOOL_WORK_ID: 'item-42', TOOL_ROLE: 'reviewer' })
  })

  test('which pane each one is in', () => {
    const listed = `sd-todo-1-d7071d09\t0\t${Buffer.from('todo-1').toString('base64url')}\t500\t/dev/ttys004\tclaude\t/work/my-repo\n`
    const tmux = makeTmuxHost({ runner: { run: () => ok(listed) }, available: () => true })
    const { processes, hosts: byHost } = listHarnessProcesses({ ...machine, hosts: [tmux] })
    // A process in a pane a host lists names the host and the pane's handle.
    expect(processes[0]).toMatchObject({ host: 'tmux', handle: 'sd-todo-1-d7071d09' })
    // Each listed session has the harness processes in its pane.
    for (const s of byHost['tmux']?.sessions ?? []) expect(s.processes).toHaveLength(1)
    // A process with no host is one no host shows.
    expect(processes.filter((p) => p.host === undefined)).toEqual([])
  })
})
