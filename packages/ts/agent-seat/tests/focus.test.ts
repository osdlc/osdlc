/**
 * `focusResult` and `canFocus` on each host, and `tryFocus` / `checkFocus` on any host: why a
 * session was not brought forward, and that asking moves nothing on screen.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import type { CommandResult, CommandRunner } from '@osdlc/command-seam'

import { checkFocus, focusParts, notFocused, tryFocus, type Host } from '../src/contract.ts'
import { cmuxFocusArgv, makeCmuxHost } from '../src/hosts/cmux.ts'
import { herdrAppDoArgv, herdrAppLsArgv, makeHerdrAppHost } from '../src/hosts/herdr-app.ts'
import { herdrTabFocusArgv, herdrWorkspaceFocusArgv, makeHerdrHost } from '../src/hosts/herdr.ts'
import { makeJetbrainsHost } from '../src/hosts/jetbrains.ts'
import { makeOrcaHost, orcaSwitchArgv } from '../src/hosts/orca.ts'
import { makeOttyHost, ottyFocusArgv, ottyTag } from '../src/hosts/otty.ts'
import { terminalHost } from '../src/hosts/terminal.ts'
import {
  makeTmuxHost,
  tmuxSessionName,
  tmuxSwitchClientArgv,
  tmuxWindowNameArgv,
} from '../src/hosts/tmux.ts'
import { makeVscodeHost } from '../src/hosts/vscode.ts'
import type { VscodeTransport, VscodeWindow } from '../src/hosts/vscode-client.ts'
import { makeWeztermHost, weztermActivateArgv } from '../src/hosts/wezterm.ts'

const ok = (stdout = ''): CommandResult => ({ exitCode: 0, stdout, stderr: '' })
const fail = (stderr = 'boom', exitCode = 1): CommandResult => ({ exitCode, stdout: '', stderr })
const reg = (name: string) => mkdtempSync(join(tmpdir(), `agent-seat-focus-${name}-`))
const query = { cwd: '/w' }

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
      reason: 'unsupported',
      detail: "host 'terminal' cannot bring a session forward",
    }
    expect(tryFocus(terminalHost, query)).toEqual(expected)
    expect(checkFocus(terminalHost, query)).toEqual(expected)
  })

  test('a host with only the boolean focus: failed with no reason, and find answers the check', () => {
    const calls: string[] = []
    const host: Host = {
      ...base,
      focus: () => (calls.push('focus'), false),
      find: () => (calls.push('find'), []),
    }
    expect(tryFocus(host, query)).toEqual({ ok: false, reason: 'failed' })
    expect(checkFocus(host, query)).toEqual({ ok: false, reason: 'not-found' })
    // The check never called focus.
    expect(calls).toEqual(['focus', 'find'])
    expect(tryFocus({ ...base, focus: () => true }, query)).toEqual({ ok: true })
    // Nothing to ask: the host is taken at its word.
    expect(checkFocus({ ...base, focus: () => true }, query)).toEqual({ ok: true })
  })

  test('focusParts: one function gives focus, focusResult and canFocus, and never throws', () => {
    const seen: boolean[] = []
    const parts = focusParts((_query, act) => {
      seen.push(act)
      return act ? notFocused('failed', 'no') : { ok: true }
    })
    expect(parts.focus(query)).toBe(false)
    expect(parts.focusResult(query)).toEqual({ ok: false, reason: 'failed', detail: 'no' })
    expect(parts.canFocus(query)).toEqual({ ok: true })
    expect(seen).toEqual([true, true, false])
    const throwing = focusParts(() => {
      throw new Error('spawn ENOENT')
    })
    expect(throwing.focus(query)).toBe(false)
    expect(throwing.canFocus(query)).toEqual({
      ok: false,
      reason: 'failed',
      detail: 'spawn ENOENT',
    })
    // An empty detail is left out.
    expect(notFocused('not-found', '')).toEqual({ ok: false, reason: 'not-found' })
  })
})

describe('tmux', () => {
  const name = tmuxSessionName('/w')

  test('outside tmux: unsupported, and tmux is not run', () => {
    const { runner, calls } = cli({})
    const host = makeTmuxHost({ runner, inside: () => false })
    const expected = {
      ok: false,
      reason: 'unsupported',
      detail: 'not inside tmux: only a tmux client can switch session',
    }
    expect(host.focusResult!(query)).toEqual(expected)
    expect(host.canFocus!(query)).toEqual(expected)
    expect(calls).toEqual([])
  })

  test('no session: not-found; a session: canFocus does not switch, focusResult does', () => {
    const none = makeTmuxHost({ runner: cli({ 'has-session': fail() }).runner, inside: () => true })
    expect(none.focusResult!(query)).toEqual({ ok: false, reason: 'not-found' })
    expect(none.canFocus!(query)).toEqual({ ok: false, reason: 'not-found' })

    const { runner, calls } = cli({})
    const host = makeTmuxHost({ runner, inside: () => true })
    expect(host.canFocus!(query)).toEqual({ ok: true })
    expect(calls.some((c) => c[0] === 'switch-client')).toBe(false)
    expect(host.focusResult!(query)).toEqual({ ok: true })
    expect(calls.at(-1)).toEqual(tmuxSwitchClientArgv(name))
  })

  test('a failed switch carries what tmux said', () => {
    const { runner } = cli({ 'switch-client': fail('no current client') })
    const host = makeTmuxHost({ runner, inside: () => true })
    expect(host.focusResult!(query)).toEqual({
      ok: false,
      reason: 'failed',
      detail: 'no current client',
    })
    expect(host.focus!(query)).toBe(false)
  })

  test('find reports the name of the session’s window as its title', () => {
    const { runner, calls } = cli({ 'display-message': ok('fix the build\n') })
    const host = makeTmuxHost({ runner })
    expect(host.find!(query)[0]?.title).toBe('fix the build')
    expect(calls.at(-1)).toEqual(tmuxWindowNameArgv(name))
    expect(tmuxWindowNameArgv('sd-x')).toEqual([
      '-u',
      'display-message',
      '-p',
      '-t',
      '=sd-x:',
      '#{window_name}',
    ])
    // tmux printed nothing (the session ended in between): no title.
    expect(makeTmuxHost({ runner: cli({}).runner }).find!(query)[0]?.title).toBeNull()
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
  const host = (replies: Record<string, CommandResult>) => {
    const { runner, calls } = cli(replies)
    return { host: makeOrcaHost({ binary: 'orca', runner, registryDir: reg('orca') }), calls }
  }

  test('no orca command: host-unavailable', () => {
    const none = makeOrcaHost({ binary: null, registryDir: reg('orca') })
    expect(none.focusResult!(query)).toEqual({
      ok: false,
      reason: 'host-unavailable',
      detail: 'the orca command was not found',
    })
  })

  test('a listing that failed: host-unavailable with Orca’s message; an unknown worktree: not-found', () => {
    expect(host({ 'terminal list': fail('runtime_unavailable') }).host.canFocus!(query)).toEqual({
      ok: false,
      reason: 'host-unavailable',
      detail: 'runtime_unavailable',
    })
    expect(host({ 'terminal list': fail('unknown worktree') }).host.canFocus!(query)).toEqual({
      ok: false,
      reason: 'not-found',
    })
    expect(host({ 'terminal list': terminals() }).host.focusResult!(query)).toEqual({
      ok: false,
      reason: 'not-found',
    })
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
      reason: 'not-found',
      detail: '2 agent terminals are open at this folder and none is bound to the session',
    })
  })

  test('a failed switch: failed', () => {
    const { host: orca } = host({
      'terminal list': terminals('term_1'),
      [orcaSwitchArgv('term_1').slice(0, 2).join(' ')]: fail('stale handle'),
    })
    expect(orca.focusResult!(query)).toEqual({
      ok: false,
      reason: 'failed',
      detail: 'stale handle',
    })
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
    expect(host({ list: fail() }).host.canFocus!(query)).toEqual({
      ok: false,
      reason: 'host-unavailable',
      detail: 'no WezTerm window or mux server answered',
    })
    expect(host({ list: rows }).host.focusResult!({ cwd: '/elsewhere' })).toEqual({
      ok: false,
      reason: 'not-found',
    })
  })

  test('a pane: canFocus lists only, focusResult activates it', () => {
    const { host: wez, calls } = host({ list: rows })
    expect(wez.canFocus!(query)).toEqual({ ok: true })
    expect(calls).toHaveLength(1)
    expect(wez.focusResult!(query)).toEqual({ ok: true })
    expect(calls.at(-1)).toEqual(weztermActivateArgv(3))
    const failing = host({ list: rows, 'activate-pane': fail('pane 3 not found') })
    expect(failing.host.focusResult!(query)).toEqual({
      ok: false,
      reason: 'failed',
      detail: 'pane 3 not found',
    })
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

  test('no pane list: host-unavailable; no pane at the folder: not-found', () => {
    expect(host({ 'pane list': fail() }).host.canFocus!(query)).toEqual({
      ok: false,
      reason: 'host-unavailable',
      detail: 'herdr is not running or did not answer',
    })
    expect(host({ 'pane list': panes }).host.canFocus!({ cwd: '/elsewhere' })).toEqual({
      ok: false,
      reason: 'not-found',
    })
  })

  test('a pane: canFocus lists only; focusResult shows the workspace, then the tab', () => {
    const { host: herdr, calls } = host({ 'pane list': panes })
    expect(herdr.canFocus!(query)).toEqual({ ok: true })
    expect(calls).toHaveLength(1)
    expect(herdr.focusResult!(query)).toEqual({ ok: true })
    expect(calls.slice(-2)).toEqual([herdrWorkspaceFocusArgv('w1'), herdrTabFocusArgv('w1:t1')])
    const failing = host({ 'pane list': panes, 'workspace focus': fail('no such workspace') })
    expect(failing.host.focusResult!(query)).toEqual({
      ok: false,
      reason: 'failed',
      detail: 'no such workspace',
    })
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
  ) => {
    const core = cli({ connect: terminals })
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

  test('no herdr-app command, or a core that cannot be told: host-unavailable', () => {
    expect(host({ appAvailable: () => false }).host.canFocus!(query)).toEqual({
      ok: false,
      reason: 'host-unavailable',
      detail: 'the herdr-app command was not found',
    })
    const unknown = host({ coreState: () => 'unknown' })
    expect(unknown.host.focusResult!(query)).toEqual({
      ok: false,
      reason: 'host-unavailable',
      detail: 'no herdr-core socket was found',
    })
    // `hc` would start a core.
    expect(unknown.core.calls).toEqual([])
  })

  test('no core, or no terminal at the folder: not-found', () => {
    const stopped = host({ coreState: () => 'stopped' })
    expect(stopped.host.canFocus!(query)).toEqual({ ok: false, reason: 'not-found' })
    expect(stopped.core.calls).toEqual([])
    expect(host({}).host.focusResult!({ cwd: '/elsewhere' })).toEqual({
      ok: false,
      reason: 'not-found',
    })
  })

  test('canFocus reads the window and does not ask it to show anything', () => {
    const shown = host({}, { ls: windowShowing('t7') })
    expect(shown.host.canFocus!(query)).toEqual({ ok: true })
    expect(shown.app.calls).toEqual([herdrAppLsArgv()])
    expect(host({}, { ls: windowShowing('t9') }).host.canFocus!(query)).toEqual({
      ok: false,
      reason: 'failed',
      detail: 'the Herdr window does not show this terminal',
    })
    expect(host({}, { ls: fail('no Herdr window', 2) }).host.canFocus!(query)).toEqual({
      ok: false,
      reason: 'host-unavailable',
      detail: 'no Herdr window answered',
    })
  })

  test('focusResult: no window is host-unavailable, a refused command is failed', () => {
    const shown = host({})
    expect(shown.host.focusResult!(query)).toEqual({ ok: true })
    expect(shown.app.calls).toEqual([herdrAppDoArgv('agent.focus', { terminal: 't7' })])
    expect(
      host({}, { 'agent.focus': fail('herdr-app: no Herdr window at /x', 2) }).host.focusResult!(
        query,
      ),
    ).toEqual({
      ok: false,
      reason: 'host-unavailable',
      detail: 'herdr-app: no Herdr window at /x',
    })
    expect(
      host({}, { 'agent.focus': fail('no running terminal "t7"') }).host.focusResult!(query),
    ).toEqual({ ok: false, reason: 'failed', detail: 'no running terminal "t7"' })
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
    expect(makeOttyHost({ runner: cli({ 'pane list': fail() }).runner }).canFocus!(query)).toEqual({
      ok: false,
      reason: 'host-unavailable',
      detail: 'otty did not answer',
    })
    expect(
      makeOttyHost({ runner: cli({ 'pane list': ok('[]') }).runner }).focusResult!(query),
    ).toEqual({ ok: false, reason: 'not-found' })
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

  test('no cmux command, or no answer: host-unavailable; nothing at the folder: not-found', () => {
    expect(makeCmuxHost({ binary: null }).canFocus!(query)).toEqual({
      ok: false,
      reason: 'host-unavailable',
      detail: 'the cmux command was not found',
    })
    const down = cli({ 'sessions list': fail(), 'workspace list': fail() })
    expect(makeCmuxHost({ binary: 'cmux', runner: down.runner }).canFocus!(query)).toEqual({
      ok: false,
      reason: 'host-unavailable',
      detail: 'cmux did not answer',
    })
    const empty = cli({ 'workspace list': ok(JSON.stringify({ workspaces: [] })) })
    expect(makeCmuxHost({ binary: 'cmux', runner: empty.runner }).focusResult!(query)).toEqual({
      ok: false,
      reason: 'not-found',
    })
  })

  test('a workspace: only focusResult selects it', () => {
    const { runner, calls } = cli({ 'workspace list': workspaces })
    const host = makeCmuxHost({ binary: 'cmux', runner })
    expect(host.canFocus!(query)).toEqual({ ok: true })
    expect(calls.some((c) => c.join(' ') === cmuxFocusArgv('workspace:1').join(' '))).toBe(false)
    expect(host.focusResult!(query)).toEqual({ ok: true })
    expect(calls.at(-1)).toEqual(cmuxFocusArgv('workspace:1'))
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

  test('no window on the folder, or one that does not answer: host-unavailable', () => {
    const none = host(() => ({ ok: true, result: {} }), [])
    expect(none.focusResult!(query)).toEqual({
      ok: false,
      reason: 'host-unavailable',
      detail: 'no VS Code window has /w open',
    })
    expect(host(() => ({ ok: false, error: 'timed out' })).canFocus!(query)).toEqual({
      ok: false,
      reason: 'host-unavailable',
      detail: 'the VS Code window did not answer',
    })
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
    expect(host(() => ({ ok: true, result: { terminals: [] } })).canFocus!(query)).toEqual({
      ok: false,
      reason: 'not-found',
    })
  })

  test('focusResult: focused, no such terminal, or the window’s own error', () => {
    expect(host(() => ({ ok: true, result: { focused: true } })).focusResult!(query)).toEqual({
      ok: true,
    })
    expect(host(() => ({ ok: true, result: { focused: false } })).focusResult!(query)).toEqual({
      ok: false,
      reason: 'not-found',
    })
    expect(host(() => ({ ok: false, error: 'refused' })).focusResult!(query)).toEqual({
      ok: false,
      reason: 'failed',
      detail: 'refused',
    })
  })
})

describe('jetbrains', () => {
  test('no IDE with the folder open: host-unavailable', () => {
    const host = makeJetbrainsHost({ registryDir: reg('jetbrains') })
    for (const result of [host.focusResult!(query), host.canFocus!(query)]) {
      expect(result).toMatchObject({ ok: false, reason: 'host-unavailable' })
      expect(result.ok === false && result.detail).toContain(
        'no running JetBrains IDE has a project containing /w',
      )
    }
    expect(host.focus!(query)).toBe(false)
  })
})
