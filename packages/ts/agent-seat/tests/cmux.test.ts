/**
 * cmux 0.64.17 host tests. Provenance (S-0014, docs/planning/research/cmux.md):
 * - OBSERVED: the `--help` flag spellings used in the argv builders; the
 *   `cmux sessions list --json` envelope (`sessions`, `stores`, ...; the
 *   hook store was empty); "Access denied" from the socket for outside callers.
 * - DOCS-ONLY (synthetic fixtures below): the field names inside a
 *   `sessions` row and inside `workspace list --json`. Confirm with a capture
 *   from inside cmux before trusting them.
 */

import { mkdtempSync, realpathSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import type { CommandResult, CommandRunner } from '@osdlc/command-seam'

import type { Host } from '../src/contract.ts'
import {
  cmuxCloseArgv,
  cmuxCreateArgv,
  cmuxFocusArgv,
  cmuxSessionMarker,
  cmuxReadScreenArgv,
  cmuxSendArgv,
  cmuxSendEnterArgv,
  cmuxSetProgressArgv,
  makeCmuxHost,
  parseCmuxSessions,
  parseCmuxWorkspaces,
} from '../src/hosts/cmux.ts'

const ok = (stdout = ''): CommandResult => ({ exitCode: 0, stdout, stderr: '' })
const denied: CommandResult = {
  exitCode: 1,
  stdout: '',
  stderr: 'Error: ERROR: Access denied — only processes started inside cmux can connect',
}

function scripted(handler: (argv: string[]) => CommandResult): {
  runner: CommandRunner
  calls: string[][]
} {
  const calls: string[][] = []
  return {
    calls,
    runner: {
      run(argv) {
        calls.push([...argv])
        return handler(argv)
      },
    },
  }
}

const sessionsJson = JSON.stringify({
  sessions: [
    { agent: 'claude', cwd: '/w', workspace_id: 'W1', surface_id: 'S1' },
    { agent: 'codex', cwd: '/other', workspace_id: 'W2', surface_id: 'S2' },
    { agent: 'mystery', cwd: '/w', workspace_id: 'W3' },
  ],
  stores: [],
})

describe('cmux argv', () => {
  test('create is unfocused', () => {
    expect(cmuxCreateArgv({ cwd: '/w', argv: ['claude'], title: 'T' })).toEqual([
      'workspace',
      'create',
      '--name',
      'T',
      '--cwd',
      '/w',
      '--command',
      'claude',
      '--focus',
      'false',
    ])
  })
  test('send, enter, focus, read-screen target explicitly', () => {
    expect(cmuxSendArgv('W1/S1', '-x')).toEqual([
      'send',
      '--workspace',
      'W1',
      '--surface',
      'S1',
      '--',
      '-x',
    ])
    expect(cmuxSendEnterArgv('W1')).toEqual(['send-key', '--workspace', 'W1', '--', 'enter'])
    expect(cmuxFocusArgv('W1/S1')).toEqual(['workspace', 'select', 'W1'])
    expect(cmuxReadScreenArgv('W1/S1')).toEqual([
      'read-screen',
      '--workspace',
      'W1',
      '--surface',
      'S1',
    ])
  })
})

describe('cmux parsing (docs-only fixtures)', () => {
  test('sessions: exact cwd, harness from agent, handle workspace/surface', () => {
    expect(parseCmuxSessions(sessionsJson, '/w')).toEqual([
      { cwd: '/w', harness: 'claude', alive: true, lastOutputAt: null, handle: 'W1/S1' },
      { cwd: '/w', harness: null, alive: true, lastOutputAt: null, handle: 'W3' },
    ])
    expect(parseCmuxSessions('not json', '/w')).toEqual([])
    expect(parseCmuxSessions('{"sessions":[]}', '/w')).toEqual([])
  })
  test('workspaces', () => {
    const out = JSON.stringify([
      { ref: 'workspace:2', cwd: '/w' },
      { ref: 'workspace:3', cwd: '/x' },
    ])
    expect(parseCmuxWorkspaces(out, '/w').map((f) => f.handle)).toEqual(['workspace:2'])
  })
})

describe('cmux host', () => {
  test('session create failure surfaces stderr', () => {
    const { runner } = scripted(() => ({ exitCode: 2, stdout: '', stderr: 'socket down' }))
    expect(() =>
      makeCmuxHost({ runner }).session!({
        cwd: '/w',
        harness: 'claude',
        binary: 'claude',
        prompt: 'p',
        title: 't',
      }),
    ).toThrow(/socket down/)
  })

  test('send: types then enter, ack false', () => {
    const { runner, calls } = scripted((argv) => (argv[0] === 'sessions' ? ok(sessionsJson) : ok()))
    expect(makeCmuxHost({ runner }).send!({ cwd: '/w', text: 'hi' })).toEqual({
      accepted: true,
      ack: false,
    })
    expect(calls.map((c) => c[0])).toEqual(['sessions', 'send', 'send-key'])
  })

  test('send: a failed Enter after the text was typed is accepted-uncertain, never retyped', () => {
    const { runner } = scripted((argv) =>
      argv[0] === 'sessions' ? ok(sessionsJson) : argv[0] === 'send-key' ? denied : ok(),
    )
    expect(makeCmuxHost({ runner }).send!({ cwd: '/w', text: 'hi' })).toEqual({
      accepted: true,
      ack: false,
      uncertain: true,
    })
  })

  test('send refuses text that cmux would type as Enter or Tab', () => {
    const { runner, calls } = scripted(() => ok(sessionsJson))
    const host = makeCmuxHost({ runner })
    for (const text of ['a\nb', 'a\rb', 'a\\nb', 'a\\tb']) {
      expect(host.send!({ cwd: '/w', text })).toEqual({ accepted: false, ack: false })
    }
    expect(calls).toHaveLength(0)
  })

  test('cwd compares by realpath', () => {
    const real = realpathSync(tmpdir())
    const link = join(mkdtempSync(join(real, 'cmx-')), 'link')
    symlinkSync(real, link)
    const out = JSON.stringify([{ ref: 'workspace:2', cwd: link }])
    expect(parseCmuxWorkspaces(out, real).map((f) => f.handle)).toEqual(['workspace:2'])
  })

  test('socket denied: find still answers from the store; send/focus/capture degrade quietly', () => {
    const { runner } = scripted((argv) => (argv[0] === 'sessions' ? ok(sessionsJson) : denied))
    const host = makeCmuxHost({ runner })
    expect(host.find!({ cwd: '/w' })).toHaveLength(2)
    expect(host.send!({ cwd: '/w', text: 'hi' })).toEqual({ accepted: false, ack: false })
    expect(host.focus!({ cwd: '/w' })).toBe(false)
    expect(host.capture!({ cwd: '/w' })).toBeNull()
  })

  test('no store entry and socket denied: nothing found, nothing throws', () => {
    const { runner } = scripted((argv) => (argv[0] === 'sessions' ? ok('{"sessions":[]}') : denied))
    const host = makeCmuxHost({ runner })
    expect(host.find!({ cwd: '/w' })).toEqual([])
    expect(host.send!({ cwd: '/w', text: 'x' }).accepted).toBe(false)
  })

  test('send never types into a workspace found only by cwd (no agent in the store)', () => {
    const list = JSON.stringify([{ ref: 'workspace:2', cwd: '/w' }])
    const { runner, calls } = scripted((argv) =>
      argv[0] === 'sessions' ? ok('{"sessions":[]}') : ok(list),
    )
    const host = makeCmuxHost({ runner })
    expect(host.find!({ cwd: '/w' })).toHaveLength(1)
    expect(host.send!({ cwd: '/w', text: 'hi' })).toEqual({ accepted: false, ack: false })
    expect(calls.some((c) => c[0] === 'send' || c[0] === 'send-key')).toBe(false)
  })

  test('send skips a store row with no known agent and uses the one that names it', () => {
    const rows = JSON.stringify({
      sessions: [
        { agent: 'mystery', cwd: '/w', workspace_id: 'W3' },
        { agent: 'claude', cwd: '/w', workspace_id: 'W1', surface_id: 'S1' },
      ],
    })
    const { runner, calls } = scripted((argv) => (argv[0] === 'sessions' ? ok(rows) : ok()))
    expect(makeCmuxHost({ runner }).send!({ cwd: '/w', text: 'hi' }).accepted).toBe(true)
    expect(calls.find((c) => c[0] === 'send')).toEqual(cmuxSendArgv('W1/S1', 'hi'))
  })

  test('send narrows to the requested harness and refuses unless exactly one agent row matches', () => {
    const rows = JSON.stringify({
      sessions: [
        { agent: 'claude', cwd: '/w', workspace_id: 'W1', surface_id: 'S1' },
        { agent: 'codex', cwd: '/w', workspace_id: 'W2', surface_id: 'S2' },
      ],
    })
    const toCodex = scripted((argv) => (argv[0] === 'sessions' ? ok(rows) : ok()))
    expect(
      makeCmuxHost({ runner: toCodex.runner }).send!({ cwd: '/w', text: 'hi', harness: 'codex' })
        .accepted,
    ).toBe(true)
    expect(toCodex.calls.find((c) => c[0] === 'send')).toEqual(cmuxSendArgv('W2/S2', 'hi'))
    const twoAgents = scripted((argv) => (argv[0] === 'sessions' ? ok(rows) : ok()))
    expect(makeCmuxHost({ runner: twoAgents.runner }).send!({ cwd: '/w', text: 'hi' })).toEqual({
      accepted: false,
      ack: false,
    })
    expect(twoAgents.calls.some((c) => c[0] === 'send')).toBe(false)
  })

  test('find falls back to the workspace list when the store is empty', () => {
    const list = JSON.stringify([{ ref: 'workspace:2', cwd: '/w' }])
    const { runner } = scripted((argv) =>
      argv[0] === 'sessions' ? ok('{"sessions":[]}') : ok(list),
    )
    expect(makeCmuxHost({ runner }).find!({ cwd: '/w' })[0]?.handle).toBe('workspace:2')
  })

  test('capture and focus use the resolved handle', () => {
    const { runner, calls } = scripted((argv) =>
      argv[0] === 'sessions' ? ok(sessionsJson) : ok('screen text'),
    )
    const host = makeCmuxHost({ runner })
    expect(host.capture!({ cwd: '/w' })).toBe('screen text')
    expect(host.focus!({ cwd: '/w' })).toBe(true)
    expect(calls.some((c) => c[0] === 'workspace' && c[1] === 'select' && c[2] === 'W1')).toBe(true)
  })

  test('close: closes the one workspace at the cwd; refuses when several are there or none', () => {
    expect(cmuxCloseArgv('W1/S1')).toEqual(['workspace', 'close', 'W1'])
    const one = JSON.stringify({
      sessions: [{ agent: 'claude', cwd: '/w', workspace_id: 'W1', surface_id: 'S1' }],
    })
    const single = scripted((argv) => (argv[0] === 'sessions' ? ok(one) : ok()))
    expect(makeCmuxHost({ runner: single.runner }).close!({ cwd: '/w' })).toBe(true)
    expect(single.calls.at(-1)).toEqual(['workspace', 'close', 'W1'])
    // Two agent rows at /w, in two workspaces: any pick could close another session's.
    const two = JSON.stringify({
      sessions: [
        { agent: 'claude', cwd: '/w', workspace_id: 'W1', surface_id: 'S1' },
        { agent: 'codex', cwd: '/w', workspace_id: 'W2', surface_id: 'S2' },
      ],
    })
    const several = scripted((argv) => (argv[0] === 'sessions' ? ok(two) : ok()))
    expect(makeCmuxHost({ runner: several.runner }).close!({ cwd: '/w' })).toBe(false)
    expect(several.calls.some((c) => c[0] === 'workspace' && c[1] === 'close')).toBe(false)
    const none = scripted((argv) => (argv[0] === 'sessions' ? ok('{"sessions":[]}') : denied))
    expect(makeCmuxHost({ runner: none.runner }).close!({ cwd: '/w' })).toBe(false)
  })

  test('close with a session id closes only the workspace marked with it', () => {
    const mine = { id: 'W1', cwd: '/w', description: cmuxSessionMarker('s-1') }
    const query = { cwd: '/w', sessionId: 's-1' }
    const closed = (list: CommandResult): { ok: boolean; calls: string[][] } => {
      const { runner, calls } = scripted((argv) =>
        argv[0] === 'sessions' ? ok(sessionsJson) : argv[2] === 'list' ? list : ok(),
      )
      const host = makeCmuxHost({ runner })
      return { ok: host.close!(query), calls: calls.filter((c) => c[1] === 'close') }
    }
    expect(closed(ok(JSON.stringify([mine])))).toEqual({
      ok: true,
      calls: [['workspace', 'close', 'W1']],
    })
    // The one agent workspace at /w may be another agent's.
    expect(closed(ok(JSON.stringify([{ id: 'W1', cwd: '/w' }])))).toEqual({ ok: false, calls: [] })
    expect(closed(denied)).toEqual({ ok: false, calls: [] })
    // With no binary there is nothing to ask.
    const { runner, calls } = scripted(() => ok())
    expect(makeCmuxHost({ binary: null, runner }).close!(query)).toBe(false)
    expect(calls).toEqual([])
  })

  test('close with a session id asks a replaced find', () => {
    const { runner, calls } = scripted(() => ok())
    const found = { cwd: '/w', harness: 'claude', alive: true, lastOutputAt: null, handle: 'W9/S1' }
    const host: Host = { ...makeCmuxHost({ runner }), find: () => [found] }
    expect(host.close!({ cwd: '/w', sessionId: 's-1' })).toBe(true)
    expect(calls).toEqual([['workspace', 'close', 'W9']])
  })

  test('close never closes a workspace found only by cwd (the workspace-list fallback)', () => {
    const list = JSON.stringify([{ ref: 'workspace:2', cwd: '/w' }])
    const { runner, calls } = scripted((argv) =>
      argv[0] === 'sessions' ? ok('{"sessions":[]}') : ok(list),
    )
    const host = makeCmuxHost({ runner })
    expect(host.find!({ cwd: '/w' })).toHaveLength(1)
    expect(host.close!({ cwd: '/w' })).toBe(false)
    expect(calls.some((c) => c[0] === 'workspace' && c[1] === 'close')).toBe(false)
  })

  test('a session id with no marked workspace changes nothing for find: it resolves by cwd', () => {
    const { runner } = scripted((argv) => (argv[0] === 'sessions' ? ok(sessionsJson) : ok()))
    const host = makeCmuxHost({ runner })
    expect(host.find!({ cwd: '/w', sessionId: 's-1' })).toEqual(host.find!({ cwd: '/w' }))
  })
})

describe('cmux binary and session id', () => {
  test('create carries the session marker as the description', () => {
    const argv = cmuxCreateArgv({ cwd: '/w', argv: ['claude'], title: 'T', sessionId: 'abc-123' })
    expect(argv[argv.indexOf('--description') + 1]).toBe(cmuxSessionMarker('abc-123'))
    expect(cmuxCreateArgv({ cwd: '/w', argv: ['claude'], title: 'T' })).not.toContain(
      '--description',
    )
  })

  test('binary: available follows the option; null is unavailable', () => {
    expect(makeCmuxHost({ binary: '/opt/cmux' }).available()).toBe(true)
    expect(makeCmuxHost({ binary: null }).available()).toBe(false)
  })

  test('binary: the runner is built for the given path', () => {
    // A missing binary must fail to spawn, proving the option reaches the spawn.
    const host = makeCmuxHost({ binary: '/nonexistent/cmux-bin' })
    expect(host.find!({ cwd: '/w' })).toEqual([])
    expect(() =>
      host.session!({ cwd: '/w', harness: 'claude', binary: 'claude', prompt: 'p', title: 't' }),
    ).toThrow(/cmux workspace create failed/)
  })

  test('find with a session id keeps the workspace carrying its marker', () => {
    const marker = cmuxSessionMarker('s-two')
    const { runner } = scripted((argv) =>
      argv[0] === 'sessions'
        ? ok(
            JSON.stringify({
              sessions: [
                { agent: 'claude', cwd: '/w', workspace_id: 'W1', surface_id: 'S1' },
                { agent: 'claude', cwd: '/w', workspace_id: 'W2', surface_id: 'S2' },
              ],
            }),
          )
        : ok(
            JSON.stringify([
              { ref: 'W1', cwd: '/w', description: cmuxSessionMarker('s-one') },
              { ref: 'W2', cwd: '/w', description: marker },
            ]),
          ),
    )
    const host = makeCmuxHost({ runner })
    expect(host.find!({ cwd: '/w', sessionId: 's-two' }).map((f) => f.handle)).toEqual(['W2/S2'])
    expect(host.find!({ cwd: '/w' }).map((f) => f.handle)).toEqual(['W1/S1', 'W2/S2'])
  })

  test('find with an unmarked session id falls back to cwd', () => {
    const { runner } = scripted((argv) => (argv[0] === 'sessions' ? ok(sessionsJson) : ok('[]')))
    expect(
      makeCmuxHost({ runner }).find!({ cwd: '/w', sessionId: 'nobody' }).map((f) => f.handle),
    ).toEqual(['W1/S1', 'W3'])
  })

  test("find with a session id never falls back onto another session's workspace", () => {
    const { runner } = scripted((argv) =>
      argv[0] === 'sessions'
        ? ok(
            JSON.stringify({
              sessions: [{ agent: 'claude', cwd: '/w', workspace_id: 'W1', surface_id: 'S1' }],
            }),
          )
        : ok(JSON.stringify([{ ref: 'W1', cwd: '/w', description: cmuxSessionMarker('s-one') }])),
    )
    const host = makeCmuxHost({ runner })
    expect(host.find!({ cwd: '/w', sessionId: 's-two' })).toEqual([])
    expect(host.close!({ cwd: '/w', sessionId: 's-two' })).toBe(false)
  })

  test("find returns the session's own listed workspace over an unmarked store row", () => {
    const { runner } = scripted((argv) =>
      argv[0] === 'sessions'
        ? ok(
            JSON.stringify({
              sessions: [{ agent: 'claude', cwd: '/w', workspace_id: 'W3', surface_id: 'S3' }],
            }),
          )
        : ok(JSON.stringify([{ ref: 'W1', cwd: '/w', description: cmuxSessionMarker('s-two') }])),
    )
    const host = makeCmuxHost({ runner })
    expect(host.find!({ cwd: '/w', sessionId: 's-two' }).map((f) => f.handle)).toEqual(['W1'])
    expect(host.send!({ cwd: '/w', sessionId: 's-two', text: 'x' }).accepted).toBe(false)
  })

  test('a session id with the workspace list denied still needs exactly one agent row', () => {
    const { runner } = scripted((argv) =>
      argv[0] === 'sessions'
        ? ok(
            JSON.stringify({
              sessions: [
                { agent: 'claude', cwd: '/w', workspace_id: 'W1', surface_id: 'S1' },
                { agent: 'claude', cwd: '/w', workspace_id: 'W2', surface_id: 'S2' },
              ],
            }),
          )
        : denied,
    )
    const host = makeCmuxHost({ runner })
    expect(host.send!({ cwd: '/w', sessionId: 's-x', text: 'x' }).accepted).toBe(false)
    expect(host.close!({ cwd: '/w', sessionId: 's-x' })).toBe(false)
  })

  test('binary null runs nothing', () => {
    const { runner, calls } = scripted(() => ok())
    const host = makeCmuxHost({ binary: null, runner })
    expect(host.find!({ cwd: '/w' })).toEqual([])
    expect(host.send!({ cwd: '/w', text: 'x' }).accepted).toBe(false)
    expect(host.close!({ cwd: '/w' })).toBe(false)
    expect(() =>
      host.session!({ cwd: '/w', harness: 'claude', binary: 'claude', prompt: 'p', title: 't' }),
    ).toThrow()
    expect(calls).toEqual([])
  })

  test('find joins a workspace listed by ref to a stored id', () => {
    const { runner } = scripted((argv) =>
      argv[0] === 'sessions'
        ? ok(
            JSON.stringify({
              sessions: [{ agent: 'claude', cwd: '/w', workspace_id: 'W1', surface_id: 'S1' }],
            }),
          )
        : ok(
            JSON.stringify([
              { ref: 'workspace:1', id: 'W1', cwd: '/w', description: cmuxSessionMarker('s-one') },
            ]),
          ),
    )
    expect(
      makeCmuxHost({ runner }).find!({ cwd: '/w', sessionId: 's-one' }).map((f) => f.handle),
    ).toEqual(['W1/S1'])
  })

  // The shared cases are JSON, which holds neither number.
  test('progress refuses NaN without asking cmux, and writes a negative zero as 0', () => {
    const { runner, calls } = scripted(() => ok())
    expect(makeCmuxHost({ runner }).progress!({ cwd: '/w' }, { fraction: Number.NaN })).toBe(false)
    expect(calls).toEqual([])
    expect(cmuxSetProgressArgv('W1/S1', -0)[1]).toBe('0')
    expect(cmuxSetProgressArgv('W1/S1', -0.00001)[1]).toBe('0')
  })
})
