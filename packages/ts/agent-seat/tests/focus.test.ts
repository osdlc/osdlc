/**
 * `focusResult` and `canFocus` on each host, and `tryFocus` / `checkFocus` on any host: why a
 * session was not brought forward, and that asking moves nothing on screen.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import type { CommandResult, CommandRunner } from '@osdlc/command-seam'

import {
  checkFocus,
  focusFailure,
  focusParts,
  notFocused,
  tryFocus,
  type FocusFailure,
  type FocusFailureKind,
  type Host,
} from '../src/contract.ts'
import { cmuxFocusArgv, makeCmuxHost } from '../src/hosts/cmux.ts'
import { herdrAppDoArgv, herdrAppLsArgv, makeHerdrAppHost } from '../src/hosts/herdr-app.ts'
import { herdrTabFocusArgv, herdrWorkspaceFocusArgv, makeHerdrHost } from '../src/hosts/herdr.ts'
import { makeJetbrainsHost } from '../src/hosts/jetbrains.ts'
import { rememberSessionPane } from '../src/hosts/session-panes.ts'
import { makeOrcaHost, orcaSwitchArgv } from '../src/hosts/orca.ts'
import { makeOttyHost, ottyFocusArgv, ottyTag } from '../src/hosts/otty.ts'
import { terminalHost } from '../src/hosts/terminal.ts'
import {
  makeTmuxHost,
  tmuxSessionName,
  tmuxLivePaneArgv,
  tmuxSwitchClientArgv,
  tmuxPaneArgv,
} from '../src/hosts/tmux.ts'
import { makeVscodeHost } from '../src/hosts/vscode.ts'
import type { VscodeTransport, VscodeWindow } from '../src/hosts/vscode-client.ts'
import { makeWeztermHost, weztermActivateArgv } from '../src/hosts/wezterm.ts'

const ok = (stdout = ''): CommandResult => ({ exitCode: 0, stdout, stderr: '' })
const fail = (stderr = 'boom', exitCode = 1): CommandResult => ({ exitCode, stdout: '', stderr })
const timedOut: CommandResult = {
  exitCode: 1,
  stdout: '',
  stderr: '',
  neverExited: true,
  reason: 'timeout',
}
const reg = (name: string) => mkdtempSync(join(tmpdir(), `agent-seat-focus-${name}-`))
const query = { cwd: '/w' }

/** A failed result of this kind, with these fields of the failure pinned. */
const no = (kind: FocusFailureKind, more: Partial<FocusFailure> = {}) => ({
  ok: false,
  error: expect.objectContaining({ kind, ...more }),
})
/** The host answered and shows nothing at the folder. */
const notFound = (cwd = '/w') => ({
  ok: false,
  error: { kind: 'not-found', message: `No session is open at ${cwd}.` },
})

/** A runner that answers by the first argv word that has a reply; everything else succeeds. */
function cli(replies: Record<string, CommandResult>): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = []
  const runner: CommandRunner = {
    run(argv) {
      calls.push([...argv])
      const key = Object.keys(replies).find((k) => argv.join(' ').includes(k))
      return key === undefined ? ok() : replies[key]!
    },
  }
  return { runner, calls }
}

describe('on any host', () => {
  const base = { name: 'tmux', platforms: 'all', available: () => true } as const

  test('a host with no focus part is unsupported, for both', () => {
    const expected = {
      ok: false,
      error: { kind: 'unsupported', message: "host 'terminal' cannot bring a session forward" },
    }
    expect(tryFocus(terminalHost, query)).toEqual(expected)
    expect(checkFocus(terminalHost, query)).toEqual(expected)
  })

  test('a host with only the boolean focus: find tells not-found from failed', () => {
    const calls: string[] = []
    const host: Host = {
      ...base,
      focus: () => (calls.push('focus'), false),
      find: () => (calls.push('find'), []),
    }
    // The same reason from both: the host shows no such session.
    expect(tryFocus(host, query)).toEqual(notFound())
    expect(checkFocus(host, query)).toEqual(notFound())
    // The check never called focus.
    expect(calls).toEqual(['focus', 'find', 'find'])

    const shown: Host = {
      ...base,
      focus: () => false,
      find: () => [{ cwd: '/w', harness: null, alive: true, lastOutputAt: null, handle: 'h' }],
    }
    expect(tryFocus(shown, query)).toEqual(no('failed'))
    expect(checkFocus(shown, query)).toEqual({ ok: true })
    expect(tryFocus({ ...base, focus: () => true }, query)).toEqual({ ok: true })
    // Nothing to ask: the host is taken at its word.
    expect(checkFocus({ ...base, focus: () => true }, query)).toEqual({ ok: true })
    expect(tryFocus({ ...base, focus: () => false }, query)).toEqual(no('failed'))
  })

  test('focusParts: one function gives focus, focusResult and canFocus, and never throws', () => {
    const seen: boolean[] = []
    const parts = focusParts((_query, act) => {
      seen.push(act)
      return act ? notFocused('failed', 'no') : { ok: true, value: undefined }
    })
    const host: Host = { ...base, ...parts }
    expect(host.focus!(query)).toBe(false)
    expect(host.focusResult!(query)).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'no' },
    })
    expect(host.canFocus!(query)).toEqual({ ok: true })
    expect(seen).toEqual([true, true, false])
    const throwing: Host = {
      ...base,
      ...focusParts(() => {
        throw new Error('spawn ENOENT')
      }),
    }
    expect(throwing.focus!(query)).toBe(false)
    expect(throwing.canFocus!(query)).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'spawn ENOENT' },
    })
    // The function is called on the host it is a part of.
    const self: Host = {
      ...base,
      ...focusParts(function () {
        return this === self ? { ok: true, value: undefined } : notFocused('failed', 'not the host')
      }),
    }
    expect(tryFocus(self, query)).toEqual({ ok: true })
    // An empty detail or a missing hint is left out.
    expect(notFocused('not-found', 'gone', { detail: '' })).toEqual({
      ok: false,
      error: { kind: 'not-found', message: 'gone' },
    })
    expect(notFocused('failed', 'no', { hint: 'retry', detail: 'raw' }).error).toEqual({
      kind: 'failed',
      message: 'no',
      hint: 'retry',
      detail: 'raw',
    })
  })

  test('a host that replaces focus is not answered by the parts it was copied from', () => {
    const built: Host = { ...base, ...focusParts(() => notFocused('failed', 'the original')) }
    expect(tryFocus(built, query)).toEqual(no('failed', { message: 'the original' }))
    const calls: string[] = []
    const derived: Host = { ...built, focus: () => (calls.push('mine'), true) }
    expect(tryFocus(derived, query)).toEqual({ ok: true })
    expect(calls).toEqual(['mine'])
    // The check has nothing of the derived host's to ask, and does not ask the original.
    expect(checkFocus(derived, query)).toEqual({ ok: true })
    // Replacing a reason-giving part itself is honoured.
    const own: Host = { ...built, focusResult: () => notFocused('unsupported', 'mine') }
    expect(tryFocus(own, query)).toEqual(no('unsupported', { message: 'mine' }))
  })

  test('the reason comes from how the host command failed, the same for every host', () => {
    const kind = (res: CommandResult, onExit: 'host-unavailable' | 'failed') =>
      focusFailure('otty', ['pane', 'list'], res, onExit)?.error.kind
    expect(focusFailure('otty', [], ok(), 'failed')).toBeNull()
    // A command that ran and exited nonzero: the caller says what that means for this call.
    expect(kind(fail(), 'host-unavailable')).toBe('host-unavailable')
    expect(kind(fail(), 'failed')).toBe('failed')
    // Ended by a signal, or any failure with no exit code: a lookup that failed says nothing
    // about the session, so it is never `failed` there.
    const killed: CommandResult = { ...timedOut, reason: 'signal' }
    expect(kind(killed, 'host-unavailable')).toBe('host-unavailable')
    expect(kind(killed, 'failed')).toBe('failed')
    // Not installed, or no answer in time: the host is unavailable, whichever call met it.
    const spawn = (error: string): CommandResult => ({
      exitCode: 1,
      stdout: '',
      stderr: '',
      neverExited: true,
      reason: 'spawn',
      error,
    })
    expect(kind(spawn('spawn otty ENOENT'), 'failed')).toBe('host-unavailable')
    expect(kind(timedOut, 'failed')).toBe('host-unavailable')
    // The folder asked about is gone: no session is there.
    const gone = spawn('spawn otty ENOENT: cwd "/gone" does not exist')
    expect(focusFailure('otty', [], gone, 'host-unavailable')?.error.kind).toBe('not-found')
    // The message is the host's own: the first line it printed, or its JSON error's message.
    expect(focusFailure('otty', [], fail('no window\nusage: …'), 'failed')?.error).toEqual({
      kind: 'failed',
      message: 'no window',
      detail: 'no window\nusage: …',
    })
    const envelope = fail(
      JSON.stringify({
        error: { code: 'server_not_running', message: 'no herdr server is running' },
      }),
    )
    expect(focusFailure('herdr', [], envelope, 'host-unavailable')?.error.message).toBe(
      'no herdr server is running',
    )
  })
})

describe('a lookup whose runner throws is host-unavailable, as find reports nothing', () => {
  const runner: CommandRunner = {
    run: () => {
      throw new Error('spawn EAGAIN')
    },
  }
  test.each([
    makeCmuxHost({ binary: 'cmux', runner }),
    makeTmuxHost({ runner, inside: () => true }),
    makeOrcaHost({ binary: 'orca', runner, registryDir: reg('orca') }),
  ])('$name', (host) => {
    for (const target of [query, { ...query, sessionId: 's-1' }]) {
      expect(host.find!(target)).toEqual([])
      const expected = no('host-unavailable', { message: 'spawn EAGAIN' })
      expect(host.canFocus!(target)).toEqual(expected)
      expect(host.focusResult!(target)).toEqual(expected)
    }
  })
})

describe('tmux', () => {
  const name = tmuxSessionName('/w')

  test('outside tmux: unsupported, and tmux is not run', () => {
    const { runner, calls } = cli({})
    const host = makeTmuxHost({ runner, inside: () => false })
    const expected = {
      ok: false,
      error: {
        kind: 'unsupported',
        message: 'Only a program inside tmux can switch to a session.',
      },
    }
    expect(host.focusResult!(query)).toEqual(expected)
    expect(host.canFocus!(query)).toEqual(expected)
    expect(calls).toEqual([])
  })

  test('no session: not-found; a session: canFocus does not switch, focusResult does', () => {
    const none = makeTmuxHost({ runner: cli({ 'has-session': fail() }).runner, inside: () => true })
    expect(none.focusResult!(query)).toEqual(notFound())
    expect(none.canFocus!(query)).toEqual(notFound())

    const { runner, calls } = cli({})
    const host = makeTmuxHost({ runner, inside: () => true })
    expect(host.canFocus!(query)).toEqual({ ok: true })
    expect(calls.some((c) => c[0] === 'switch-client')).toBe(false)
    expect(host.focusResult!(query)).toEqual({ ok: true })
    expect(calls.at(-1)).toEqual(tmuxSwitchClientArgv(name))
  })

  test('a tmux that does not answer is host-unavailable, not a missing session', () => {
    for (const reason of ['timeout', 'signal', 'abort'] as const) {
      const host = makeTmuxHost({
        runner: cli({ 'has-session': { ...timedOut, reason } }).runner,
        inside: () => true,
      })
      expect(host.canFocus!(query), reason).toEqual(no('host-unavailable'))
      expect(host.focusResult!(query), reason).toEqual(no('host-unavailable'))
    }
  })

  test('a failed switch carries what tmux said', () => {
    const { runner } = cli({ 'switch-client': fail('no current client') })
    const host = makeTmuxHost({ runner, inside: () => true })
    expect(host.focusResult!(query)).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'no current client', detail: 'no current client' },
    })
    expect(host.focus!(query)).toBe(false)
  })

  test('find reports the name of the session’s window as its title, in the call that finds it', () => {
    const { runner, calls } = cli({
      'display-message': ok('69357\t/dev/ttys045\tfix the build\n'),
    })
    const host = makeTmuxHost({ runner })
    // With the title come the pane's process and terminal, which place a harness process in it.
    expect(host.find!(query)[0]).toMatchObject({
      title: 'fix the build',
      pid: 69357,
      tty: '/dev/ttys045',
    })
    expect(calls.filter((c) => c.includes('display-message'))).toEqual([
      [...tmuxLivePaneArgv(name), ';', 'display-message', '-p', '-t', `=${name}:`, '#{pane_dead}'],
    ])
    expect(calls.some((c) => c.join(' ') === tmuxPaneArgv(name).join(' '))).toBe(false)
    expect(tmuxLivePaneArgv('sd-x')).toEqual([
      '-u',
      'has-session',
      '-t',
      '=sd-x',
      ';',
      'display-message',
      '-p',
      '-t',
      '=sd-x:',
      '#{pane_pid}\t#{pane_tty}\t#{window_name}',
    ])
    expect(tmuxPaneArgv('sd-x')).toEqual([
      '-u',
      'display-message',
      '-p',
      '-t',
      '=sd-x:',
      '#{pane_pid}\t#{pane_tty}\t#{window_name}',
    ])
    // tmux printed nothing: no title.
    expect(makeTmuxHost({ runner: cli({}).runner }).find!(query)[0]?.title).toBeNull()
    // No session: the call fails, and nothing is found.
    expect(makeTmuxHost({ runner: cli({ 'has-session': fail() }).runner }).find!(query)).toEqual([])
  })
})

describe('orca', () => {
  const terminals = (...handles: string[]) =>
    ok(
      JSON.stringify({
        result: {
          terminals: handles.map((handle) => ({
            handle,
            agentIdentity: 'claude',
            writable: true,
            title: 'Fix the build',
          })),
        },
      }),
    )
  const host = (replies: Record<string, CommandResult>, registryDir = reg('orca')) => {
    const { runner, calls } = cli(replies)
    return { host: makeOrcaHost({ binary: 'orca', runner, registryDir }), calls }
  }
  /** What `orca terminal list` prints, with exit 1, for a folder Orca has no workspace for. */
  const unknownWorktree: CommandResult = {
    exitCode: 1,
    stdout: JSON.stringify({
      ok: false,
      error: { code: 'selector_not_found', message: 'selector_not_found' },
    }),
    stderr: '',
  }

  test('no orca command: host-unavailable', () => {
    const none = makeOrcaHost({ binary: null, registryDir: reg('orca') })
    expect(none.focusResult!(query)).toEqual({
      ok: false,
      error: { kind: 'host-unavailable', message: 'The orca command was not found.' },
    })
  })

  test('a listing that failed: host-unavailable with Orca’s message; an unknown worktree: not-found', () => {
    expect(host({ 'terminal list': fail('runtime_unavailable') }).host.canFocus!(query)).toEqual(
      no('host-unavailable', { message: 'runtime_unavailable' }),
    )
    expect(host({ 'terminal list': timedOut }).host.canFocus!(query)).toEqual(
      no('host-unavailable'),
    )
    expect(host({ 'terminal list': unknownWorktree }).host.canFocus!(query)).toEqual(notFound())
    expect(host({ 'terminal list': terminals() }).host.focusResult!(query)).toEqual(notFound())
    // An error that only mentions a worktree folder is not Orca saying it knows none.
    const outage = fail('cannot reach the runtime for /repo/.worktrees/feature')
    expect(host({ 'terminal list': outage }).host.canFocus!(query)).toEqual(no('host-unavailable'))
  })

  test('one agent terminal: canFocus lists only, focusResult switches', () => {
    const { host: orca, calls } = host({ 'terminal list': terminals('term_1') })
    expect(orca.canFocus!(query)).toEqual({ ok: true })
    expect(calls).toHaveLength(1)
    expect(orca.focusResult!(query)).toEqual({ ok: true })
    expect(calls.at(-1)).toEqual(orcaSwitchArgv('term_1'))
    expect(orca.find!(query)[0]?.title).toBe('Fix the build')
  })

  test('several agent terminals and no binding: not-found, saying so', () => {
    const { host: orca } = host({ 'terminal list': terminals('term_1', 'term_2') })
    expect(orca.canFocus!(query)).toEqual({
      ok: false,
      error: {
        kind: 'not-found',
        message: '2 agent terminals are open at /w and none was opened for this session.',
      },
    })
  })

  test('a session whose terminal is gone: not-found, saying that', () => {
    const dir = reg('orca')
    rememberSessionPane(dir, 's-1', 'term_9', '/w')
    const { host: orca } = host({ 'terminal list': terminals('term_1', 'term_2') }, dir)
    expect(orca.canFocus!({ cwd: '/w', sessionId: 's-1' })).toEqual({
      ok: false,
      error: {
        kind: 'not-found',
        message: "The Orca terminal opened for session 's-1' is no longer open.",
      },
    })
  })

  test('a failed switch: failed', () => {
    const { host: orca } = host({
      'terminal list': terminals('term_1'),
      [orcaSwitchArgv('term_1').slice(0, 2).join(' ')]: fail('stale handle'),
    })
    expect(orca.focusResult!(query)).toEqual(no('failed', { message: 'stale handle' }))
  })
})

describe('wezterm', () => {
  const rows = ok(JSON.stringify([{ pane_id: 3, cwd: 'file:///w', title: 'claude' }]))
  const host = (replies: Record<string, CommandResult>) => {
    const { runner, calls } = cli(replies)
    return {
      host: makeWeztermHost({
        registryDir: reg('wez'),
        platform: 'linux',
        localHost: 'me',
        runner,
      }),
      calls,
    }
  }

  test('no answer: host-unavailable; no pane at the folder: not-found', () => {
    expect(host({ list: fail('no running wezterm instance') }).host.canFocus!(query)).toEqual(
      no('host-unavailable', { message: 'no running wezterm instance' }),
    )
    expect(host({ list: ok('not json') }).host.canFocus!(query)).toEqual(no('host-unavailable'))
    expect(host({ list: rows }).host.focusResult!({ cwd: '/elsewhere' })).toEqual(
      notFound('/elsewhere'),
    )
  })

  test('a pane: canFocus lists only, focusResult activates it', () => {
    const { host: wez, calls } = host({ list: rows })
    expect(wez.canFocus!(query)).toEqual({ ok: true })
    expect(calls).toHaveLength(1)
    expect(wez.focusResult!(query)).toEqual({ ok: true })
    expect(calls.at(-1)).toEqual(weztermActivateArgv(3))
    const failing = host({ list: rows, 'activate-pane': fail('pane 3 not found') })
    expect(failing.host.focusResult!(query)).toEqual(no('failed', { message: 'pane 3 not found' }))
  })
})

describe('herdr', () => {
  const panes = ok(
    JSON.stringify({
      result: { panes: [{ pane_id: 'w1:p1', tab_id: 'w1:t1', workspace_id: 'w1', cwd: '/w' }] },
    }),
  )
  const host = (replies: Record<string, CommandResult>) => {
    const { runner, calls } = cli(replies)
    return { host: makeHerdrHost({ registryDir: reg('herdr'), runner }), calls }
  }

  test('no pane list: host-unavailable with herdr’s message; no pane at the folder: not-found', () => {
    const notRunning = fail(
      JSON.stringify({
        error: { code: 'server_not_running', message: 'no herdr server is running at /s' },
      }),
    )
    expect(host({ 'pane list': notRunning }).host.canFocus!(query)).toEqual(
      no('host-unavailable', { message: 'no herdr server is running at /s' }),
    )
    expect(host({ 'pane list': panes }).host.canFocus!({ cwd: '/elsewhere' })).toEqual(
      notFound('/elsewhere'),
    )
  })

  test('a pane: canFocus lists only; focusResult shows the workspace, then the tab', () => {
    const { host: herdr, calls } = host({ 'pane list': panes })
    expect(herdr.canFocus!(query)).toEqual({ ok: true })
    expect(calls).toHaveLength(1)
    expect(herdr.focusResult!(query)).toEqual({ ok: true })
    expect(calls.slice(-2)).toEqual([herdrWorkspaceFocusArgv('w1'), herdrTabFocusArgv('w1:t1')])
    const failing = host({ 'pane list': panes, 'workspace focus': fail('no such workspace') })
    expect(failing.host.focusResult!(query)).toEqual(no('failed', { message: 'no such workspace' }))
    // The tab is not tried after the workspace failed.
    expect(failing.calls).toHaveLength(2)
  })
})

describe('herdr-app', () => {
  const terminals = ok(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: {
        terminals: [{ address: 't7', cwd: '/w', state: 'live', labels: {}, foreground: null }],
      },
    }),
  )
  const windowShowing = (...addresses: string[]) =>
    ok(
      JSON.stringify({
        spaces: [
          {
            id: 's1',
            tabs: addresses.map((a) => ({
              id: `tb:${a}`,
              name: 'PR 7',
              terminals: [{ terminal: a }],
            })),
          },
        ],
      }),
    )
  const host = (
    over: Partial<Parameters<typeof makeHerdrAppHost>[0]>,
    window: Record<string, CommandResult> = {},
    coreReplies: Record<string, CommandResult> = { connect: terminals },
  ) => {
    const core = cli(coreReplies)
    const app = cli(window)
    return {
      host: makeHerdrAppHost({
        runner: core.runner,
        appRunner: app.runner,
        appAvailable: () => true,
        coreState: () => 'running',
        ...over,
      }),
      core,
      app,
    }
  }

  test('no herdr-app command, or a core that cannot be told or does not answer: host-unavailable', () => {
    expect(host({ appAvailable: () => false }).host.canFocus!(query)).toEqual({
      ok: false,
      error: { kind: 'host-unavailable', message: 'The herdr-app command was not found.' },
    })
    const unknown = host({ coreState: () => 'unknown' })
    expect(unknown.host.focusResult!(query)).toEqual({
      ok: false,
      error: { kind: 'host-unavailable', message: 'No herdr-core socket was found.' },
    })
    // `hc` would start a core.
    expect(unknown.core.calls).toEqual([])
    const silent = host({}, {}, { connect: fail('connection refused') })
    expect(silent.host.canFocus!(query)).toEqual(
      no('host-unavailable', { message: 'connection refused' }),
    )
  })

  test('no core, or no terminal at the folder: not-found', () => {
    const stopped = host({ coreState: () => 'stopped' })
    expect(stopped.host.canFocus!(query)).toEqual(notFound())
    expect(stopped.core.calls).toEqual([])
    expect(host({}).host.focusResult!({ cwd: '/elsewhere' })).toEqual(notFound('/elsewhere'))
  })

  test('canFocus reads the window and does not ask it to show anything', () => {
    const shown = host({}, { ls: windowShowing('t7') })
    expect(shown.host.canFocus!(query)).toEqual({ ok: true })
    expect(shown.app.calls).toEqual([herdrAppLsArgv()])
    expect(host({}, { ls: windowShowing('t9') }).host.canFocus!(query)).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'The Herdr window does not show terminal t7.' },
    })
  })

  test('no Herdr window is host-unavailable from both; a refused command is failed', () => {
    const noWindow = fail('herdr-app: no Herdr window at /x', 2)
    const expected = no('host-unavailable', { message: 'herdr-app: no Herdr window at /x' })
    expect(host({}, { ls: noWindow }).host.canFocus!(query)).toEqual(expected)
    expect(host({}, { 'agent.focus': noWindow }).host.focusResult!(query)).toEqual(expected)

    const shown = host({})
    expect(shown.host.focusResult!(query)).toEqual({ ok: true })
    expect(shown.app.calls).toEqual([herdrAppDoArgv('agent.focus', { terminal: 't7' })])
    expect(
      host({}, { 'agent.focus': fail('no running terminal "t7"') }).host.focusResult!(query),
    ).toEqual(no('failed', { message: 'no running terminal "t7"' }))
  })

  test('find and list report the name of the tab a terminal is in as its title', () => {
    const { host: app } = host({}, { ls: windowShowing('t7') })
    expect(app.find!(query)[0]?.title).toBe('PR 7')
    expect(app.list!().sessions[0]?.title).toBe('PR 7')
    // No window, or a terminal the window does not show: no title.
    expect(host({}, { ls: fail('no window', 2) }).host.find!(query)[0]?.title).toBeNull()
    expect(host({}, { ls: windowShowing('t9') }).host.find!(query)[0]?.title).toBeNull()
    // With no terminal to name, the window is not asked.
    const empty = host({}, { ls: windowShowing('t7') })
    expect(empty.host.find!({ cwd: '/elsewhere' })).toEqual([])
    expect(empty.app.calls).toEqual([])
  })
})

describe('otty', () => {
  const panes = ok(JSON.stringify([{ id: 'p1', cwd: '/w', title: `T ${ottyTag('/w')}` }]))

  test('no answer: host-unavailable; no tab: not-found; a tab: only focusResult moves', () => {
    expect(
      makeOttyHost({ runner: cli({ 'pane list': fail('otty is not running') }).runner }).canFocus!(
        query,
      ),
    ).toEqual(no('host-unavailable', { message: 'otty is not running' }))
    expect(
      makeOttyHost({ runner: cli({ 'pane list': ok('[]') }).runner }).focusResult!(query),
    ).toEqual(notFound())
    const { runner, calls } = cli({ 'pane list': panes })
    const host = makeOttyHost({ runner })
    expect(host.canFocus!(query)).toEqual({ ok: true })
    expect(calls).toHaveLength(1)
    expect(host.focusResult!(query)).toEqual({ ok: true })
    expect(calls.at(-1)).toEqual(ottyFocusArgv('p1'))
  })
})

describe('cmux', () => {
  const workspaces = ok(JSON.stringify({ workspaces: [{ ref: 'workspace:1', cwd: '/w' }] }))
  const stored = ok(
    JSON.stringify({ sessions: [{ agent: 'claude', cwd: '/w', workspace_id: 'W1' }], stores: [] }),
  )

  test('no cmux command, or no answer: host-unavailable; nothing at the folder: not-found', () => {
    expect(makeCmuxHost({ binary: null }).canFocus!(query)).toEqual({
      ok: false,
      error: { kind: 'host-unavailable', message: 'The cmux command was not found.' },
    })
    const down = cli({ 'sessions list': fail(), 'workspace list': fail('socket denied') })
    expect(makeCmuxHost({ binary: 'cmux', runner: down.runner }).canFocus!(query)).toEqual(
      no('host-unavailable', { message: 'socket denied' }),
    )
    const empty = cli({ 'workspace list': ok(JSON.stringify({ workspaces: [] })) })
    expect(makeCmuxHost({ binary: 'cmux', runner: empty.runner }).focusResult!(query)).toEqual(
      notFound(),
    )
  })

  test('a session saved in the hook store does not stand in for a socket that is down', () => {
    const { runner, calls } = cli({ 'sessions list': stored, 'workspace list': fail('denied') })
    const host = makeCmuxHost({ binary: 'cmux', runner })
    // find still reports the saved row.
    expect(host.find!(query)).toHaveLength(1)
    expect(host.canFocus!(query)).toEqual(no('host-unavailable'))
    expect(host.focusResult!(query)).toEqual(no('host-unavailable'))
    expect(calls.some((c) => c.join(' ') === cmuxFocusArgv('W1').join(' '))).toBe(false)
  })

  test('a workspace: only focusResult selects it, and the workspace list is read once', () => {
    const { runner, calls } = cli({ 'workspace list': workspaces })
    const host = makeCmuxHost({ binary: 'cmux', runner })
    expect(host.canFocus!(query)).toEqual({ ok: true })
    expect(calls.some((c) => c.join(' ') === cmuxFocusArgv('workspace:1').join(' '))).toBe(false)
    expect(calls.filter((c) => c.join(' ').includes('workspace list'))).toHaveLength(1)
    expect(host.focusResult!(query)).toEqual({ ok: true })
    expect(calls.at(-1)).toEqual(cmuxFocusArgv('workspace:1'))
  })

  test('the parts work when called detached from the host', () => {
    const { runner, calls } = cli({ 'workspace list': workspaces })
    const { focusResult, canFocus } = makeCmuxHost({ binary: 'cmux', runner })
    expect(canFocus!(query)).toEqual({ ok: true })
    expect(focusResult!(query)).toEqual({ ok: true })
    expect(calls.at(-1)).toEqual(cmuxFocusArgv('workspace:1'))
  })

  test('a host built on cmux with its own find is asked through that find', () => {
    const { runner, calls } = cli({ 'workspace list': workspaces })
    const derived: Host = {
      ...makeCmuxHost({ binary: 'cmux', runner }),
      find: () => [{ cwd: '/w', harness: null, alive: true, lastOutputAt: null, handle: 'mine' }],
    }
    expect(derived.focusResult!(query)).toEqual({ ok: true })
    expect(calls.at(-1)).toEqual(cmuxFocusArgv('mine'))
  })
})

describe('vscode', () => {
  const window: VscodeWindow = {
    pid: 1,
    app: 'code',
    endpoint: 'e',
    token: 't',
    folders: ['/w'],
    startedAt: '2026-12-05T00:00:00Z',
  }
  const host = (transport: VscodeTransport, windows: VscodeWindow[] = [window]) =>
    makeVscodeHost({ registryDir: reg('vscode'), windows: () => windows, transport })

  test('no window on the folder, or one that does not answer: host-unavailable from both', () => {
    const none = host(() => ({ ok: true, result: {} }), [])
    expect(none.focusResult!(query)).toEqual({
      ok: false,
      error: { kind: 'host-unavailable', message: 'No VS Code window has /w open.' },
    })
    const silent = host(() => ({ ok: false, error: 'timed out' }))
    const expected = {
      ok: false,
      error: {
        kind: 'host-unavailable',
        message: 'The VS Code window did not answer the request.',
        detail: 'timed out',
      },
    }
    expect(silent.canFocus!(query)).toEqual(expected)
    expect(silent.focusResult!(query)).toEqual(expected)
  })

  test('canFocus lists the terminals and never sends focus', () => {
    const ops: unknown[] = []
    const transport: VscodeTransport = (_w, request) => {
      ops.push(request.op)
      return { ok: true, result: { terminals: [{ id: 'v1', cwd: '/w', sessionId: null }] } }
    }
    expect(host(transport).canFocus!(query)).toEqual({ ok: true })
    expect(host(transport).canFocus!({ cwd: '/w', sessionId: 's-1' })).toEqual({ ok: true })
    expect(ops).toEqual(['list', 'list'])
    expect(host(() => ({ ok: true, result: { terminals: [] } })).canFocus!(query)).toEqual(
      notFound(),
    )
  })

  test('focusResult: focused, or no such terminal', () => {
    expect(host(() => ({ ok: true, result: { focused: true } })).focusResult!(query)).toEqual({
      ok: true,
    })
    expect(host(() => ({ ok: true, result: { focused: false } })).focusResult!(query)).toEqual(
      notFound(),
    )
  })
})

describe('jetbrains', () => {
  test('no IDE with the folder open: host-unavailable', () => {
    const host = makeJetbrainsHost({ registryDir: reg('jetbrains') })
    for (const result of [host.focusResult!(query), host.canFocus!(query)]) {
      expect(result).toEqual(
        no('host-unavailable', {
          message: 'No running JetBrains IDE has a project containing /w.',
        }),
      )
    }
    expect(host.focus!(query)).toBe(false)
  })
})
