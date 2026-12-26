/**
 * `listHarnessProcesses` over a fake process table: which lines are harness sessions, what is
 * read about each, and which pane of which host each one runs in.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { asAsync, type CommandResult, type CommandRunner } from '@osdlc/command-seam'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import {
  lsofCwdArgv,
  psDetailsArgv,
  psFirstArgArgv,
  psProcessTableArgv,
} from '@osdlc/process-table'

import type { Host, SessionListing } from '../src/contract.ts'
import {
  listHarnessProcesses,
  listHarnessProcessesAsync,
  type ListHarnessProcessesOptions,
} from '../src/processes.ts'

const ok = (stdout = ''): CommandResult => ({ exitCode: 0, stdout, stderr: '' })
const ID = '0b9f6c1e-2a4d-4c8e-9f3a-7d5e1b2c3a4f'
const OTHER = '7d5e1b2c-3a4f-4c8e-9f3a-0b9f6c1e2a4d'
/** When every fake process started, as `ps` prints it under `TZ=UTC`, and in milliseconds. */
const LSTART = 'Sun Dec  6 07:05:09 2026'
const STARTED = Date.parse(`${LSTART} UTC`)

/** One process of the fake machine. */
interface Proc {
  pid: number
  ppid: number
  /** `ttys001`, or absent for a process with no terminal. */
  tty?: string
  command: string
  /** What `ps -E` prints after the command line. Absent: another user's process, no environment shown. */
  env?: string
  cwd?: string
  /** Its exact first argument, when that holds a space. */
  first?: string
}

/** A macOS machine: `ps` and `lsof` answer from `procs`, files from `files`. */
function mac(
  procs: Proc[],
  files: Record<string, string> = {},
): ListHarnessProcessesOptions & { calls: string[][]; envs: unknown[] } {
  const calls: string[][] = []
  const envs: unknown[] = []
  const of = (argv: string[]): Proc[] => {
    const pids = argv.at(-1)!.split(',').map(Number)
    return procs.filter((p) => pids.includes(p.pid))
  }
  const ps: CommandRunner = {
    run(argv, o) {
      calls.push(['ps', ...argv])
      envs.push(o.env)
      if (argv[0] === '-A') {
        return ok(
          procs.map((p) => `${String(p.pid).padStart(5)} ${p.ppid} ${p.command}`).join('\n'),
        )
      }
      if (argv.includes('pid=,tty=,comm=')) {
        return ok(
          of(argv)
            .map(
              (p) => `${p.pid} ${(p.tty ?? '??').padEnd(8)} ${p.first ?? p.command.split(' ')[0]}`,
            )
            .join('\n'),
        )
      }
      return ok(
        of(argv)
          .map(
            (p) => `${p.pid} ${(p.tty ?? '??').padEnd(8)} ${LSTART}     ${p.command}${p.env ?? ''}`,
          )
          .join('\n'),
      )
    },
  }
  const lsof: CommandRunner = {
    run(argv, o) {
      calls.push(['lsof', ...argv])
      envs.push(o.env)
      const pids = argv[4]!.split(',').map(Number)
      return ok(
        procs
          .filter((p) => pids.includes(p.pid) && p.cwd !== undefined)
          .map((p) => `p${p.pid}\nfcwd\nn${p.cwd}`)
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
    readText: (path) => files[path] ?? null,
    calls,
    envs,
  }
}

const HOME = ' HOME=/Users/me'

describe('listHarnessProcesses', () => {
  test('lists each harness process with its folder, terminal and parent, and nothing else', () => {
    const opts = mac([
      { pid: 1, ppid: 0, command: '/sbin/launchd' },
      { pid: 500, ppid: 1, tty: 'ttys001', command: '-zsh', env: HOME },
      {
        pid: 501,
        ppid: 500,
        tty: 'ttys001',
        command: 'claude --model sonnet',
        env: HOME,
        cwd: '/work/a',
      },
      {
        pid: 600,
        ppid: 1,
        command: '/Users/me/.local/bin/claude --output-format stream-json',
        env: HOME,
        cwd: '/work/b',
      },
      { pid: 700, ppid: 500, tty: 'ttys002', command: 'codex', env: HOME, cwd: '/work/c' },
      {
        pid: 701,
        ppid: 1,
        command:
          '/Users/me/.codex/packages/app-server-daemon/bin/codex app-server --listen unix://',
      },
      {
        pid: 800,
        ppid: 500,
        tty: 'ttys003',
        command:
          '/Users/me/.local/bin/agent --use-system-ca /Users/me/.local/share/cursor-agent/versions/2026.11.22/index.js',
        env: HOME,
        cwd: '/work/d',
      },
      { pid: 801, ppid: 500, tty: 'ttys004', command: 'agent --port 8080' },
      { pid: 900, ppid: 500, tty: 'ttys005', command: 'opencode', env: HOME, cwd: '/work/e' },
      { pid: 901, ppid: 500, tty: 'ttys006', command: 'pi ', env: HOME },
      { pid: 950, ppid: 500, tty: 'ttys007', command: 'node /opt/tools/claude' },
      { pid: 951, ppid: 500, tty: 'ttys007', command: 'vim claude' },
      // A subcommand that serves or manages is not a session.
      { pid: 952, ppid: 500, tty: 'ttys008', command: 'claude mcp serve' },
    ])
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
    // One `ps` for the table, one for the exact first argument of the rows the joined command
    // line leaves open (a program path, a subcommand), then the details and the folders of
    // the six alone.
    const pids = [501, 600, 700, 800, 900, 901]
    expect(opts.calls).toEqual([
      ['ps', ...psProcessTableArgv('darwin')],
      ['ps', ...psFirstArgArgv([600, 701, 800, 952])],
      ['ps', ...psDetailsArgv(pids)],
      ['lsof', ...lsofCwdArgv(pids)],
    ])
    // Each under a UTF-8 locale (in the C locale macOS writes a non-ASCII byte as `M-x`) and in
    // UTC, which the start time is read in.
    expect(opts.envs).toEqual(Array(4).fill({ LC_ALL: 'en_US.UTF-8', TZ: 'UTC' }))
  })

  test('no harness running: complete, and only the process table is read', () => {
    const opts = mac([{ pid: 500, ppid: 1, tty: 'ttys001', command: '-zsh' }])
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

  test('a program whose path holds a space is settled by its exact first argument', () => {
    const app = '/Users/me/Library/Application Support/Claude/claude-code/2.1/claude'
    const opts = mac([
      {
        pid: 501,
        ppid: 1,
        tty: 'ttys001',
        command: `${app} --resume ${ID}`,
        first: app,
        env: HOME,
      },
      // An editor with a file of that name open: its first argument is the editor.
      { pid: 502, ppid: 1, tty: 'ttys002', command: '/usr/bin/vim /work/my notes/claude' },
      { pid: 503, ppid: 1, tty: 'ttys003', command: 'claude', env: HOME },
      // A program under a folder whose name starts like a harness's is not that harness.
      {
        pid: 504,
        ppid: 1,
        tty: 'ttys004',
        command: '/Users/me/pi projects/venv/bin/python3 server.py',
        first: '/Users/me/pi projects/venv/bin/python3',
      },
      // And a harness under such a folder is the harness it is.
      {
        pid: 505,
        ppid: 1,
        tty: 'ttys005',
        command: `/Users/me/pi stuff/bin/claude --resume ${OTHER}`,
        first: '/Users/me/pi stuff/bin/claude',
        env: HOME,
      },
    ])
    const { processes } = listHarnessProcesses(opts)
    expect(processes.map((p) => [p.pid, p.harness, p.conversationId])).toEqual([
      [501, 'claude', ID],
      [503, 'claude', null],
      [505, 'claude', OTHER],
    ])
    // Only the rows a path with a space could change were asked about.
    expect(opts.calls[1]).toEqual(['ps', ...psFirstArgArgv([501, 502, 504, 505])])
  })

  test('a prompt that starts with a subcommand’s name is a session, on a terminal', () => {
    const daemon = '/Users/me/.codex/packages/app-server-daemon/bin/codex'
    const opts = mac([
      // `claude "update the changelog"`: `ps` shows the prompt as words.
      { pid: 501, ppid: 1, tty: 'ttys001', command: 'claude update the changelog', env: HOME },
      { pid: 502, ppid: 1, tty: 'ttys002', command: 'codex a quick question', env: HOME },
      // The subcommand itself: nothing, one word or a flag follows it.
      { pid: 503, ppid: 1, tty: 'ttys003', command: 'claude update' },
      { pid: 504, ppid: 1, tty: 'ttys004', command: 'claude mcp serve' },
      { pid: 505, ppid: 1, tty: 'ttys005', command: 'opencode serve --port 4096 --hostname x' },
      // A background process has no terminal, whatever follows.
      { pid: 506, ppid: 1, command: `${daemon} app-server daemon pid-update-loop` },
    ])
    expect(listHarnessProcesses(opts).processes.map((p) => [p.pid, p.harness])).toEqual([
      [501, 'claude'],
      [502, 'codex'],
    ])
  })

  test('the session id a process was opened for is read from its environment', () => {
    const opts = mac([
      {
        pid: 501,
        ppid: 1,
        tty: 'ttys001',
        command: 'claude',
        env: `${HOME} AGENT_SEAT_SESSION_ID=work item/42 é TERM=xterm`,
      },
      // Text on the command line that looks like the variable is not the environment.
      {
        pid: 502,
        ppid: 1,
        tty: 'ttys002',
        command: 'claude --name AGENT_SEAT_SESSION_ID=fake',
        env: HOME,
      },
      // Another user's process: `ps` shows no environment.
      { pid: 503, ppid: 1, tty: 'ttys003', command: 'claude' },
    ])
    expect(listHarnessProcesses(opts).processes.map((p) => p.sessionId)).toEqual([
      'work item/42 é',
      null,
      null,
    ])
  })

  test('envKeys gives back the named variables, and runs the same commands', () => {
    const procs: Proc[] = [
      { pid: 501, ppid: 1, command: 'claude', env: `${HOME} TOOL_WORK_ID=item 42 TOOL_ROLE=` },
      { pid: 502, ppid: 501, command: 'claude', env: HOME },
      // Another user's process: neither the caller's environment nor the parent's stands in.
      { pid: 503, ppid: 501, command: 'claude' },
    ]
    const plain = mac(procs)
    expect(listHarnessProcesses(plain).processes.some((p) => 'env' in p)).toBe(false)

    const opts = mac(procs)
    const { processes } = listHarnessProcesses({
      ...opts,
      env: { TOOL_WORK_ID: 'caller' },
      envKeys: ['TOOL_WORK_ID', 'TOOL_ROLE', 'toString'],
    })
    expect(processes.map((p) => p.env)).toEqual([
      { TOOL_WORK_ID: 'item 42', TOOL_ROLE: '' },
      {},
      {},
    ])
    expect(opts.calls).toEqual(plain.calls)
  })

  test('on Linux the terminal comes with the table, and the folder and environment from /proc', () => {
    const table = [
      '  501   500 pts/3    claude',
      '  502     1 ?        claude -p hi',
      '  503     1 pts/4    /home/me/my tools/claude',
    ]
    const calls: string[][] = []
    const ps: CommandRunner = {
      run: (argv) => {
        calls.push(argv)
        return ok(table.join('\n'))
      },
    }
    const { processes } = listHarnessProcesses({
      platform: 'linux',
      ps,
      home: '/home/me',
      env: {},
      readLink: (path) => (path === '/proc/501/cwd' ? '/work/a' : null),
      readText: (path) =>
        ({
          '/proc/501/environ': [
            'HOME=/home/me',
            'AGENT_SEAT_SESSION_ID=pr 7',
            'TERM=xterm',
            '',
          ].join('\0'),
          '/proc/503/cmdline': ['/home/me/my tools/claude', ''].join('\0'),
          // A process that is still there has a `stat`, whoever owns it.
          '/proc/501/stat': '501 (claude) S 500',
          '/proc/502/stat': '502 (claude) S 1',
          '/proc/503/stat': '503 (claude) S 1',
        })[path] ?? null,
    })
    expect(calls).toEqual([psProcessTableArgv('linux')])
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
      {
        harness: 'claude',
        pid: 503,
        ppid: 1,
        cwd: null,
        tty: '/dev/pts/4',
        conversationId: null,
        sessionId: null,
      },
    ])
  })
})

describe('on Linux, where /proc keeps the arguments apart', () => {
  const linux = (table: string[], files: Record<string, string>): ListHarnessProcessesOptions => ({
    platform: 'linux',
    ps: { run: () => ok(table.join('\n')) },
    home: '/home/me',
    env: {},
    readLink: () => null,
    readText: (path) => files[path] ?? null,
  })
  const cmdline = (...argv: string[]) => [...argv, ''].join('\0')

  test('a subcommand and a prompt that starts with its name are told apart exactly', () => {
    const { processes } = listHarnessProcesses(
      linux(
        [
          '  501   500 pts/1    codex a quick question',
          '  502   500 pts/2    claude mcp serve the docs',
          '  503   500 pts/3    claude update',
          // Its arguments could not be read: it is left out.
          '  504   500 pts/4    claude install the tools',
        ],
        {
          '/proc/501/cmdline': cmdline('codex', 'a quick question'),
          '/proc/502/cmdline': cmdline('claude', 'mcp', 'serve', 'the', 'docs'),
          '/proc/503/cmdline': cmdline('claude', 'update'),
        },
      ),
    )
    expect(processes.map((p) => [p.pid, p.harness])).toEqual([[501, 'codex']])
  })

  test('a record from before the process started is not used', () => {
    // Booted at 1,800,000,000 s; 501 started 5,000 ticks (50 s) later, 502 an hour later.
    const stat = (pid: number, ticks: number) =>
      `${pid} (cla ude) x) S 500 ${pid} ${pid} 34817 ${pid} 4194304 ${'0 '.repeat(10)}1 0 ${ticks} 1024 1`
    const record = (pid: number, startedAt: number) =>
      JSON.stringify({ pid, sessionId: OTHER, startedAt })
    const { processes } = listHarnessProcesses(
      linux(
        [
          `  501   500 pts/1    claude --resume ${ID}`,
          `  502   500 pts/2    claude --resume ${ID}`,
        ],
        {
          '/proc/stat': 'cpu  1 2 3\nbtime 1800000000\nprocesses 9\n',
          '/proc/501/stat': stat(501, 5_000),
          '/proc/502/stat': stat(502, 360_000),
          '/home/me/.claude/sessions/501.json': record(501, 1_800_000_051_000),
          // Began 50 s after boot: an hour before 502 started.
          '/home/me/.claude/sessions/502.json': record(502, 1_800_000_051_000),
        },
      ),
    )
    expect(processes.map((p) => [p.pid, p.conversationId])).toEqual([
      [501, OTHER],
      [502, ID],
    ])
  })
})

describe('the conversation id', () => {
  const record = (pid: number, sessionId: string, over: Record<string, unknown> = {}) =>
    JSON.stringify({ pid, sessionId, cwd: '/work/a', startedAt: STARTED + 1_500, ...over })
  const ids = (opts: ListHarnessProcessesOptions) =>
    listHarnessProcesses(opts).processes.map((p) => [p.pid, p.conversationId])

  test('Claude Code’s own file for the process, else an id on the command line', () => {
    const opts = mac(
      [
        // The file wins: after /clear the process has another conversation than it was started with.
        { pid: 501, ppid: 1, tty: 'ttys001', command: `claude --session-id ${ID}`, env: HOME },
        // No file yet (the folder-trust question is still on screen): the id it was started with.
        { pid: 502, ppid: 1, tty: 'ttys002', command: `claude --resume ${ID}`, env: HOME },
        // No file and no id.
        { pid: 503, ppid: 1, tty: 'ttys003', command: 'claude', env: HOME },
        { pid: 505, ppid: 1, tty: 'ttys005', command: `codex resume ${ID}`, env: HOME },
        { pid: 506, ppid: 1, tty: 'ttys006', command: 'opencode --session ses_abc', env: HOME },
        // A fork starts a new conversation: the id on the line is the parent's.
        {
          pid: 507,
          ppid: 1,
          tty: 'ttys007',
          command: `claude --resume ${ID} --fork-session`,
          env: HOME,
        },
      ],
      { '/Users/me/.claude/sessions/501.json': record(501, OTHER) },
    )
    expect(ids(opts)).toEqual([
      [501, OTHER],
      [502, ID],
      [503, null],
      [505, ID],
      [506, 'ses_abc'],
      [507, null],
    ])
  })

  test('a file left by an earlier process with the same pid is not this one’s', () => {
    const opts = mac(
      [
        { pid: 504, ppid: 1, tty: 'ttys004', command: 'claude', env: HOME },
        // The file began an hour before the process did; the id on the command line stands.
        { pid: 508, ppid: 1, tty: 'ttys008', command: `claude --session-id ${ID}`, env: HOME },
        // It began a moment after the process started, as a record does.
        { pid: 509, ppid: 1, tty: 'ttys009', command: 'claude', env: HOME },
      ],
      {
        '/Users/me/.claude/sessions/504.json': record(9999, OTHER),
        '/Users/me/.claude/sessions/508.json': record(508, OTHER, {
          startedAt: STARTED - 3_600_000,
        }),
        '/Users/me/.claude/sessions/509.json': record(509, OTHER),
      },
    )
    expect(ids(opts)).toEqual([
      [504, null],
      [508, ID],
      [509, OTHER],
    ])
  })

  test('the file is looked for under the process’s own home and CLAUDE_CONFIG_DIR', () => {
    const files = {
      '/cfg/sessions/501.json': record(501, ID),
      '/Users/other/.claude/sessions/502.json': record(502, OTHER),
      '/Users/me/.claude/sessions/503.json': record(503, ID),
      // In the caller's own folder, which is not where 501 keeps its file.
      '/Users/me/.claude/sessions/501.json': record(501, OTHER),
    }
    const opts = mac(
      [
        {
          pid: 501,
          ppid: 1,
          tty: 'ttys001',
          command: 'claude',
          env: `${HOME} CLAUDE_CONFIG_DIR=/cfg`,
        },
        { pid: 502, ppid: 1, tty: 'ttys002', command: 'claude', env: ' HOME=/Users/other' },
        // No environment could be read: the caller's home and environment stand in.
        { pid: 503, ppid: 1, tty: 'ttys003', command: 'claude' },
      ],
      files,
    )
    expect(ids(opts)).toEqual([
      [501, ID],
      [502, OTHER],
      [503, ID],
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
  const host = (
    name: Host['name'],
    list: () => SessionListing,
    more: Partial<Host> = {},
  ): Host => ({
    name,
    platforms: 'all',
    available: () => true,
    list,
    ...more,
  })
  /** Orca marks its panes: every process started in one has the handle in its environment. */
  const orca = (...sessions: ReturnType<typeof session>[]): Host =>
    host('orca', () => listing(...sessions), { paneEnv: 'ORCA_TERMINAL_HANDLE' })
  const placed = (opts: ListHarnessProcessesOptions) => {
    const { processes, hosts } = listHarnessProcesses(opts)
    return {
      processes: processes.map((p) => [p.pid, p.host, p.handle]),
      inPane: (name: string) =>
        hosts[name]!.sessions.map((s) => [
          s.handle,
          s.processes?.map((p) => `${p.harness}:${p.pid}`),
        ]),
    }
  }

  test('by the pane’s terminal, by its process, and by a host’s mark in the environment', () => {
    const procs: Proc[] = [
      { pid: 400, ppid: 1, command: 'tmux', env: HOME },
      { pid: 500, ppid: 400, tty: 'ttys001', command: '-zsh', env: HOME },
      // Two harnesses in one tmux pane: one a person started, and one that it runs.
      { pid: 501, ppid: 500, tty: 'ttys001', command: 'claude', env: HOME },
      { pid: 502, ppid: 501, tty: 'ttys001', command: 'codex exec hi', env: HOME },
      // In a herdr-app terminal, which reports the foreground process itself and no terminal.
      { pid: 600, ppid: 1, tty: 'ttys002', command: 'claude', env: HOME },
      // In an Orca terminal: a shell Orca started, and the harness in it.
      {
        pid: 699,
        ppid: 1,
        tty: 'ttys003',
        command: '-zsh',
        env: `${HOME} ORCA_TERMINAL_HANDLE=term_7`,
      },
      {
        pid: 700,
        ppid: 699,
        tty: 'ttys003',
        command: 'claude',
        env: `${HOME} ORCA_TERMINAL_HANDLE=term_7`,
      },
      // In a plain terminal window: no host shows it.
      { pid: 800, ppid: 1, tty: 'ttys004', command: 'pi', env: HOME },
    ]
    const hosts = [
      host('tmux', () =>
        listing(
          session('sd-a', { pid: 500, tty: '/dev/ttys001' }),
          session('sd-idle', { pid: 510, tty: '/dev/ttys009' }),
        ),
      ),
      host('herdr-app', () => listing(session('t7', { pid: 600 }))),
      orca(session('term_7'), session('term_8')),
      // cmux reports neither a process nor a terminal for a workspace.
      host('cmux', () => listing(session('workspace:1'))),
    ]
    const { processes, inPane } = placed({ ...mac(procs), hosts })
    expect(processes).toEqual([
      [501, 'tmux', 'sd-a'],
      [502, 'tmux', 'sd-a'],
      [600, 'herdr-app', 't7'],
      [700, 'orca', 'term_7'],
      [800, undefined, undefined],
    ])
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

  test('a mark inherited through a multiplexer started in the pane does not place a process', () => {
    const mark = `${HOME} ORCA_TERMINAL_HANDLE=term_7`
    const procs: Proc[] = [
      // The Orca terminal's shell, where a person started tmux.
      { pid: 699, ppid: 1, tty: 'ttys003', command: '-zsh', env: mark },
      // The tmux server and a pane of it carry the mark too. The pane has its own terminal.
      { pid: 710, ppid: 1, command: 'tmux new -s x', env: mark },
      { pid: 711, ppid: 710, tty: 'ttys020', command: '-zsh', env: mark },
      { pid: 712, ppid: 711, tty: 'ttys020', command: 'claude', env: mark },
      // Straight in the Orca terminal.
      { pid: 720, ppid: 699, tty: 'ttys003', command: 'claude', env: mark },
    ]
    const { processes, inPane } = placed({ ...mac(procs), hosts: [orca(session('term_7'))] })
    expect(processes).toEqual([
      [712, undefined, undefined],
      [720, 'orca', 'term_7'],
    ])
    expect(inPane('orca')).toEqual([['term_7', ['claude:720']]])
  })

  test('an app started from a tmux pane: its terminals are not that pane', () => {
    const procs: Proc[] = [
      {
        pid: 500,
        ppid: 1,
        tty: 'ttys001',
        command: '-zsh',
        env: `${HOME} TMUX=/tmp/tmux-502/default,400,0`,
      },
      // Orca, started from the shell in the tmux pane, and one of its terminals.
      {
        pid: 510,
        ppid: 500,
        tty: 'ttys001',
        command: '/Applications/Orca.app/Contents/MacOS/Orca',
        env: HOME,
      },
      {
        pid: 699,
        ppid: 510,
        tty: 'ttys003',
        command: '-zsh',
        env: `${HOME} TMUX=/tmp/tmux-502/default,400,0 ORCA_TERMINAL_HANDLE=term_7`,
      },
      {
        pid: 700,
        ppid: 699,
        tty: 'ttys003',
        command: 'claude',
        env: `${HOME} TMUX=/tmp/tmux-502/default,400,0 ORCA_TERMINAL_HANDLE=term_7`,
      },
    ]
    const hosts = [
      host('tmux', () => listing(session('sd-a', { pid: 500, tty: '/dev/ttys001' }))),
      orca(session('term_7')),
    ]
    const { processes, inPane } = placed({ ...mac(procs), hosts })
    expect(processes).toEqual([[700, 'orca', 'term_7']])
    expect(inPane('tmux')).toEqual([['sd-a', []]])
  })

  test('a mark places a process only in a pane its host lists', () => {
    const procs: Proc[] = [
      {
        pid: 700,
        ppid: 1,
        tty: 'ttys003',
        command: 'claude',
        env: `${HOME} ORCA_TERMINAL_HANDLE=term_7`,
      },
      // Started from a terminal Orca has since closed.
      {
        pid: 701,
        ppid: 1,
        tty: 'ttys004',
        command: 'claude',
        env: `${HOME} ORCA_TERMINAL_HANDLE=term_gone`,
      },
    ]
    expect(placed({ ...mac(procs), hosts: [orca(session('term_7'))] }).processes).toEqual([
      [700, 'orca', 'term_7'],
      [701, undefined, undefined],
    ])
  })

  test('a dead pane holds no process, whatever is on the terminal it had', () => {
    const procs: Proc[] = [{ pid: 501, ppid: 1, tty: 'ttys001', command: 'claude', env: HOME }]
    const hosts = [
      host('tmux', () =>
        listing(
          // tmux keeps a dead pane's terminal name; the system has since given it to another.
          session('sd-dead', { alive: false, pid: null, tty: '/dev/ttys001' }),
          session('sd-live', { pid: 400, tty: '/dev/ttys001' }),
        ),
      ),
    ]
    const { processes, inPane } = placed({ ...mac(procs), hosts })
    expect(processes).toEqual([[501, 'tmux', 'sd-live']])
    expect(inPane('tmux')).toEqual([
      ['sd-dead', []],
      ['sd-live', ['claude:501']],
    ])
  })

  test('no harness running: every pane that can be matched holds none', () => {
    const procs: Proc[] = [{ pid: 500, ppid: 1, tty: 'ttys001', command: '-zsh', env: HOME }]
    const hosts = [
      orca(session('term_7')),
      host('tmux', () => listing(session('sd-a', { pid: 500, tty: '/dev/ttys001' }))),
      host('cmux', () => listing(session('workspace:1'))),
    ]
    const { inPane } = placed({ ...mac(procs), hosts })
    expect(inPane('orca')).toEqual([['term_7', []]])
    expect(inPane('tmux')).toEqual([['sd-a', []]])
    expect(inPane('cmux')).toEqual([['workspace:1', undefined]])
  })

  test('with an environment unread, a marked pane is not said to hold no harness', () => {
    const procs: Proc[] = [
      // Another user's process: its environment, and so any mark, cannot be read.
      { pid: 700, ppid: 1, tty: 'ttys003', command: 'claude' },
    ]
    const { inPane } = placed({ ...mac(procs), hosts: [orca(session('term_7'))] })
    expect(inPane('orca')).toEqual([['term_7', undefined]])
  })

  test('each host that is available and has list is asked once', () => {
    const asked: string[] = []
    const counted = (
      name: Host['name'],
      available: boolean,
      list?: () => SessionListing,
    ): Host => ({
      name,
      platforms: 'all',
      available: () => available,
      ...(list === undefined ? {} : { list: () => (asked.push(name), list()) }),
    })
    const opts = mac([
      { pid: 500, ppid: 1, tty: 'ttys001', command: '-zsh', env: HOME },
      { pid: 501, ppid: 500, tty: 'ttys001', command: 'claude', env: HOME },
    ])
    const { processes, hosts } = listHarnessProcesses({
      ...opts,
      hosts: [
        counted('tmux', true, () => listing(session('sd-a', { tty: '/dev/ttys001' }))),
        counted('wezterm', false, () => listing()),
        counted('terminal', true),
        counted('herdr', true, () => {
          throw new Error('list never throws, but a host of your own might')
        }),
        // Or return something that is not a listing.
        counted('cmux', true, () => null as unknown as SessionListing),
      ],
    })
    expect(asked).toEqual(['tmux', 'herdr', 'cmux'])
    expect(Object.keys(hosts).sort()).toEqual(['cmux', 'herdr', 'tmux'])
    expect(hosts['herdr']).toEqual({ sessions: [], complete: false })
    expect(hosts['cmux']).toEqual({ sessions: [], complete: false })
    expect(processes[0]).toMatchObject({ host: 'tmux', handle: 'sd-a' })
  })
})

describe('a name that harnesses share, with allowExec', () => {
  // Cursor's CLI and Grok Build can both be installed as `agent`.
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'agent-seat-shared-'))
    writeFileSync(join(root, 'agent'), '', { mode: 0o755 })
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  /** A machine with `procs`, whose `agent` prints `help`. `ran` counts the times it was run. */
  function machine(procs: Proc[], help = 'Grok Build TUI') {
    const opts = mac(procs)
    const ran: string[][] = []
    const program: CommandRunner = {
      run(argv) {
        ran.push(argv)
        return ok(help)
      },
    }
    return { opts: { ...opts, program }, ran, calls: opts.calls }
  }
  /** `opts` for the async call. */
  function inAsync({ ps, lsof, program, ...rest }: ReturnType<typeof machine>['opts']) {
    return { ...rest, ps: asAsync(ps!), lsof: asAsync(lsof!), program: asAsync(program) }
  }
  /** What both calls list. */
  async function both(opts: ReturnType<typeof machine>['opts']) {
    const all = { ...opts, allowExec: true }
    // The async call first: the second one finds the program's answer kept.
    const listed = await listHarnessProcessesAsync(inAsync(all))
    expect(listHarnessProcesses(all)).toEqual(listed)
    return listed.processes.map((p) => [p.pid, p.harness, p.cwd])
  }

  test('the program is asked what it is, by its path or found on the process’s own PATH', async () => {
    const env = `${HOME} PATH=${root}`
    const { opts, ran } = machine([
      { pid: 501, ppid: 1, tty: 'ttys001', command: 'agent', env, cwd: '/work/a' },
      { pid: 502, ppid: 1, tty: 'ttys002', command: 'claude', env, cwd: '/work/b' },
      { pid: 503, ppid: 1, tty: 'ttys003', command: `${root}/agent --resume`, env, cwd: '/work/c' },
      // A subcommand that runs no session.
      { pid: 504, ppid: 1, tty: 'ttys004', command: 'agent mcp list', env },
    ])
    expect(await both(opts)).toEqual([
      [501, 'grok', '/work/a'],
      [502, 'claude', '/work/b'],
      [503, 'grok', '/work/c'],
    ])
    // Once for the program, however many processes and listings.
    expect(ran).toEqual([['--help']])
  })

  test('without it nothing is run, no more is read, and the process is left out', () => {
    const { opts, ran, calls } = machine([
      { pid: 501, ppid: 1, tty: 'ttys001', command: 'agent', env: `${HOME} PATH=${root}` },
    ])
    expect(listHarnessProcesses(opts).processes).toEqual([])
    expect(ran).toEqual([])
    expect(calls).toHaveLength(1)
  })

  test('without it nothing is run either for a path read exactly for another reason', () => {
    // `…/pi` starts the path, so the exact first argument is read, and that is an `agent`.
    const folder = join(root, 'pi stuff')
    mkdirSync(folder)
    const path = join(folder, 'agent')
    writeFileSync(path, '', { mode: 0o755 })
    const procs = [{ pid: 501, ppid: 1, command: `${path} --x`, first: path, env: HOME }]
    const without = machine(procs)
    expect(listHarnessProcesses(without.opts).processes).toEqual([])
    expect(without.ran).toEqual([])
    const allowed = machine(procs)
    expect(listHarnessProcesses({ ...allowed.opts, allowExec: true }).processes).toHaveLength(1)
    expect(allowed.ran).toHaveLength(1)
  })

  test('a program that fails is run once, however many processes it has', () => {
    const procs = [501, 502, 503].map((pid) => ({
      pid,
      ppid: 1,
      command: `${root}/agent`,
      env: HOME,
    }))
    const { opts } = machine(procs)
    let ran = 0
    const program: CommandRunner = {
      run: () => (ran++, { ...ok(''), exitCode: 1, neverExited: true, reason: 'timeout' }),
    }
    const all = { ...opts, program, allowExec: true }
    expect(listHarnessProcesses(all)).toMatchObject({ processes: [], complete: true })
    listHarnessProcesses(all)
    expect(ran).toBe(1)
  })

  test('a listing aborted while the program runs is not complete, and runs no other', async () => {
    const second = join(root, 'b')
    mkdirSync(second)
    writeFileSync(join(second, 'agent'), '', { mode: 0o755 })
    const { opts } = machine([
      { pid: 500, ppid: 1, command: 'claude', env: HOME },
      { pid: 501, ppid: 1, command: `${root}/agent`, env: HOME },
      { pid: 502, ppid: 1, command: `${second}/agent`, env: HOME },
    ])
    const stop = new AbortController()
    let ran = 0
    const program = {
      run: async () => {
        ran++
        stop.abort()
        return ok('Grok Build TUI')
      },
    }
    const listed = await listHarnessProcessesAsync({
      ...inAsync(opts),
      program,
      allowExec: true,
      signal: stop.signal,
    })
    expect(listed).toMatchObject({ processes: [], complete: false })
    expect(ran).toBe(1)
  })

  test('a program that is no harness is left out', async () => {
    const env = `${HOME} PATH=${root}`
    const { opts } = machine(
      [{ pid: 501, ppid: 1, command: 'agent --port 8080', env }],
      'Monitoring agent 7',
    )
    expect(await both(opts)).toEqual([])
  })

  test('another user’s program is not run', async () => {
    // `ps` shows no environment for it.
    const { opts, ran } = machine([{ pid: 501, ppid: 1, command: `${root}/agent` }])
    expect(await both(opts)).toEqual([])
    expect(ran).toEqual([])
  })

  test('Cursor’s install folder on the command line answers, and nothing is run', async () => {
    const index = '/Users/me/.local/share/cursor-agent/versions/2026.11.22/index.js'
    const { opts, ran } = machine([
      { pid: 501, ppid: 1, command: `${root}/agent ${index}`, env: HOME, cwd: '/work/a' },
    ])
    expect(await both(opts)).toEqual([[501, 'cursor', '/work/a']])
    expect(ran).toEqual([])
  })
})
