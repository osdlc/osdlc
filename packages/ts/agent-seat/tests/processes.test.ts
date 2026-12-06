/**
 * `listHarnessProcesses` over a fake process table: which lines are harness sessions, what is
 * read about each, and which pane of which host each one runs in.
 */
import { describe, expect, test } from 'vitest'

import type { CommandResult, CommandRunner } from '@osdlc/command-seam'

import type { Host, SessionListing } from '../src/contract.ts'
import {
  conversationIdFromArgv,
  listHarnessProcesses,
  lsofCwdArgv,
  psEnvironmentArgv,
  psProcessTableArgv,
  type ListHarnessProcessesOptions,
} from '../src/processes.ts'

const ok = (stdout = ''): CommandResult => ({ exitCode: 0, stdout, stderr: '' })
const ID = '0b9f6c1e-2a4d-4c8e-9f3a-7d5e1b2c3a4f'
const OTHER = '7d5e1b2c-3a4f-4c8e-9f3a-0b9f6c1e2a4d'

/** A macOS machine: `ps` and `lsof` answer from these tables. */
function mac(table: {
  /** `pid ppid tty command`, one process per line. */
  ps: string[]
  /** pid to working folder. */
  cwd?: Record<number, string>
  /** pid to the environment `ps -E` prints after the command line. */
  env?: Record<number, string>
  /** path to file text. */
  files?: Record<string, string>
}): ListHarnessProcessesOptions & { calls: string[][]; locales: unknown[] } {
  const calls: string[][] = []
  const locales: unknown[] = []
  const command = (pid: number): string =>
    table.ps
      .map((l) => /^\s*(\d+)\s+\d+\s+\S+\s+(.*)$/.exec(l)!)
      .find((m) => Number(m[1]) === pid)![2]!
  const ps: CommandRunner = {
    run(argv, o) {
      calls.push(['ps', ...argv])
      locales.push(o.env)
      if (argv[0] === '-A') return ok(table.ps.join('\n') + '\n')
      const pids = argv.at(-1)!.split(',').map(Number)
      return ok(
        pids
          .map((pid) => `${pid} ${command(pid)}${table.env?.[pid] ?? ' HOME=/Users/me'}`)
          .join('\n'),
      )
    },
  }
  const lsof: CommandRunner = {
    run(argv, o) {
      calls.push(['lsof', ...argv])
      locales.push(o.env)
      const pids = argv[4]!.split(',').map(Number)
      return ok(
        pids
          .filter((pid) => table.cwd?.[pid] !== undefined)
          .map((pid) => `p${pid}\nfcwd\nn${table.cwd![pid]}`)
          .join('\n'),
      )
    },
  }
  return {
    platform: 'darwin',
    ps,
    lsof,
    home: '/Users/me',
    env: {},
    readText: (path) => table.files?.[path] ?? null,
    calls,
    locales,
  }
}

describe('listHarnessProcesses', () => {
  test('lists each harness process with its folder, terminal and parent, and nothing else', () => {
    const opts = mac({
      ps: [
        '    1     0 ??       /sbin/launchd',
        '  500     1 ttys001  -zsh',
        '  501   500 ttys001  claude --model sonnet',
        '  600     1 ??       /Users/me/.local/bin/claude --output-format stream-json',
        '  700   500 ttys002  codex',
        '  701     1 ??       /Users/me/.codex/packages/app-server-daemon/bin/codex app-server --listen unix://',
        '  800   500 ttys003  /Users/me/.local/bin/agent --use-system-ca /Users/me/.local/share/cursor-agent/versions/2026.11.22/index.js',
        '  801   500 ttys004  agent --port 8080',
        '  900   500 ttys005  opencode',
        '  901   500 ttys006  pi ',
        '  950   500 ttys007  node /opt/tools/claude',
        '  951   500 ttys007  vim claude',
      ],
      cwd: { 501: '/work/a', 600: '/work/b', 700: '/work/c', 800: '/work/d', 900: '/work/e' },
    })
    const { processes, complete, hosts } = listHarnessProcesses(opts)
    expect(complete).toBe(true)
    expect(hosts).toEqual({})
    expect(processes.map((p) => [p.harness, p.pid, p.ppid, p.cwd, p.tty])).toEqual([
      ['claude', 501, 500, '/work/a', '/dev/ttys001'],
      // A headless run has no terminal.
      ['claude', 600, 1, '/work/b', null],
      ['codex', 700, 500, '/work/c', '/dev/ttys002'],
      ['cursor', 800, 500, '/work/d', '/dev/ttys003'],
      ['opencode', 900, 500, '/work/e', '/dev/ttys005'],
      // lsof gave no folder for it.
      ['pi', 901, 500, null, '/dev/ttys006'],
    ])
    for (const p of processes) {
      expect(p).toMatchObject({ conversationId: null, sessionId: null })
      expect(p.host).toBeUndefined()
    }
    // One `ps` for the table, then the environment and the folders of the six alone.
    // Each under a UTF-8 locale: in the C locale macOS writes a non-ASCII byte as `M-x`.
    expect(opts.locales).toEqual(Array(3).fill({ LC_ALL: 'en_US.UTF-8' }))
    const pids = [501, 600, 700, 800, 900, 901]
    expect(opts.calls).toEqual([
      ['ps', ...psProcessTableArgv()],
      ['lsof', ...lsofCwdArgv(pids)],
      ['ps', ...psEnvironmentArgv(pids)],
    ])
  })

  test('no harness running: complete, and only the process table is read', () => {
    const opts = mac({ ps: ['  500     1 ttys001  -zsh'] })
    expect(listHarnessProcesses(opts)).toEqual({ processes: [], complete: true, hosts: {} })
    expect(opts.calls).toHaveLength(1)
  })

  test('complete is false when the table could not be read, or on Windows', () => {
    const failing: CommandRunner = { run: () => ({ exitCode: 1, stdout: '', stderr: 'no' }) }
    expect(listHarnessProcesses({ platform: 'darwin', ps: failing })).toEqual({
      processes: [],
      complete: false,
      hosts: {},
    })
    const throwing: CommandRunner = {
      run: () => {
        throw new Error('spawn ps ENOENT')
      },
    }
    expect(listHarnessProcesses({ platform: 'linux', ps: throwing }).complete).toBe(false)
    expect(listHarnessProcesses({ platform: 'win32' })).toEqual({
      processes: [],
      complete: false,
      hosts: {},
    })
  })

  test('the conversation id: Claude Code’s own file for the process, else an id on the command line', () => {
    const record = (pid: number, sessionId: string, over: Record<string, unknown> = {}) =>
      JSON.stringify({ pid, sessionId, cwd: '/work/a', kind: 'interactive', ...over })
    const opts = mac({
      ps: [
        // The file wins: after /clear the process has another conversation than it was started with.
        `  501   500 ttys001  claude --session-id ${ID}`,
        // No file yet (the folder-trust question is still on screen): the id it was started with.
        `  502   500 ttys002  claude --resume ${ID}`,
        // No file and no id.
        '  503   500 ttys003  claude',
        // A file left by another process with this pid is not this one's.
        '  504   500 ttys004  claude',
        `  505   500 ttys005  codex resume ${ID}`,
        '  506   500 ttys006  opencode --session ses_abc',
      ],
      files: {
        '/Users/me/.claude/sessions/501.json': record(501, OTHER),
        '/Users/me/.claude/sessions/504.json': record(9999, OTHER),
      },
    })
    expect(listHarnessProcesses(opts).processes.map((p) => [p.pid, p.conversationId])).toEqual([
      [501, OTHER],
      [502, ID],
      [503, null],
      [504, null],
      [505, ID],
      [506, 'ses_abc'],
    ])
    // CLAUDE_CONFIG_DIR moves the file.
    const moved = mac({
      ps: ['  501   500 ttys001  claude'],
      files: { '/cfg/sessions/501.json': record(501, ID) },
    })
    expect(
      listHarnessProcesses({ ...moved, env: { CLAUDE_CONFIG_DIR: '/cfg' } }).processes[0]
        ?.conversationId,
    ).toBe(ID)
  })

  test('the session id a process was opened for is read from its environment', () => {
    const real = mac({
      ps: [
        '  501   500 ttys001  claude',
        '  502   500 ttys002  claude --name AGENT_SEAT_SESSION_ID=fake',
      ],
      env: {
        501: ' HOME=/Users/me AGENT_SEAT_SESSION_ID=work item/42 é TERM=xterm',
        502: ' HOME=/Users/me',
      },
    })
    expect(listHarnessProcesses(real).processes.map((p) => p.sessionId)).toEqual([
      'work item/42 é',
      null,
    ])
  })

  test('on Linux the folder and the environment come from /proc', () => {
    const table = ['  501   500 pts/3    claude', '  502     1 ?        claude -p hi']
    const ps: CommandRunner = { run: () => ok(table.join('\n')) }
    const { processes } = listHarnessProcesses({
      platform: 'linux',
      ps,
      home: '/home/me',
      env: {},
      readLink: (path) => (path === '/proc/501/cwd' ? '/work/a' : null),
      readText: (path) =>
        path === '/proc/501/environ'
          ? ['HOME=/home/me', 'AGENT_SEAT_SESSION_ID=pr 7', 'TERM=xterm', ''].join('\0')
          : null,
    })
    expect(processes).toEqual([
      {
        harness: 'claude',
        pid: 501,
        ppid: 500,
        cwd: '/work/a',
        tty: '/dev/pts/3',
        conversationId: null,
        sessionId: 'pr 7',
      },
      {
        harness: 'claude',
        pid: 502,
        ppid: 1,
        cwd: null,
        tty: null,
        conversationId: null,
        sessionId: null,
      },
    ])
  })
})

describe('which pane a process runs in', () => {
  const session = (handle: string, over: Record<string, unknown> = {}) => ({
    cwd: '/work/a',
    harness: null,
    alive: true,
    lastOutputAt: null,
    handle,
    ...over,
  })
  const listing = (...sessions: ReturnType<typeof session>[]): SessionListing => ({
    sessions,
    complete: true,
  })

  test('by the pane’s terminal, by its process, and by Orca’s mark in the environment', () => {
    const opts = mac({
      ps: [
        '  400     1 ??       tmux',
        '  500   400 ttys001  -zsh',
        // Two harnesses in one tmux pane: one a person started, and one that it runs.
        '  501   500 ttys001  claude',
        '  502   501 ttys001  codex exec hi',
        // In a herdr-app terminal, which reports the foreground process itself.
        '  600     1 ttys002  claude',
        // In an Orca terminal.
        '  700     1 ttys003  claude',
        // In a plain terminal window: no host shows it.
        '  800     1 ttys004  pi',
        // In a tmux pane the listing does not show; the server was started from an Orca terminal.
        '  900   400 ttys005  claude',
      ],
      env: {
        700: ' ORCA_TERMINAL_HANDLE=term_7 HOME=/Users/me',
        900: ' ORCA_TERMINAL_HANDLE=term_7 TMUX=/tmp/tmux-502/default,400,0 HOME=/Users/me',
      },
    })
    const listings = {
      tmux: listing(
        session('sd-a', { pid: 500, tty: '/dev/ttys001' }),
        session('sd-idle', { pid: 510, tty: '/dev/ttys009' }),
      ),
      'herdr-app': listing(session('t7', { pid: 600 })),
      orca: listing(session('term_7'), session('term_8')),
      // cmux reports neither a process nor a terminal for a workspace.
      cmux: listing(session('workspace:1')),
    }
    // Orca marks its panes: every process started in one has the handle in its environment.
    const orca: Host = {
      name: 'orca',
      platforms: 'all',
      available: () => true,
      paneEnv: 'ORCA_TERMINAL_HANDLE',
    }
    const { processes, hosts } = listHarnessProcesses({ ...opts, hosts: [orca], listings })
    expect(processes.map((p) => [p.pid, p.host, p.handle])).toEqual([
      [501, 'tmux', 'sd-a'],
      [502, 'tmux', 'sd-a'],
      [600, 'herdr-app', 't7'],
      [700, 'orca', 'term_7'],
      [800, undefined, undefined],
      [900, undefined, undefined],
    ])
    const inPane = (host: string) =>
      hosts[host]!.sessions.map((s) => [s.handle, s.processes?.map((p) => `${p.harness}:${p.pid}`)])
    expect(inPane('tmux')).toEqual([
      ['sd-a', ['claude:501', 'codex:502']],
      // A pane that can be matched and holds no harness: an empty list.
      ['sd-idle', []],
    ])
    expect(inPane('herdr-app')).toEqual([['t7', ['claude:600']]])
    expect(inPane('orca')).toEqual([
      ['term_7', ['claude:700']],
      ['term_8', []],
    ])
    // A host that names no process or terminal for its panes: `processes` is left off.
    expect(inPane('cmux')).toEqual([['workspace:1', undefined]])
  })

  test('a mark is used only for a pane its host lists, and only when the host was given', () => {
    const table = {
      ps: ['  700     1 ttys003  claude', '  701     1 ttys004  claude'],
      env: {
        700: ' ORCA_TERMINAL_HANDLE=term_7 HOME=/Users/me',
        // Started from a terminal Orca has since closed.
        701: ' ORCA_TERMINAL_HANDLE=term_gone HOME=/Users/me',
      },
    }
    const orca: Host = {
      name: 'orca',
      platforms: 'all',
      available: () => true,
      paneEnv: 'ORCA_TERMINAL_HANDLE',
      list: () => listing(session('term_7')),
    }
    expect(
      listHarnessProcesses({ ...mac(table), hosts: [orca] }).processes.map((p) => p.handle),
    ).toEqual(['term_7', undefined])
    // The listing alone does not say how the host marks its panes.
    const alone = listHarnessProcesses({ ...mac(table), listings: { orca: orca.list!() } })
    expect(alone.processes.map((p) => p.host)).toEqual([undefined, undefined])
    expect(alone.hosts['orca']?.sessions[0]?.processes).toBeUndefined()
  })

  test('each host that is available and has list is asked once; a listing given is not asked again', () => {
    const asked: string[] = []
    const host = (name: Host['name'], available: boolean, list?: () => SessionListing): Host => ({
      name,
      platforms: 'all',
      available: () => available,
      ...(list === undefined ? {} : { list: () => (asked.push(name), list()) }),
    })
    const opts = mac({ ps: ['  500     1 ttys001  -zsh', '  501   500 ttys001  claude'] })
    const { processes, hosts } = listHarnessProcesses({
      ...opts,
      hosts: [
        host('tmux', true, () => listing(session('sd-a', { tty: '/dev/ttys001' }))),
        host('wezterm', false, () => listing()),
        host('terminal', true),
        host('orca', true, () => listing()),
        host('herdr', true, () => {
          throw new Error('list never throws, but a host of your own might')
        }),
      ],
      listings: { orca: listing(session('term_1')) },
    })
    expect(asked).toEqual(['tmux', 'herdr'])
    expect(Object.keys(hosts).sort()).toEqual(['herdr', 'orca', 'tmux'])
    expect(hosts['herdr']).toEqual({ sessions: [], complete: false })
    expect(processes[0]).toMatchObject({ host: 'tmux', handle: 'sd-a' })
  })
})

describe('conversationIdFromArgv', () => {
  test('the value of an id flag, per harness', () => {
    expect(conversationIdFromArgv('claude', ['claude', '--session-id', ID])).toBe(ID)
    expect(conversationIdFromArgv('claude', ['claude', '--model', 'x', '-r', ID, 'go on'])).toBe(ID)
    expect(conversationIdFromArgv('claude', ['claude', `--resume=${ID}`])).toBe(ID)
    expect(conversationIdFromArgv('codex', ['codex', 'resume', ID])).toBe(ID)
    expect(conversationIdFromArgv('cursor', ['agent', '--resume', 'chat_1'])).toBe('chat_1')
    expect(conversationIdFromArgv('opencode', ['opencode', '-s', 'ses_1'])).toBe('ses_1')
    expect(conversationIdFromArgv('pi', ['pi', '--session-id', 'work-1'])).toBe('work-1')
  })

  test('null when there is none, or when what follows the flag is not an id', () => {
    expect(conversationIdFromArgv('claude', ['claude'])).toBeNull()
    // --resume with no id opens a picker; the next word is then a prompt or another flag.
    expect(conversationIdFromArgv('claude', ['claude', '--resume', '--model', 'x'])).toBeNull()
    expect(conversationIdFromArgv('claude', ['claude', '--resume', 'fix-the-build'])).toBeNull()
    expect(conversationIdFromArgv('codex', ['codex', 'resume', '--last'])).toBeNull()
    expect(conversationIdFromArgv('codex', ['codex', 'exec', ID])).toBeNull()
    // A fork starts a new conversation from the one named.
    expect(
      conversationIdFromArgv('claude', ['claude', '--resume', ID, '--fork-session']),
    ).toBeNull()
    expect(conversationIdFromArgv('antigravity', ['agy', '--resume', ID])).toBeNull()
  })
})
