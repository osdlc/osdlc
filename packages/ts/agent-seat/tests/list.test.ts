/**
 * The `list` part: every session a host shows, with `complete` telling a whole listing from one
 * that may miss sessions, and the caller's session id on each session the host opened for one.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import type { CommandResult, CommandRunner } from '@osdlc/command-seam'

import { HostPartMissing, requirePart, type CommandRequest } from '../src/contract.ts'
import { commandArgv, commandLine, SESSION_ID_ENV } from '../src/command-line.ts'
import { cmuxCreateArgv, makeCmuxHost } from '../src/hosts/cmux.ts'
import { herdrPaneListArgv, herdrPaneRunArgv, makeHerdrHost } from '../src/hosts/herdr.ts'
import { makeOrcaHost, orcaCreateArgv, orcaListArgv } from '../src/hosts/orca.ts'
import { ottyCreateArgv, parseOttyPanes } from '../src/hosts/otty.ts'
import { makeTerminalHost } from '../src/hosts/terminal.ts'
import { rememberSessionPane, rememberedSessionPanes } from '../src/hosts/session-panes.ts'
import {
  TMUX_SESSION_ID_OPTION,
  makeTmuxHost,
  parseTmuxSessions,
  tmuxCreateArgv,
  tmuxIdSessionName,
  tmuxListAllArgv,
} from '../src/hosts/tmux.ts'
import { makeVscodeHost } from '../src/hosts/vscode.ts'
import type { VscodeTransport, VscodeWindow } from '../src/hosts/vscode-client.ts'
import { makeWeztermHost, weztermListArgv } from '../src/hosts/wezterm.ts'
import { windowShellCommand } from '../src/hosts/window.ts'

const ok = (stdout = ''): CommandResult => ({ exitCode: 0, stdout, stderr: '' })
const fail = (stderr = '', stdout = ''): CommandResult => ({ exitCode: 1, stdout, stderr })
const reg = (name: string) => mkdtempSync(join(tmpdir(), `agent-seat-list-${name}-`))

function recorder(replies: CommandResult[]): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = []
  const runner: CommandRunner = {
    run(argv) {
      calls.push([...argv])
      return replies.shift() ?? ok()
    },
  }
  return { runner, calls }
}

const b64 = (id: string) => Buffer.from(id, 'utf8').toString('base64url')

describe('the session id variable', () => {
  const req: CommandRequest = { cwd: '/w', argv: ['claude'], title: 'T', sessionId: 's 1' }

  test('commandArgv sets it on POSIX, and leaves a request without an id alone', () => {
    expect(SESSION_ID_ENV).toBe('AGENT_SEAT_SESSION_ID')
    expect(commandArgv(req, 'linux')).toEqual(['env', 'AGENT_SEAT_SESSION_ID=s 1', 'claude'])
    expect(commandArgv({ argv: ['claude'] }, 'linux')).toEqual(['claude'])
  })

  test('it comes before the request env, in one `env`', () => {
    expect(commandArgv({ ...req, env: { K: 'v' } }, 'darwin')).toEqual([
      'env',
      'AGENT_SEAT_SESSION_ID=s 1',
      'K=v',
      'claude',
    ])
  })

  test("the caller's own value for the name wins, an unset included", () => {
    expect(commandArgv({ ...req, env: { [SESSION_ID_ENV]: 'mine' } }, 'linux')).toEqual([
      'env',
      'AGENT_SEAT_SESSION_ID=mine',
      'claude',
    ])
    expect(commandArgv({ ...req, env: { [SESSION_ID_ENV]: undefined } }, 'linux')).toEqual([
      'env',
      '-u',
      'AGENT_SEAT_SESSION_ID',
      'claude',
    ])
  })

  test('Windows gets none: it alone would put the command behind PowerShell', () => {
    expect(commandArgv(req, 'win32')).toEqual(['claude'])
  })

  test('a shell line carries the id as a plain prefix, so an alias or function still runs', () => {
    expect(commandLine(req, 'linux')).toBe("AGENT_SEAT_SESSION_ID='s 1' claude")
    // `req.env` stays under `env`, inside the prefix, so the caller's own value wins.
    expect(commandLine({ ...req, env: { [SESSION_ID_ENV]: 'mine' } }, 'linux')).toBe(
      "AGENT_SEAT_SESSION_ID='s 1' env AGENT_SEAT_SESSION_ID=mine claude",
    )
    expect(commandLine({ argv: ['claude', 'a b'] }, 'linux')).toBe("claude 'a b'")
    expect(() => commandLine({ argv: [] })).toThrow('empty argv')
  })

  test('hosts that type into a shell use the line: orca, cmux, otty, herdr and a window', () => {
    const line = "AGENT_SEAT_SESSION_ID='s 1' claude"
    expect(orcaCreateArgv(req)).toContain(line)
    expect(cmuxCreateArgv(req)).toContain(line)
    expect(ottyCreateArgv(req)).toContain(line)
    expect(herdrPaneRunArgv('w1:p1', commandLine(req, 'linux')).at(-1)).toBe(line)
    expect(windowShellCommand({ ...req, env: { K: 'v' } })).toBe(
      "cd /w && AGENT_SEAT_SESSION_ID='s 1' env K=v claude",
    )
  })

  test('the terminal host sets it in the child environment and still checks the command', () => {
    const runs: Array<{ bin: string; argv: string[]; env: unknown }> = []
    const host = makeTerminalHost({
      streamRunner: (bin) => ({
        run: (argv, opts) => {
          runs.push({ bin, argv, env: opts.env })
          return { exitCode: 0 }
        },
      }),
    })
    host.terminal!({ ...req, argv: ['node', '-v'] })
    expect(runs).toEqual([{ bin: 'node', argv: ['-v'], env: { [SESSION_ID_ENV]: 's 1' } }])
    // The check names the command, not `env`.
    expect(() => host.terminal!({ ...req, argv: ['no-such-binary-agent-seat'] })).toThrow(
      "'no-such-binary-agent-seat' is not on PATH",
    )
  })

  test('otty reads the program after an env prefix', () => {
    const pane = (command: string) => JSON.stringify([{ id: 'p1', cwd: '/w', command }])
    for (const command of [
      'claude --x',
      'AGENT_SEAT_SESSION_ID=s1 claude',
      'env K=v /opt/bin/claude',
    ]) {
      expect(parseOttyPanes(pane(command), '/w', { agentOnly: true }), command).toEqual(['p1'])
    }
    expect(parseOttyPanes(pane('env K=v vim claude'), '/w', { agentOnly: true })).toEqual([])
  })
})

describe('remembered panes, read back', () => {
  test('every remembered pane with its session id; a missing directory is empty', () => {
    const dir = reg('panes')
    expect(rememberedSessionPanes(dir)).toEqual([])
    rememberSessionPane(dir, 's-1', 'p1', '/w')
    rememberSessionPane(dir, 's-2', 'p2', '/x')
    expect(rememberedSessionPanes(dir).sort((a, b) => a.pane.localeCompare(b.pane))).toEqual([
      { sessionId: 's-1', pane: 'p1', cwd: '/w' },
      { sessionId: 's-2', pane: 'p2', cwd: '/x' },
    ])
  })
})

describe('a host without the part', () => {
  test('requirePart names the host and the part', () => {
    const cmux = makeCmuxHost({ binary: 'cmux' })
    expect(() => requirePart(cmux, 'list')).toThrow(HostPartMissing)
    expect(() => requirePart(cmux, 'list')).toThrow(
      "host 'cmux' cannot list every session it shows",
    )
  })
})

describe('tmux list', () => {
  test('a launch with a session id stores it on the session, base64url', () => {
    const argv = tmuxCreateArgv({ cwd: '/w', argv: ['claude'], title: 'T', sessionId: 'a/b é' })
    expect(argv.slice(-6)).toEqual([
      ';',
      'set-option',
      '-t',
      tmuxIdSessionName('a/b é'),
      TMUX_SESSION_ID_OPTION,
      b64('a/b é'),
    ])
    expect(tmuxCreateArgv({ cwd: '/w', argv: ['claude'], title: 'T' })).not.toContain('set-option')
  })

  // Captured from tmux 3.8 on a throwaway server (`tmux -L`): one session with an id, a
  // person's own session, and one whose pane is dead (remain-on-exit): tmux prints no process
  // for a dead pane and keeps its terminal.
  const LISTING = [
    `plain\t0\t\t69357\t/dev/ttys045\tzsh\t/usr`,
    `sd-a\t0\t${b64('work item/42 é')}\t69412\t/dev/ttys046\tfix the build\t/tmp/b`,
    `sd-dead\t1\t\t\t/dev/ttys048\ttrue\t/tmp/b`,
    '',
  ].join('\n')

  test('every session on the server, with its path and the id it was opened for', () => {
    const { runner, calls } = recorder([ok(LISTING)])
    expect(makeTmuxHost({ runner }).list!()).toEqual({
      complete: true,
      sessions: [
        {
          cwd: '/usr',
          harness: null,
          alive: true,
          lastOutputAt: null,
          handle: 'plain',
          sessionId: null,
          // tmux names a window after the program in it.
          title: 'zsh',
          // The process tmux started in the pane, and the pane's terminal.
          pid: 69357,
          tty: '/dev/ttys045',
        },
        {
          cwd: '/tmp/b',
          harness: null,
          alive: true,
          lastOutputAt: null,
          handle: 'sd-a',
          sessionId: 'work item/42 é',
          // Renamed by a person.
          title: 'fix the build',
          pid: 69412,
          tty: '/dev/ttys046',
        },
        {
          cwd: '/tmp/b',
          harness: null,
          alive: false,
          lastOutputAt: null,
          handle: 'sd-dead',
          sessionId: null,
          title: 'true',
          pid: null,
          tty: '/dev/ttys048',
        },
      ],
    })
    expect(calls).toEqual([tmuxListAllArgv()])
  })

  test('a path holding a tab stays whole', () => {
    expect(parseTmuxSessions(`s\t0\t\t7\t/dev/ttys001\tw\t/a\tb\n`)[0]?.cwd).toBe('/a\tb')
  })

  test('tmux is asked for UTF-8, and a line out of the format makes the listing incomplete', () => {
    // Without -u, under LANG=C tmux prints `_` for each tab.
    expect(tmuxListAllArgv()[0]).toBe('-u')
    const { runner } = recorder([
      ok(`plain\t0\t\t7\t/dev/ttys001\tzsh\t/usr\nprobe_0__7_/dev/ttys002_zsh_/private/tmp\n`),
    ])
    const listing = makeTmuxHost({ runner }).list!()
    expect(listing.complete).toBe(false)
    expect(listing.sessions.map((s) => s.handle)).toEqual(['plain'])
  })

  test('no server is a complete, empty listing', () => {
    for (const stderr of [
      'no server running on /private/tmp/tmux-502/default',
      'error connecting to /private/tmp/tmux-502/default (No such file or directory)',
    ]) {
      expect(makeTmuxHost({ runner: recorder([fail(stderr)]).runner }).list!()).toEqual({
        sessions: [],
        complete: true,
      })
    }
  })

  test('any other failure, or a runner that throws, is incomplete', () => {
    expect(makeTmuxHost({ runner: recorder([fail('server exited')]).runner }).list!()).toEqual({
      sessions: [],
      complete: false,
    })
    const throws: CommandRunner = {
      run() {
        throw new Error('spawn failed')
      },
    }
    expect(makeTmuxHost({ runner: throws }).list!()).toEqual({ sessions: [], complete: false })
  })

  test('find reports the id for a session found by it, and null for one found by cwd', () => {
    const live = (name: string): CommandRunner => ({
      run: (argv) =>
        argv.includes('has-session') && argv.includes(`=${name}`) ? ok() : { ...ok(), exitCode: 1 },
    })
    const byId = makeTmuxHost({ runner: live(tmuxIdSessionName('s-1')) })
    expect(byId.find!({ cwd: '/w', sessionId: 's-1' })[0]?.sessionId).toBe('s-1')
    const { runner } = recorder([fail(), ok(''), ok()])
    expect(makeTmuxHost({ runner }).find!({ cwd: '/w', sessionId: 's-1' })[0]?.sessionId).toBeNull()
  })
})

describe('orca list', () => {
  // Field names as `orca terminal list --json` printed them with no `--worktree`.
  const terminal = (handle: string, worktreePath: string, over: Record<string, unknown> = {}) => ({
    handle,
    worktreePath,
    title: 'T',
    connected: true,
    writable: true,
    lastOutputAt: 1796497133155,
    ...over,
  })
  const page = (terminals: unknown[], extra: Record<string, unknown> = {}): CommandResult =>
    ok(JSON.stringify({ ok: true, result: { terminals, ...extra } }))

  test('every worktree, each terminal with its own path and the session it was opened for', () => {
    const registryDir = reg('orca')
    rememberSessionPane(registryDir, 's-1', 'term_1', '/w/a')
    // Remembered for another worktree: not this terminal's session.
    rememberSessionPane(registryDir, 's-9', 'term_2', '/elsewhere')
    const { runner, calls } = recorder([
      page([terminal('term_1', '/w/a', { agentIdentity: 'claude' }), terminal('term_2', '/w/b')]),
    ])
    const host = makeOrcaHost({ binary: 'orca', runner, registryDir })
    expect(host.list!()).toEqual({
      complete: true,
      sessions: [
        {
          cwd: '/w/a',
          harness: 'claude',
          alive: true,
          lastOutputAt: new Date(1796497133155).toISOString(),
          handle: 'term_1',
          sessionId: 's-1',
          title: 'T',
        },
        {
          cwd: '/w/b',
          harness: null,
          alive: false,
          lastOutputAt: new Date(1796497133155).toISOString(),
          handle: 'term_2',
          sessionId: null,
          title: 'T',
        },
      ],
    })
    expect(calls).toEqual([orcaListArgv()])
    expect(orcaListArgv(45)).toEqual(['terminal', 'list', '--limit', '45', '--json'])
  })

  test('a truncated first page is listed again in full', () => {
    const { runner, calls } = recorder([
      page([terminal('term_1', '/w/a')], { truncated: true, totalCount: 2 }),
      page([terminal('term_1', '/w/a'), terminal('term_2', '/w/b')]),
    ])
    const listing = makeOrcaHost({ binary: 'orca', runner, registryDir: reg('orca') }).list!()
    expect(listing.complete).toBe(true)
    expect(listing.sessions.map((s) => s.handle)).toEqual(['term_1', 'term_2'])
    expect(calls).toEqual([orcaListArgv(), orcaListArgv(2)])
  })

  test('a listing that stays truncated keeps the first page and is incomplete', () => {
    const { runner } = recorder([
      page([terminal('term_1', '/w/a')], { truncated: true, totalCount: 2 }),
      fail('timed out'),
    ])
    const listing = makeOrcaHost({ binary: 'orca', runner, registryDir: reg('orca') }).list!()
    expect(listing.complete).toBe(false)
    expect(listing.sessions.map((s) => s.handle)).toEqual(['term_1'])
  })

  test('a re-list that is no listing keeps the first page and is incomplete', () => {
    const { runner } = recorder([
      page([terminal('term_1', '/w/a')], { truncated: true, totalCount: 2 }),
      ok('{"ok":false,"error":{"code":"internal"}}'),
    ])
    const listing = makeOrcaHost({ binary: 'orca', runner, registryDir: reg('orca') }).list!()
    expect(listing.complete).toBe(false)
    expect(listing.sessions.map((s) => s.handle)).toEqual(['term_1'])
  })

  test('Orca down, an unreadable reply and no binary are incomplete', () => {
    const registryDir = reg('orca')
    for (const reply of [fail('Orca is not running'), ok('not json')]) {
      const host = makeOrcaHost({ binary: 'orca', runner: recorder([reply]).runner, registryDir })
      expect(host.list!()).toEqual({ sessions: [], complete: false })
    }
    expect(makeOrcaHost({ binary: null, registryDir }).list!()).toEqual({
      sessions: [],
      complete: false,
    })
  })

  test('find reports the session a terminal was opened for', () => {
    const registryDir = reg('orca')
    rememberSessionPane(registryDir, 's-1', 'term_1', '/w/a')
    const { runner } = recorder([page([terminal('term_1', '/w/a'), terminal('term_2', '/w/a')])])
    const found = makeOrcaHost({ binary: 'orca', runner, registryDir }).find!({ cwd: '/w/a' })
    expect(found.map((s) => [s.handle, s.sessionId])).toEqual([
      ['term_1', 's-1'],
      ['term_2', null],
    ])
  })
})

describe('herdr list', () => {
  const pane = (over: Record<string, unknown>) => ({
    agent_status: 'unknown',
    cwd: '/w/a',
    foreground_cwd: '/w/a',
    pane_id: 'w1:p1',
    tab_id: 'w1:t1',
    workspace_id: 'w1',
    ...over,
  })
  const paneList = (...panes: Record<string, unknown>[]) =>
    ok(JSON.stringify({ id: 'cli:pane:list', result: { panes, type: 'pane_list' } }))

  test('every pane, with the cwd herdr reports and the session it was opened for', () => {
    const registryDir = reg('herdr')
    rememberSessionPane(registryDir, 's-1', 'w1:p1', '/w/a')
    // herdr reissues ids after a restart: the same id at another cwd is not that session's pane.
    rememberSessionPane(registryDir, 's-9', 'w2:p1', '/elsewhere')
    const { runner, calls } = recorder([
      paneList(
        pane({ agent: 'claude', agent_status: 'idle' }),
        pane({ pane_id: 'w2:p1', tab_id: 'w2:t1', workspace_id: 'w2', cwd: '/w/b' }),
      ),
    ])
    expect(makeHerdrHost({ registryDir, runner, session: 'work' }).list!()).toEqual({
      complete: true,
      sessions: [
        {
          cwd: '/w/a',
          harness: 'claude',
          alive: true,
          lastOutputAt: null,
          handle: 'w1:p1',
          sessionId: 's-1',
        },
        {
          cwd: '/w/b',
          harness: null,
          alive: false,
          lastOutputAt: null,
          handle: 'w2:p1',
          sessionId: null,
        },
      ],
    })
    expect(calls).toEqual([herdrPaneListArgv('work')])
  })

  test('no server is a complete, empty listing; any other failure is incomplete', () => {
    const registryDir = reg('herdr')
    const notRunning = JSON.stringify({ error: { code: 'server_not_running', message: 'no' } })
    const down = makeHerdrHost({ registryDir, runner: recorder([fail(notRunning)]).runner })
    expect(down.list!()).toEqual({ sessions: [], complete: true })
    for (const reply of [fail('boom'), ok('not json')]) {
      const host = makeHerdrHost({ registryDir, runner: recorder([reply]).runner })
      expect(host.list!()).toEqual({ sessions: [], complete: false })
    }
  })
})

describe('wezterm list', () => {
  const rows = (...r: Record<string, unknown>[]) => ok(JSON.stringify(r))

  test('every local pane with its cwd; the session id only for a pane this host spawned', () => {
    const registryDir = reg('wezterm')
    // Spawn pane 3 for s-1: the spawn, then the listing that records its tty.
    const spawnedRows = rows({ pane_id: 3, cwd: 'file:///w/a', tty_name: '/dev/ttys3' })
    makeWeztermHost({
      registryDir,
      platform: 'linux',
      localHost: 'me',
      runner: recorder([ok('3\n'), spawnedRows]).runner,
    }).terminal!({ cwd: '/w/a', argv: ['claude'], title: 'T', sessionId: 's-1' })
    // Remembered, but never spawned here under that tty: an id reused after a restart.
    rememberSessionPane(registryDir, 's-9', '4', '/w/b')

    const { runner, calls } = recorder([
      rows(
        // A tab with a title of its own shows that; one without shows its pane's title.
        {
          pane_id: 3,
          cwd: 'file:///w/a',
          tty_name: '/dev/ttys3',
          tab_title: 'PR 7',
          title: 'claude',
        },
        { pane_id: 4, cwd: 'file:///w/b/', tty_name: '/dev/ttys4', tab_title: '', title: 'zsh' },
        // A pane whose cwd is on another machine (ssh) is still a pane: listed with no cwd.
        { pane_id: 5, cwd: 'file://other-machine/srv/app', tty_name: '/dev/ttys5' },
      ),
    ])
    const host = makeWeztermHost({ registryDir, platform: 'linux', localHost: 'me', runner })
    expect(host.list!()).toEqual({
      complete: true,
      sessions: [
        {
          cwd: '/w/a',
          harness: null,
          alive: true,
          lastOutputAt: null,
          handle: '3',
          sessionId: 's-1',
          title: 'PR 7',
          tty: '/dev/ttys3',
        },
        {
          cwd: '/w/b',
          harness: null,
          alive: true,
          lastOutputAt: null,
          handle: '4',
          sessionId: null,
          title: 'zsh',
          tty: '/dev/ttys4',
        },
        {
          cwd: '',
          harness: null,
          alive: true,
          lastOutputAt: null,
          handle: '5',
          sessionId: null,
          title: null,
          tty: '/dev/ttys5',
        },
      ],
    })
    expect(calls).toEqual([weztermListArgv()])
  })

  test('a pane id reused after a restart does not inherit the old session', () => {
    const registryDir = reg('wezterm')
    const base = { registryDir, platform: 'linux', localHost: 'me' } as const
    const row = (tty: string) => rows({ pane_id: 3, cwd: 'file:///w/a', tty_name: tty })
    // s-old ran in pane 3 on ttys3. WezTerm restarts; a new pane 3, on ttys9, is spawned with
    // no session id.
    makeWeztermHost({ ...base, runner: recorder([ok('3\n'), row('/dev/ttys3')]).runner }).terminal!(
      {
        cwd: '/w/a',
        argv: ['claude'],
        title: 'T',
        sessionId: 's-old',
      },
    )
    makeWeztermHost({ ...base, runner: recorder([ok('3\n'), row('/dev/ttys9')]).runner }).terminal!(
      {
        cwd: '/w/a',
        argv: ['zsh'],
        title: 'T',
      },
    )
    const host = makeWeztermHost({ ...base, runner: recorder([row('/dev/ttys9')]).runner })
    expect(host.list!().sessions.map((s) => [s.handle, s.sessionId])).toEqual([['3', null]])
  })

  test('find reports the session of a spawned pane found by cwd, as list does', () => {
    const registryDir = reg('wezterm')
    const spawnedRows = rows({ pane_id: 3, cwd: 'file:///w/a', tty_name: '/dev/ttys3' })
    const base = { registryDir, platform: 'linux', localHost: 'me' } as const
    makeWeztermHost({ ...base, runner: recorder([ok('3\n'), spawnedRows]).runner }).terminal!({
      cwd: '/w/a',
      argv: ['claude'],
      title: 'T',
      sessionId: 's-1',
    })
    const live = rows(
      { pane_id: 3, cwd: 'file:///w/a', tty_name: '/dev/ttys3' },
      { pane_id: 4, cwd: 'file:///w/a', tty_name: '/dev/ttys4' },
    )
    const host = makeWeztermHost({ ...base, runner: recorder([live]).runner })
    expect(host.find!({ cwd: '/w/a' }).map((s) => [s.handle, s.sessionId])).toEqual([
      ['3', 's-1'],
      ['4', null],
    ])
  })

  test('no answer from a GUI or mux, or an unreadable one, is incomplete', () => {
    const registryDir = reg('wezterm')
    for (const reply of [fail('no running wezterm'), ok('not json')]) {
      const host = makeWeztermHost({ registryDir, runner: recorder([reply]).runner })
      expect(host.list!()).toEqual({ sessions: [], complete: false })
    }
  })
})

describe('vscode list', () => {
  const win = (pid: number, folders: string[]): VscodeWindow => ({
    pid,
    app: 'Code',
    folders,
    endpoint: `/tmp/sock-${pid}`,
    token: 'tok',
    startedAt: '2026-10-01T00:00:00.000Z',
  })
  const terminals = (...t: Record<string, unknown>[]) =>
    ({ ok: true, result: { terminals: t } }) as const

  test('the terminals of every window, with the cwd and session id the extension reports', () => {
    const transport: VscodeTransport = (w) =>
      w.pid === 1
        ? terminals({ id: 't1', cwd: '/w/a', sessionId: 's-1' })
        : terminals({ id: 't2', cwd: '/w/b' })
    const host = makeVscodeHost({
      registryDir: reg('vscode'),
      windows: () => [win(1, ['/w/a']), win(2, ['/w/b'])],
      transport,
    })
    expect(host.list!()).toEqual({
      complete: true,
      sessions: [
        {
          cwd: '/w/a',
          harness: null,
          alive: true,
          lastOutputAt: null,
          handle: 't1',
          sessionId: 's-1',
        },
        {
          cwd: '/w/b',
          harness: null,
          alive: true,
          lastOutputAt: null,
          handle: 't2',
          sessionId: null,
        },
      ],
    })
  })

  test('a window that does not answer makes the listing incomplete; the others still count', () => {
    const transport: VscodeTransport = (w) =>
      w.pid === 1 ? terminals({ id: 't1', cwd: '/w/a' }) : { ok: false, error: 'timeout' }
    const host = makeVscodeHost({
      registryDir: reg('vscode'),
      windows: () => [win(1, ['/w/a']), win(2, ['/w/b'])],
      transport,
    })
    const listing = host.list!()
    expect(listing.complete).toBe(false)
    expect(listing.sessions.map((s) => s.handle)).toEqual(['t1'])
  })

  test('no window is a complete, empty listing', () => {
    const host = makeVscodeHost({ registryDir: reg('vscode'), windows: () => [] })
    expect(host.list!()).toEqual({ sessions: [], complete: true })
  })
})
