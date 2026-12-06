import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import type { CommandResult, CommandRunOptions, CommandRunner } from '@osdlc/command-seam'

import type { CommandRequest, SessionRequest } from '../src/contract.ts'
import {
  HC_SESSION_LABEL,
  hcConnectArgv,
  hcCoreState,
  hcInterruptArgv,
  hcKillArgv,
  hcListRequest,
  hcReadArgv,
  hcRmArgv,
  hcRunArgv,
  hcSendArgv,
  hcSendReceipt,
  hcSocketCandidates,
  hcSpaceId,
  herdrAppDoArgv,
  herdrAppLsArgv,
  makeHerdrAppHost,
  parseHcRunAddress,
  parseHcTerminals,
  parseHerdrAppSpaces,
} from '../src/hosts/herdr-app.ts'

// Replies captured from hc 0.1.23 and herdr-app 0.1.20 against a throwaway core
// (`HC_SESSION=agent-seat-probe`) and window (docs/planning/research/herdr-app.md); addresses
// and field names kept as observed, records trimmed to the fields the host reads plus a few
// it ignores.
const CWD = '/Users/sksizer/work/repo'

const RUN_REPLY = JSON.stringify({
  address: 't19',
  agent: 'env',
  cwd: CWD,
  state: 'live',
  turn: 0,
})

/** One full record of `terminal.list`, as `hc connect` returns it. */
const record = (over: Record<string, unknown> = {}) => ({
  address: 't19',
  argv: ['env', 'AGENT_SEAT_SESSION_ID=s-1', 'claude'],
  cwd: CWD,
  exit_code: null,
  foreground: { argv: ['claude'], cwd: CWD, name: '2.1.314', pid: 75177 },
  keep: true,
  labels: {},
  name: null,
  state: 'live',
  status: null,
  title: '',
  turn: 0,
  ...over,
})
const agent = (over: Record<string, unknown> = {}) =>
  record({ status: { app: 'claude-code', state: 'idle' }, title: 'Claude Code', ...over })
const shell = (over: Record<string, unknown> = {}) =>
  record({
    address: 't1b',
    argv: ['/bin/zsh', '-lic', '"$@"; exec "$0" -li', '/bin/zsh'],
    foreground: { argv: ['-zsh'], cwd: CWD, name: 'zsh', pid: 78432 },
    ...over,
  })
const labelled = (id: string) => ({ [HC_SESSION_LABEL]: id })

const listReply = (...terminals: Record<string, unknown>[]) =>
  `${JSON.stringify({ id: 1, jsonrpc: '2.0', result: { hidden_finished: 0, machines: [], terminals } })}\n`

const SENT = JSON.stringify({ started: true, status: 'idle', turn: 0 })
const SENT_UNSEEN = JSON.stringify({ started: null, status: null, turn: 0 })
const hcError = (kind: string, message: string) =>
  JSON.stringify({ error: { hint: 'see `hc ls --all`', kind, message } })

/** `herdr-app ls` with one space holding one tab per terminal. */
const windowLs = (
  spaces: Array<{ id: string; folder: string; terminals?: string[]; machine?: string | null }>,
) =>
  JSON.stringify({
    spaces: spaces.map((s) => ({
      id: s.id,
      name: 'repo',
      folder: s.folder,
      machine: s.machine ?? null,
      active: true,
      tabs: (s.terminals ?? []).map((terminal) => ({
        id: `adopt:tb:${terminal}`,
        name: '1',
        active: false,
        settled: false,
        terminals: [
          { terminal, pane: `adopt:p:${terminal}`, status: null, app: null, sub_agents: [] },
        ],
      })),
    })),
    recent: [],
  })
const NO_WINDOW: CommandResult = {
  exitCode: 2,
  stdout: '',
  stderr:
    'herdr-app: no Herdr window at /Users/sksizer/.config/herdr-app/herdr-app.sock: No such file or directory (os error 2)',
}

const ok = (stdout = ''): CommandResult => ({ exitCode: 0, stdout, stderr: '' })
const fail = (exitCode: number, stderr: string): CommandResult => ({ exitCode, stdout: '', stderr })

interface Call {
  argv: string[]
  opts: CommandRunOptions
}

/** Replies by the argv's first word; a function is asked on every call. */
function fakeCli(replies: Record<string, CommandResult | (() => CommandResult)>): {
  runner: CommandRunner
  calls: Call[]
  argvs: () => string[][]
} {
  const calls: Call[] = []
  const runner: CommandRunner = {
    run(argv, opts) {
      calls.push({ argv: [...argv], opts })
      const key = argv[0] === 'do' ? `do ${argv[1]}` : argv[0]!
      const reply = replies[key]
      return typeof reply === 'function' ? reply() : (reply ?? ok())
    },
  }
  return { runner, calls, argvs: () => calls.map((c) => c.argv) }
}

/** A host on a running core, with no `herdr-app` unless `app` is given. */
function hostOn(
  hc: Record<string, CommandResult | (() => CommandResult)>,
  app?: Record<string, CommandResult | (() => CommandResult)>,
) {
  const core = fakeCli(hc)
  const window = fakeCli(app ?? {})
  const host = makeHerdrAppHost({
    runner: core.runner,
    appRunner: window.runner,
    appAvailable: () => app !== undefined,
    coreState: () => 'running',
    sleep: () => {},
  })
  return { host, core, window }
}

const req: CommandRequest = { cwd: CWD, argv: ['claude', '--', 'hi'], title: 'PR 1' }
const session: SessionRequest = {
  cwd: CWD,
  harness: 'claude',
  binary: 'claude',
  prompt: 'Review #1',
  title: 'PR #1',
  sessionId: 's-1',
}

describe('herdr-app host: argv and parsers', () => {
  test('hc run: in the background, detached from the caller, labelled for the session and a space', () => {
    expect(hcRunArgv({ ...req, sessionId: 'work item/42' }, 'sp1')).toEqual([
      'run',
      '--bg',
      '--json',
      '--no-parent',
      '--no-notify',
      '--cwd',
      CWD,
      '--label',
      'agent-seat.session=work item/42',
      '--label',
      'herdr.space=sp1',
      '--',
      ...(process.platform === 'win32' ? [] : ['env', 'AGENT_SEAT_SESSION_ID=work item/42']),
      'claude',
      '--',
      'hi',
    ])
    // Without an id there is no session label; the space defaults to the folder's own.
    const bare = hcRunArgv(req)
    expect(bare).not.toContain('agent-seat.session=')
    expect(bare).toContain(`herdr.space=${hcSpaceId(CWD)}`)
    expect(hcSpaceId(CWD)).toMatch(/^agent-seat-[0-9a-f]{12}$/)
    expect(hcSpaceId(CWD)).toBe(hcSpaceId(`${CWD}/`))
  })

  test('the other hc commands end their options with --, so a leading dash is text', () => {
    expect(hcSendArgv('t19', '--help')).toEqual(['send', '--json', '--', 't19', '--help'])
    expect(hcReadArgv('t19')).toEqual(['read', '--lines', '200', '--', 't19'])
    expect(hcKillArgv('t19')).toEqual(['kill', '--json', '--', 't19'])
    expect(hcRmArgv('t19')).toEqual(['rm', '--json', '--', 't19'])
    expect(hcInterruptArgv('t19')).toEqual(['interrupt', '--json', '--timeout', '3', '--', 't19'])
    expect(hcConnectArgv()).toEqual(['connect'])
    expect(JSON.parse(hcListRequest())).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'terminal.list',
      params: {},
    })
    expect(hcListRequest().endsWith('\n')).toBe(true)
  })

  test('herdr-app commands take their arguments as one JSON object', () => {
    expect(herdrAppLsArgv()).toEqual(['ls'])
    expect(herdrAppDoArgv('tab.rename', { id: 'adopt:tb:t19', name: '-x' })).toEqual([
      'do',
      'tab.rename',
      '{"id":"adopt:tb:t19","name":"-x"}',
    ])
  })

  test('parseHcRunAddress reads the address', () => {
    expect(parseHcRunAddress(`${RUN_REPLY}\n`)).toBe('t19')
    expect(parseHcRunAddress('{}')).toBeNull()
    expect(parseHcRunAddress('[hc] still running as t3')).toBeNull()
  })

  test('parseHcTerminals: live, local terminals with labels, status and current folder', () => {
    const reply = listReply(
      agent({ labels: labelled('s-1') }),
      shell({ foreground: { argv: ['-zsh'], cwd: '/elsewhere', name: 'zsh', pid: 1 } }),
      record({ address: 't1c', state: 'finished', exit_code: 0 }),
      record({ address: 'vps/t3', cwd: '/srv/app' }),
      // A record with no foreground: the launch folder stands in for the current one.
      { address: 't1d', cwd: CWD, state: 'live', status: { app: 'codex', state: 'working' } },
    )
    expect(parseHcTerminals(reply)).toEqual([
      {
        address: 't19',
        cwd: CWD,
        foregroundCwd: CWD,
        pid: 75177,
        program: 'claude',
        app: 'claude-code',
        status: 'idle',
        labels: { 'agent-seat.session': 's-1' },
      },
      {
        address: 't1b',
        cwd: CWD,
        foregroundCwd: '/elsewhere',
        pid: 1,
        program: '-zsh',
        app: null,
        status: null,
        labels: {},
      },
      {
        address: 't1d',
        cwd: CWD,
        foregroundCwd: CWD,
        pid: null,
        program: null,
        app: 'codex',
        status: 'working',
        labels: {},
      },
    ])
  })

  test('parseHcTerminals: an error reply or anything else is null, not an empty list', () => {
    const error = JSON.stringify({
      error: { code: -32601, data: { kind: 'unknown_method' }, message: 'unknown method' },
      id: 1,
      jsonrpc: '2.0',
    })
    expect(parseHcTerminals(error)).toBeNull()
    expect(parseHcTerminals('')).toBeNull()
    expect(parseHcTerminals('not json')).toBeNull()
    expect(parseHcTerminals(listReply())).toEqual([])
  })

  test('hcSendReceipt: a started turn is an ack; typed without one, or never exited, is uncertain', () => {
    expect(hcSendReceipt(ok(SENT))).toEqual({ accepted: true, ack: true })
    expect(hcSendReceipt(ok(SENT_UNSEEN))).toEqual({ accepted: true, ack: false, uncertain: true })
    expect(hcSendReceipt({ ...fail(1, ''), neverExited: true, reason: 'timeout' })).toEqual({
      accepted: true,
      ack: false,
      uncertain: true,
    })
    // Exit 9 blocked, 11 finished, 3 not_found: nothing was typed.
    for (const [code, kind] of [
      [9, 'blocked'],
      [11, 'finished'],
      [3, 'not_found'],
    ] as const) {
      expect(hcSendReceipt(fail(code, hcError(kind, kind)))).toEqual({
        accepted: false,
        ack: false,
      })
    }
  })

  test('parseHerdrAppSpaces: spaces with their folder, machine and the terminals of each tab', () => {
    const spaces = parseHerdrAppSpaces(
      windowLs([
        { id: 'sp1', folder: CWD, terminals: ['t19', 't1b'] },
        { id: 'sp2', folder: '/srv/app', machine: 'vps' },
      ]),
    )
    expect(spaces).toEqual([
      {
        id: 'sp1',
        folder: CWD,
        remote: false,
        tabs: [
          { id: 'adopt:tb:t19', name: '1', terminals: ['t19'] },
          { id: 'adopt:tb:t1b', name: '1', terminals: ['t1b'] },
        ],
      },
      { id: 'sp2', folder: '/srv/app', remote: true, tabs: [] },
    ])
    expect(parseHerdrAppSpaces('{"spaces":[],"recent":[]}')).toEqual([])
    expect(parseHerdrAppSpaces('herdr-app: no Herdr window')).toBeNull()
  })
})

describe('herdr-app host: is a core running', () => {
  const home = () => mkdtempSync(join(tmpdir(), 'agent-seat-hc-'))

  test('the socket is looked for under the runtime dir, /run/user and the state dir', () => {
    const uid = process.getuid?.()
    expect(hcSocketCandidates(undefined, { HOME: '/h', XDG_RUNTIME_DIR: '/rt' })).toEqual([
      '/rt/herdr-core/default.sock',
      ...(uid === undefined ? [] : [`/run/user/${uid}/herdr-core/default.sock`]),
      '/h/.local/state/herdr-core/default/default.sock',
    ])
    expect(
      hcSocketCandidates(undefined, { HOME: '/h', XDG_STATE_HOME: '/st', HC_SESSION: 'work' })?.at(
        -1,
      ),
    ).toBe('/st/herdr-core/work/work.sock')
    // The host's own session wins over the variable.
    expect(hcSocketCandidates('mine', { HOME: '/h', HC_SESSION: 'work' })?.at(-1)).toBe(
      '/h/.local/state/herdr-core/mine/mine.sock',
    )
  })

  test('HC_SOCKET, else the config file, names the one socket', () => {
    const h = home()
    mkdirSync(join(h, '.config', 'herdr-core'), { recursive: true })
    writeFileSync(
      join(h, '.config', 'herdr-core', 'config.toml'),
      'notes = false\nsocket = "/tmp/core2.sock" # mine\n\n[machines]\nsocket = "/not/this"\n',
    )
    expect(hcSocketCandidates(undefined, { HOME: h })).toEqual(['/tmp/core2.sock'])
    expect(hcSocketCandidates(undefined, { HOME: h, HC_SOCKET: '/tmp/own.sock' })).toEqual([
      '/tmp/own.sock',
    ])
    const xdg = home()
    mkdirSync(join(xdg, 'herdr-core'), { recursive: true })
    writeFileSync(join(xdg, 'herdr-core', 'config.toml'), "socket = '/tmp/core3.sock'\n")
    expect(hcSocketCandidates(undefined, { HOME: h, XDG_CONFIG_HOME: xdg })).toEqual([
      '/tmp/core3.sock',
    ])
  })

  test('a socket path that cannot be told is null, not a guess', () => {
    // A relative path: hc resolves it its own way.
    expect(hcSocketCandidates(undefined, { HOME: '/h', HC_SOCKET: 'core.sock' })).toBeNull()
    // A setting the reader cannot follow: a home-relative path, a string with an escape.
    for (const setting of ['socket = "~/core.sock"', 'socket = "/tmp/a\\tb.sock"']) {
      const h = home()
      mkdirSync(join(h, '.config', 'herdr-core'), { recursive: true })
      writeFileSync(join(h, '.config', 'herdr-core', 'config.toml'), `${setting}\n`)
      expect(hcSocketCandidates(undefined, { HOME: h }), setting).toBeNull()
    }
  })

  test('a core is running when a candidate exists, and stopped on macOS when none does', () => {
    const h = home()
    const env = { HOME: h, XDG_STATE_HOME: join(h, 'state') }
    expect(hcCoreState('probe', env, 'darwin')).toBe('stopped')
    mkdirSync(join(h, 'state', 'herdr-core', 'probe'), { recursive: true })
    // Any file stands in for the socket: only its presence is read.
    writeFileSync(join(h, 'state', 'herdr-core', 'probe', 'probe.sock'), '')
    expect(hcCoreState('probe', env, 'darwin')).toBe('running')
    expect(hcCoreState('probe', env, 'linux')).toBe('running')
    expect(hcCoreState('other', env, 'darwin')).toBe('stopped')
  })

  test('no socket found is unknown where the path is not known for sure', () => {
    const h = home()
    // Linux paths come from the documentation only.
    expect(hcCoreState(undefined, { HOME: h }, 'linux')).toBe('unknown')
    expect(hcCoreState(undefined, { HOME: h, HC_SOCKET: 'core.sock' }, 'darwin')).toBe('unknown')
  })
})

describe('herdr-app host: without a running core', () => {
  test('every part but a launch answers "nothing there" and never runs hc', () => {
    const core = fakeCli({})
    const host = makeHerdrAppHost({
      runner: core.runner,
      appAvailable: () => false,
      coreState: () => 'stopped',
    })
    const query = { cwd: CWD, sessionId: 's-1' }
    expect(host.find!(query)).toEqual([])
    expect(host.send!({ ...query, text: 'hi' })).toEqual({ accepted: false, ack: false })
    expect(host.focus!(query)).toBe(false)
    expect(host.capture!(query)).toBeNull()
    expect(host.close!(query)).toBe(false)
    expect(host.interrupt!(query)).toBe(false)
    // No core means no terminal: a complete, empty listing.
    expect(host.list!()).toEqual({ sessions: [], complete: true })
    expect(core.calls).toEqual([])
  })

  test('a core that may run where the host did not look: nothing found, listing incomplete', () => {
    const core = fakeCli({})
    const host = makeHerdrAppHost({ runner: core.runner, coreState: () => 'unknown' })
    expect(host.find!({ cwd: CWD })).toEqual([])
    expect(host.send!({ cwd: CWD, text: 'hi' })).toEqual({ accepted: false, ack: false })
    expect(host.list!()).toEqual({ sessions: [], complete: false })
    // Still no `hc` call: it would start a core.
    expect(core.calls).toEqual([])
  })

  test('a launch runs hc, which starts the core', () => {
    const core = fakeCli({ run: ok(RUN_REPLY) })
    const host = makeHerdrAppHost({
      runner: core.runner,
      appAvailable: () => false,
      coreState: () => 'stopped',
    })
    expect(host.terminal!(req)).toBe(0)
    expect(core.argvs()).toEqual([hcRunArgv(req)])
  })
})

describe('herdr-app host: launch', () => {
  test('available is "hc is installed", whether or not a core runs', () => {
    expect(
      makeHerdrAppHost({ available: () => true, coreState: () => 'stopped' }).available(),
    ).toBe(true)
    expect(makeHerdrAppHost({ available: () => false }).available()).toBe(false)
  })

  test('no window: hc run alone, from the temp dir, and the session still opens', () => {
    const { host, core, window } = hostOn({ run: ok(RUN_REPLY) }, { ls: NO_WINDOW })
    expect(host.session!(session)).toEqual({ exitCode: 0, harnessSessionId: null })
    const run = core.calls[0]!
    expect(run.argv.slice(0, 11)).toEqual([
      'run',
      '--bg',
      '--json',
      '--no-parent',
      '--no-notify',
      '--cwd',
      CWD,
      '--label',
      'agent-seat.session=s-1',
      '--label',
      `herdr.space=${hcSpaceId(CWD)}`,
    ])
    expect(run.argv.slice(-3)).toEqual(['claude', '--', 'Review #1'])
    // Not the request's cwd: `--cwd` names the folder.
    expect(run.opts.cwd).toBe(tmpdir())
    expect(run.opts.env).toBeUndefined()
    expect(window.argvs()).toEqual([herdrAppLsArgv()])
  })

  test('herdr-app absent: the window is never asked', () => {
    const { host, window } = hostOn({ run: ok(RUN_REPLY) })
    expect(host.terminal!(req)).toBe(0)
    expect(window.calls).toEqual([])
  })

  test('an open window: the new tab is named after the title and shown', () => {
    // The window takes a moment to give the terminal its tab: absent, then listed.
    const listings = [
      windowLs([]),
      windowLs([]),
      windowLs([{ id: 'x', folder: CWD, terminals: ['t19'] }]),
    ]
    const { host, window } = hostOn(
      { run: ok(RUN_REPLY) },
      { ls: () => ok(listings.shift() ?? windowLs([])) },
    )
    expect(host.terminal!({ ...req, title: '-PR 1' })).toBe(0)
    expect(window.argvs()).toEqual([
      herdrAppLsArgv(),
      herdrAppLsArgv(),
      herdrAppLsArgv(),
      herdrAppDoArgv('tab.rename', { id: 'adopt:tb:t19', name: '-PR 1' }),
      herdrAppDoArgv('agent.focus', { terminal: 't19' }),
    ])
  })

  test('focus false names the tab and leaves the view alone', () => {
    const { host, window } = hostOn(
      { run: ok(RUN_REPLY) },
      { ls: ok(windowLs([{ id: 'x', folder: '/other', terminals: ['t19'] }])) },
    )
    host.terminal!({ ...req, focus: false })
    expect(window.argvs().map((a) => a.slice(0, 2))).toEqual([['ls'], ['ls'], ['do', 'tab.rename']])
  })

  test('the session opens in the space the window already has on the folder', () => {
    const { host, core } = hostOn(
      { run: ok(RUN_REPLY) },
      {
        ls: ok(
          windowLs([
            // A remote space on the same path is another machine's folder.
            { id: 'sp-remote', folder: CWD, machine: 'vps' },
            { id: 'sp-other', folder: '/other' },
            { id: 'sp-mine', folder: CWD },
          ]),
        ),
      },
    )
    host.terminal!(req)
    expect(core.calls[0]!.argv).toContain('herdr.space=sp-mine')
  })

  test('a tab that never appears is not waited on forever, and the launch still succeeds', () => {
    const { host, window } = hostOn({ run: ok(RUN_REPLY) }, { ls: ok(windowLs([])) })
    expect(host.terminal!(req)).toBe(0)
    // One look for the space, then eight for the tab; nothing named or shown.
    expect(window.argvs()).toEqual(Array.from({ length: 9 }, () => herdrAppLsArgv()))
  })

  test("a failed launch throws with hc's own error", () => {
    const spawnFailed = hcError('spawn_failed', 'cannot start "claude": No such file or directory')
    const { host } = hostOn({ run: fail(1, spawnFailed) })
    expect(() => host.terminal!(req)).toThrow(/hc run failed: .*cannot start/)
    const noAddress = hostOn({ run: ok('{}') })
    expect(() => noAddress.host.terminal!(req)).toThrow('hc run returned no address: {}')
  })

  test('a named core is selected with HC_SESSION on every hc call', () => {
    const core = fakeCli({ run: ok(RUN_REPLY), connect: ok(listReply()) })
    const host = makeHerdrAppHost({
      runner: core.runner,
      appAvailable: () => false,
      coreState: () => 'running',
      session: 'work',
    })
    host.terminal!(req)
    host.find!({ cwd: CWD })
    expect(core.calls.map((c) => c.opts.env)).toEqual([
      { HC_SESSION: 'work' },
      { HC_SESSION: 'work' },
    ])
  })
})

describe('herdr-app host: find and list', () => {
  test('the terminals are read through hc connect, one request on stdin', () => {
    const { host, core } = hostOn({ connect: ok(listReply(agent())) })
    host.find!({ cwd: CWD })
    expect(core.calls).toHaveLength(1)
    expect(core.calls[0]!.argv).toEqual(hcConnectArgv())
    expect(core.calls[0]!.opts.input).toBe(hcListRequest())
  })

  test('by cwd: the launch folder or the current folder, a reporting terminal first', () => {
    const { host } = hostOn({
      connect: ok(
        listReply(
          shell(),
          agent(),
          record({ address: 't2', cwd: '/other', foreground: { argv: ['codex'], cwd: CWD } }),
          record({ address: 't3', cwd: '/other', foreground: { argv: ['vim'], cwd: '/other' } }),
        ),
      ),
    })
    expect(host.find!({ cwd: CWD })).toEqual([
      {
        cwd: CWD,
        harness: 'claude',
        alive: true,
        lastOutputAt: null,
        handle: 't19',
        sessionId: null,
        title: null,
        pid: 75177,
      },
      // Newest first among those that report nothing: a codex that has not reported yet is
      // still recognised by its program, a shell is not alive.
      {
        cwd: CWD,
        harness: 'codex',
        alive: true,
        lastOutputAt: null,
        handle: 't2',
        sessionId: null,
        title: null,
        pid: null,
      },
      {
        cwd: CWD,
        harness: null,
        alive: false,
        lastOutputAt: null,
        handle: 't1b',
        sessionId: null,
        title: null,
        pid: 78432,
      },
    ])
  })

  test('by session id: the labelled terminal, wherever it is; the newest of several', () => {
    const { host } = hostOn({
      connect: ok(
        listReply(
          agent({ labels: labelled('s-1'), cwd: '/moved' }),
          agent({ address: 't2', labels: labelled('s-2') }),
          agent({ address: 't3', labels: labelled('s-1'), cwd: '/moved' }),
        ),
      ),
    })
    expect(host.find!({ cwd: CWD, sessionId: 's-1' }).map((s) => [s.handle, s.sessionId])).toEqual([
      ['t3', 's-1'],
      ['t19', 's-1'],
    ])
  })

  test('an id no terminal carries falls back to the cwd, never to another session’s terminal', () => {
    const { host } = hostOn({
      connect: ok(listReply(agent({ labels: labelled('s-2') }), agent({ address: 't2' }))),
    })
    expect(host.find!({ cwd: CWD, sessionId: 's-1' }).map((s) => s.handle)).toEqual(['t2'])
  })

  test('list: every live terminal with its launch folder and session id', () => {
    const { host } = hostOn({
      connect: ok(
        listReply(
          agent({ labels: labelled('s-1') }),
          shell({ cwd: '/other' }),
          record({ address: 'vps/t3' }),
        ),
      ),
    })
    expect(host.list!()).toEqual({
      complete: true,
      sessions: [
        {
          cwd: '/other',
          harness: null,
          alive: false,
          lastOutputAt: null,
          handle: 't1b',
          sessionId: null,
          title: null,
          pid: 78432,
        },
        {
          cwd: CWD,
          harness: 'claude',
          alive: true,
          lastOutputAt: null,
          handle: 't19',
          sessionId: 's-1',
          title: null,
          pid: 75177,
        },
      ],
    })
  })

  test('list: a core that does not answer is incomplete, and find is empty', () => {
    for (const reply of [fail(1, 'boom'), ok('not json')]) {
      const { host } = hostOn({ connect: reply })
      expect(host.list!()).toEqual({ sessions: [], complete: false })
      expect(host.find!({ cwd: CWD })).toEqual([])
    }
    const throws: CommandRunner = {
      run() {
        throw new Error('spawn failed')
      },
    }
    const host = makeHerdrAppHost({ runner: throws, coreState: () => 'running' })
    expect(host.list!()).toEqual({ sessions: [], complete: false })
  })
})

describe('herdr-app host: send', () => {
  const sendReq = { cwd: CWD, text: 'feedback: fix it' }

  test('to the one reporting terminal at the cwd; hc confirms the turn started', () => {
    const { host, core } = hostOn({ connect: ok(listReply(shell(), agent())), send: ok(SENT) })
    expect(host.acksSend).toBe(true)
    expect(host.send!(sendReq)).toEqual({ accepted: true, ack: true })
    expect(core.argvs()[1]).toEqual(hcSendArgv('t19', 'feedback: fix it'))
    // hc holds a send while a person has a draft in the terminal, up to a minute.
    expect(core.calls[1]!.opts.timeoutMs).toBe(75_000)
  })

  test('a terminal that reports no status never receives text, bound or not', () => {
    // A shell would run the text; claude at its folder-trust dialog would take the Enter.
    const trustDialog = record({ labels: labelled('s-1') })
    for (const [list, query] of [
      [listReply(shell()), sendReq],
      [listReply(trustDialog), { ...sendReq, sessionId: 's-1' }],
    ] as const) {
      const { host, core } = hostOn({ connect: ok(list) })
      expect(host.send!(query)).toEqual({ accepted: false, ack: false })
      expect(core.argvs()).toEqual([hcConnectArgv()])
    }
  })

  test('several agents at the cwd: no pick, unless the harness narrows it to one', () => {
    const two = listReply(
      agent(),
      agent({ address: 't2', status: { app: 'codex', state: 'idle' } }),
    )
    const none = hostOn({ connect: ok(two), send: ok(SENT) })
    expect(none.host.send!(sendReq)).toEqual({ accepted: false, ack: false })
    const one = hostOn({ connect: ok(two), send: ok(SENT) })
    expect(one.host.send!({ ...sendReq, harness: 'codex' })).toEqual({ accepted: true, ack: true })
    expect(one.core.argvs()[1]).toEqual(hcSendArgv('t2', 'feedback: fix it'))
  })

  test('a session id reaches its own terminal among several at the cwd', () => {
    const { host, core } = hostOn({
      connect: ok(listReply(agent({ labels: labelled('s-1') }), agent({ address: 't2' }))),
      send: ok(SENT),
    })
    expect(host.send!({ ...sendReq, sessionId: 's-1' })).toEqual({ accepted: true, ack: true })
    expect(core.argvs()[1]?.[3]).toBe('t19')
  })

  test('blocked (a person is needed) types nothing; a call that never exits is uncertain', () => {
    const blocked = hostOn({
      connect: ok(listReply(agent({ status: { app: 'claude-code', state: 'blocked' } }))),
      send: fail(9, hcError('blocked', 't19 is blocked')),
    })
    expect(blocked.host.send!(sendReq)).toEqual({ accepted: false, ack: false })
    const hung = hostOn({
      connect: ok(listReply(agent())),
      send: { ...fail(1, ''), neverExited: true, reason: 'timeout' },
    })
    expect(hung.host.send!(sendReq)).toEqual({ accepted: true, ack: false, uncertain: true })
  })

  test('a runner that cannot pass the text is "not accepted", never a throw', () => {
    const runner: CommandRunner = {
      run(argv) {
        if (argv[0] === 'send') throw new TypeError('NUL byte in argv')
        return ok(listReply(agent()))
      },
    }
    const host = makeHerdrAppHost({ runner, coreState: () => 'running' })
    expect(host.send!({ cwd: CWD, text: 'a\0b' })).toEqual({ accepted: false, ack: false })
  })
})

describe('herdr-app host: focus and capture', () => {
  test('focus asks the window to show the terminal', () => {
    const { host, window } = hostOn(
      { connect: ok(listReply(agent())) },
      { 'do agent.focus': ok('{\n  "ok": true\n}') },
    )
    expect(host.focus!({ cwd: CWD })).toBe(true)
    expect(window.argvs()).toEqual([herdrAppDoArgv('agent.focus', { terminal: 't19' })])
  })

  test('no window, a terminal the window does not know, or no herdr-app: false', () => {
    const noWindow = hostOn({ connect: ok(listReply(agent())) }, { 'do agent.focus': NO_WINDOW })
    expect(noWindow.host.focus!({ cwd: CWD })).toBe(false)
    const unknown = hostOn(
      { connect: ok(listReply(agent())) },
      {
        'do agent.focus': {
          exitCode: 1,
          stdout: '{"error":"no running terminal \\"t19\\""}',
          stderr: '',
        },
      },
    )
    expect(unknown.host.focus!({ cwd: CWD })).toBe(false)
    const absent = hostOn({ connect: ok(listReply(agent())) })
    expect(absent.host.focus!({ cwd: CWD })).toBe(false)
    expect(absent.window.calls).toEqual([])
    const nothing = hostOn({ connect: ok(listReply()) }, {})
    expect(nothing.host.focus!({ cwd: CWD })).toBe(false)
  })

  test('capture reads the screen and history; a failed read is null', () => {
    const { host, core } = hostOn({ connect: ok(listReply(agent())), read: ok('screen\n') })
    expect(host.capture!({ cwd: CWD })).toBe('screen\n')
    expect(core.argvs()[1]).toEqual(hcReadArgv('t19'))
    const gone = hostOn({
      connect: ok(listReply(agent())),
      read: fail(3, hcError('not_found', 'no terminal "t19"')),
    })
    expect(gone.host.capture!({ cwd: CWD })).toBeNull()
  })
})

describe('herdr-app host: close and interrupt', () => {
  test('close kills the session’s terminal, then removes its finished record', () => {
    const { host, core } = hostOn({
      connect: ok(listReply(agent({ labels: labelled('s-1') }), agent({ address: 't2' }))),
    })
    expect(host.close!({ cwd: CWD, sessionId: 's-1' })).toBe(true)
    expect(core.argvs().slice(1)).toEqual([hcKillArgv('t19'), hcRmArgv('t19')])
  })

  test('close with a session id never falls back to the cwd', () => {
    const { host, core } = hostOn({ connect: ok(listReply(agent())) })
    expect(host.close!({ cwd: CWD, sessionId: 's-1' })).toBe(false)
    expect(core.argvs()).toEqual([hcConnectArgv()])
  })

  test('close without an id: only the one reporting terminal at the cwd', () => {
    const one = hostOn({ connect: ok(listReply(shell(), agent())) })
    expect(one.host.close!({ cwd: CWD })).toBe(true)
    expect(one.core.argvs()[1]).toEqual(hcKillArgv('t19'))
    const several = hostOn({ connect: ok(listReply(agent(), agent({ address: 't2' }))) })
    expect(several.host.close!({ cwd: CWD })).toBe(false)
    const shellOnly = hostOn({ connect: ok(listReply(shell())) })
    expect(shellOnly.host.close!({ cwd: CWD })).toBe(false)
  })

  test('a failed kill is false and nothing is removed; a failed remove is still a close', () => {
    const failed = hostOn({
      connect: ok(listReply(agent())),
      kill: fail(3, hcError('not_found', 'no terminal "t19"')),
    })
    expect(failed.host.close!({ cwd: CWD })).toBe(false)
    expect(failed.core.argvs().map((a) => a[0])).toEqual(['connect', 'kill'])
    const runner: CommandRunner = {
      run(argv) {
        if (argv[0] === 'rm') throw new Error('spawn failed')
        return argv[0] === 'connect' ? ok(listReply(agent())) : ok()
      },
    }
    expect(makeHerdrAppHost({ runner, coreState: () => 'running' }).close!({ cwd: CWD })).toBe(true)
  })

  test('interrupt presses the stop key of a reporting terminal', () => {
    const { host, core } = hostOn({
      connect: ok(listReply(agent({ labels: labelled('s-1') }))),
      interrupt: ok('{"key":"esc","outcome":"still_working"}'),
    })
    expect(host.interrupt!({ cwd: CWD, sessionId: 's-1' })).toBe(true)
    expect(core.argvs()[1]).toEqual(hcInterruptArgv('t19'))
  })

  test('interrupt leaves a program that reports no status alone: its stop key is Ctrl+C', () => {
    const { host, core } = hostOn({ connect: ok(listReply(record({ labels: labelled('s-1') }))) })
    expect(host.interrupt!({ cwd: CWD, sessionId: 's-1' })).toBe(false)
    expect(core.argvs()).toEqual([hcConnectArgv()])
  })
})
