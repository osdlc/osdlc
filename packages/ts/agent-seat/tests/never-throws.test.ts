/**
 * The parts the contract says never throw, over a runner that throws and in a process whose own
 * folder was removed. A real runner throws on a NUL byte in an argument or the working folder.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import type { CommandRunner } from '@osdlc/command-seam'
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest'

import { onPath, type Host, type HostName } from '../src/contract.ts'
import { harnessAvailable, harnessNativeSend } from '../src/harness.ts'
import { makeCmuxHost } from '../src/hosts/cmux.ts'
import { makeHerdrAppHost } from '../src/hosts/herdr-app.ts'
import { makeHerdrHost } from '../src/hosts/herdr.ts'
import { JETBRAINS_PROTOCOL, makeJetbrainsHost } from '../src/hosts/jetbrains.ts'
import { makeOrcaHost } from '../src/hosts/orca.ts'
import { makeOttyHost } from '../src/hosts/otty.ts'
import { makeTmuxHost } from '../src/hosts/tmux.ts'
import { subprocessTransport, type VscodeWindow } from '../src/hosts/vscode-client.ts'
import { makeVscodeHost } from '../src/hosts/vscode.ts'
import { makeWeztermHost } from '../src/hosts/wezterm.ts'
import { anyCwd, pidAlive, tempCwd } from '../src/util.ts'

const root = mkdtempSync(join(tmpdir(), 'agent-seat-parts-'))
afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

const window: VscodeWindow = {
  pid: process.pid,
  app: 'code',
  endpoint: '/no/socket',
  token: 't',
  folders: ['/'],
  startedAt: '',
}

/** A runtime directory with one JetBrains IDE registered in it. */
function runtimeWithIde(): string {
  const runtimeDir = mkdtempSync(join(root, 'run-'))
  const dir = join(runtimeDir, 'hosts', 'jetbrains')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const entry = { pid: process.pid, port: 1, token: 't', protocol: JETBRAINS_PROTOCOL }
  writeFileSync(join(dir, '1.json'), JSON.stringify(entry), { mode: 0o600 })
  return runtimeDir
}

/** The hosts with a part that must not throw, each built new: the JetBrains host remembers which IDEs answered. */
const HOSTS: Partial<Record<HostName, (runner: CommandRunner) => Host>> = {
  tmux: (runner) => makeTmuxHost({ runner, inside: () => true }),
  wezterm: (runner) => makeWeztermHost({ runner, runtimeDir: root }),
  cmux: (runner) => makeCmuxHost({ runner, binary: 'cmux' }),
  herdr: (runner) => makeHerdrHost({ runner, runtimeDir: root }),
  'herdr-app': (runner) =>
    makeHerdrAppHost({
      runner,
      appRunner: runner,
      coreState: () => 'running',
      appAvailable: () => true,
    }),
  orca: (runner) => makeOrcaHost({ runner, binary: 'orca', runtimeDir: root }),
  otty: (runner) => makeOttyHost({ runner }),
  vscode: (runner) =>
    makeVscodeHost({
      runtimeDir: root,
      windows: () => [window],
      transport: subprocessTransport(runner),
    }),
  jetbrains: (runner) => makeJetbrainsHost({ runner, runtimeDir: runtimeWithIde() }),
}

type Query = { cwd: string; sessionId?: string }

/** Each part, and what it answers when nothing worked. */
const PARTS = {
  send: [(h: Host, q: Query) => h.send!({ ...q, text: 'hi' }), { accepted: false, ack: false }],
  find: [(h: Host, q: Query) => h.find!(q), []],
  list: [(h: Host) => h.list!(), { sessions: [], complete: false }],
  focus: [(h: Host, q: Query) => h.focus!(q), false],
  focusResult: [(h: Host, q: Query) => h.focusResult!(q).ok, false],
  canFocus: [(h: Host, q: Query) => h.canFocus!(q).ok, false],
  capture: [(h: Host, q: Query) => h.capture!(q), null],
  close: [(h: Host, q: Query) => h.close!(q), false],
  interrupt: [(h: Host, q: Query) => h.interrupt!(q), false],
  retitle: [(h: Host, q: Query) => h.retitle!(q, 'step 2'), false],
  progress: [(h: Host, q: Query) => h.progress!(q, { fraction: 0.5 }), false],
} as const

describe('a runner that throws', () => {
  for (const [name, make] of Object.entries(HOSTS)) {
    test(`${name}: every part reports a failure of its own`, () => {
      let calls = 0
      const throwing: CommandRunner = {
        run: () => {
          calls += 1
          throw new Error('the runner threw')
        },
      }
      for (const [part, [call, failed]] of Object.entries(PARTS)) {
        if (make(throwing)[part as keyof typeof PARTS] === undefined) continue
        calls = 0
        expect(call(make(throwing), { cwd: root }), part).toEqual(failed)
        expect(calls, `${part} asked the app`).toBeGreaterThan(0)
        // With an id nothing is bound to, some parts stop before they ask.
        expect(call(make(throwing), { cwd: root, sessionId: 's-1' }), part).toEqual(failed)
      }
    })
  }

  test.each([
    ['no reply', undefined],
    ['a reply with no result', { ok: true }],
  ])('vscode: a transport that gives %s', (_what, reply) => {
    const host = makeVscodeHost({
      runtimeDir: root,
      windows: () => [window],
      transport: () => reply as never,
    })
    const query = { cwd: '/w' }
    expect(host.send!({ ...query, text: 'hi' })).toEqual({ accepted: false, ack: false })
    expect(host.find!(query)).toEqual([])
    expect(host.list!()).toEqual({ sessions: [], complete: false })
    expect(host.focusResult!(query).ok).toBe(false)
    expect(host.canFocus!(query).ok).toBe(false)
    expect(host.close!(query)).toBe(false)
  })

  test('a native send that throws is not accepted', () => {
    const runner: CommandRunner = {
      run: () => {
        throw new Error('the runner threw')
      },
    }
    expect(harnessNativeSend('codex', 'id', 'hi', { runner })).toEqual({
      accepted: false,
      ack: false,
    })
  })

  test('vscode: a transport that throws is a window that did not answer', () => {
    const host = makeVscodeHost({
      runtimeDir: root,
      windows: () => [window],
      transport: () => {
        throw new Error('the transport threw')
      },
    })
    expect(host.available()).toBe(false)
    expect(host.focusResult!({ cwd: '/w' })).toMatchObject({
      error: { kind: 'host-unavailable', detail: 'the transport threw' },
    })
    expect(() => host.terminal!({ cwd: '/w', argv: ['x'], title: 't' })).toThrow(
      'the transport threw',
    )
  })
})

describe('tmux: a call that throws once the session was found', () => {
  /** A tmux on which every session exists and the calls named in `broken` throw; `verbs` records them all. */
  function tmuxWith(broken: string[]): { host: Host; verbs: string[] } {
    const verbs: string[] = []
    const runner: CommandRunner = {
      run: ([verb = '']) => {
        verbs.push(verb)
        if (broken.includes(verb)) throw new Error('the runner threw')
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }
    return { host: makeTmuxHost({ runner }), verbs }
  }
  const refused = { accepted: false, ack: false }
  // The text is in the pane.
  const uncertain = { accepted: true, ack: false, uncertain: true }
  const message = { cwd: '/w', text: 'hi' }

  test.each([
    [['load-buffer'], refused, ['has-session', 'load-buffer']],
    [['paste-buffer'], refused, ['has-session', 'load-buffer', 'paste-buffer', 'delete-buffer']],
    [
      ['paste-buffer', 'delete-buffer'],
      refused,
      ['has-session', 'load-buffer', 'paste-buffer', 'delete-buffer'],
    ],
    [['send-keys'], uncertain, ['has-session', 'load-buffer', 'paste-buffer', 'send-keys']],
  ])('send answers when %j throws', (broken, receipt, called) => {
    const { host, verbs } = tmuxWith(broken)
    expect(host.send!(message)).toEqual(receipt)
    expect(verbs).toEqual(called)
  })

  test('close, interrupt and capture report it', () => {
    const { host, verbs } = tmuxWith(['kill-session', 'send-keys', 'capture-pane'])
    expect(host.close!({ cwd: '/w' })).toBe(false)
    expect(host.interrupt!({ cwd: '/w' })).toBe(false)
    expect(host.capture!({ cwd: '/w' })).toBeNull()
    expect(verbs.filter((v) => v !== 'has-session')).toEqual([
      'kill-session',
      'send-keys',
      'capture-pane',
    ])
  })
})

test('with the real runner, which refuses a NUL byte in cwd before it starts anything', () => {
  // orca gets the cwd as an argument, tmux only as the folder it runs in. Node stands in for orca.
  const orca = makeOrcaHost({ binary: process.execPath, runtimeDir: root })
  const tmux = makeTmuxHost({})
  const query = { cwd: '/a\0b' }
  for (const host of [orca, tmux]) {
    expect(host.send!({ ...query, text: 'hi' })).toEqual({ accepted: false, ack: false })
    expect(host.find!(query)).toEqual([])
    expect(host.close!(query)).toBe(false)
    expect(host.interrupt!(query)).toBe(false)
  }
  expect(tmux.capture!(query)).toBeNull()
})

describe("the process's own folder was removed", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  const removed = join(root, 'removed')
  const enoent = (): string => {
    throw Object.assign(new Error('ENOENT: no such file or directory, uv_cwd'), { code: 'ENOENT' })
  }

  test('anyCwd is the own folder while it exists, else the temp directory', () => {
    expect(anyCwd()).toBe(process.cwd())
    const cwd = vi.spyOn(process, 'cwd').mockImplementation(enoent)
    expect(anyCwd()).toBe(tmpdir())
    // Node keeps the folder it read first, also once it is gone.
    cwd.mockReturnValue(removed)
    expect(anyCwd()).toBe(tmpdir())
  })

  test.skipIf(process.platform === 'win32')(
    'tempCwd is the temp directory while it can be entered, else /',
    () => {
      expect(tempCwd()).toBe(tmpdir())
      const file = join(root, 'not-a-folder')
      writeFileSync(file, '', { mode: 0o755 })
      const list = (): Array<string | undefined> => {
        const cwds: Array<string | undefined> = []
        const runner: CommandRunner = {
          run: (_argv, opts) => {
            cwds.push(opts.cwd)
            return { exitCode: 0, stdout: '', stderr: '' }
          },
        }
        for (const make of [HOSTS.tmux!, HOSTS.orca!, HOSTS['herdr-app']!, HOSTS.herdr!]) {
          make(runner).list!()
        }
        expect(cwds.length).toBeGreaterThan(3)
        return [...new Set(cwds)]
      }
      expect(list()).toEqual([tmpdir()])
      for (const gone of [removed, file]) {
        vi.stubEnv('TMPDIR', gone)
        expect(tempCwd()).toBe('/')
        expect(list()).toEqual(['/'])
      }
    },
  )

  test.each([
    ['process.cwd() throws', enoent],
    ['process.cwd() gives the removed folder', () => removed],
  ])('jetbrains and a native send give their runner a folder that exists: %s', (_how, cwd) => {
    const cwds: Array<string | undefined> = []
    const runner: CommandRunner = {
      run: (_argv, opts) => {
        cwds.push(opts.cwd)
        const reply = {
          protocol: JETBRAINS_PROTOCOL,
          pid: process.pid,
          projects: ['/w'],
          accepted: true,
          terminals: [{ id: 't1', cwd: '/w', alive: true }],
        }
        return { exitCode: 0, stdout: `${JSON.stringify(reply)}\n200`, stderr: '' }
      },
    }
    const host = makeJetbrainsHost({ runner, runtimeDir: runtimeWithIde() })
    vi.spyOn(process, 'cwd').mockImplementation(cwd)
    expect(host.send!({ cwd: '/w', text: 'hi' })).toEqual({ accepted: true, ack: false })
    expect(host.find!({ cwd: '/w' })).toMatchObject([{ handle: 't1' }])
    expect(harnessNativeSend('codex', 'id', 'hi', { runner })).toEqual({
      accepted: true,
      ack: false,
    })
    // The ping, the send, the list and the native send.
    expect(cwds).toEqual(Array(4).fill(tmpdir()))
  })

  test.each(['', 'sub'])('a cwd of %j, which names no folder then, finds nothing', (cwd) => {
    const pane = { pane_id: 'p', tab_id: 't', workspace_id: 'w', cwd: tmpdir(), agent: 'claude' }
    const reply = {
      result: { panes: [pane, { ...pane, cwd: join(tmpdir(), 'sub') }] },
      workspaces: [{ ref: 'w', cwd: join(tmpdir(), cwd) }],
      protocol: JETBRAINS_PROTOCOL,
      pid: process.pid,
      projects: ['/', tmpdir()],
      accepted: true,
      terminals: [{ id: 't1', cwd: '/w', alive: true }],
    }
    const runner: CommandRunner = {
      run: (argv) => ({
        exitCode: 0,
        stdout: JSON.stringify(reply) + (argv[0] === '-q' ? '\n200' : ''),
        stderr: '',
      }),
    }
    const vscode = makeVscodeHost({
      runtimeDir: root,
      windows: () => [window],
      transport: () => ({ ok: true, result: { ...reply, closed: true } }),
    })
    const hosts = [
      HOSTS.herdr!(runner),
      HOSTS.cmux!(runner),
      makeJetbrainsHost({ runner, runtimeDir: runtimeWithIde() }),
      vscode,
    ]
    vi.spyOn(process, 'cwd').mockImplementation(enoent)
    for (const host of hosts) {
      for (const [part, [call, failed]] of Object.entries(PARTS)) {
        if (part === 'list' || host[part as keyof typeof PARTS] === undefined) continue
        expect(call(host, { cwd }), `${host.name} ${part}`).toEqual(failed)
      }
    }
  })

  test('a binary is still looked up on PATH', () => {
    vi.stubEnv('PATH', dirname(process.execPath))
    vi.spyOn(process, 'cwd').mockImplementation(enoent)
    expect(onPath(basename(process.execPath))).toBe(true)
    expect(harnessAvailable('claude', process.execPath)).toBe(true)
    expect(onPath('agent-seat-no-such-binary')).toBe(false)
    expect(() => makeTmuxHost({}).available()).not.toThrow()
  })
})

test('pidAlive: a number that names a process group is not a running process', () => {
  expect(pidAlive(process.pid)).toBe(true)
  expect(pidAlive(0)).toBe(false)
  expect(pidAlive(-1)).toBe(false)
})
