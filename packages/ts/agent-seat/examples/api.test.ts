/**
 * One short example per stable export that the README and guide examples do not already use.
 * Fake command runners stand in for every app CLI, so nothing here starts an app.
 */
import { mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CommandResult, CommandRunner, StreamRunner } from '@osdlc/command-seam'
import { describe, expect, test } from 'vitest'

import {
  CLAUDE_HOOK_EVENTS,
  ClaudeSessionFlagsSchema,
  HC_SESSION_LABEL,
  HarnessSchema,
  HostNameSchema,
  ORCA_BUNDLED_CLI,
  SESSION_ID_ENV,
  checkFocus,
  focusParts,
  claudeHookSettings,
  claudeResumeArgv,
  claudeSessionArgv,
  codexSessionsDir,
  commandArgv,
  commandLine,
  ensureWorkspace,
  envPrefixLine,
  findCodexSessionId,
  hasInteractiveArgv,
  harnessArgv,
  harnessAvailable,
  harnessNativeSend,
  harnessOrNull,
  hcCoreState,
  hcListRequest,
  herdrAppLsArgv,
  hcSpaceId,
  hostRegistry,
  conversationIdFromArgv,
  listHarnessProcesses,
  lsofCwdArgv,
  psEnvironmentArgv,
  psProcessTableArgv,
  hostRegistryDir,
  tmuxRunSessionName,
  makeCmuxHost,
  makeHerdrAppHost,
  makeHerdrHost,
  makeOrcaHost,
  makeOttyHost,
  makeTerminalAppOpener,
  makeTerminalHost,
  makeTmuxHost,
  makeWeztermHost,
  makeWindowHost,
  notFocused,
  onPath,
  parseRolloutMeta,
  requirePart,
  terminalAppArgv,
  terminalHost,
  tryFocus,
  walkRolloutFiles,
  windowHost,
  windowShellCommand,
  withEnv,
  wrapperSession,
  type ClaudeLaunchFlags,
  type ClaudeSessionFlags,
  type CommandRequest,
  type FindQuery,
  type FocusFailure,
  type FocusFailureKind,
  type FocusResult,
  type FoundSession,
  type HarnessProcess,
  type HarnessProcessListing,
  type ListHarnessProcessesOptions,
  type HcCoreState,
  type Harness,
  type Host,
  type HostName,
  type HostPart,
  type HostParts,
  type HostRegistryOptions,
  type HostStateOptions,
  type NativeSendResult,
  type OpenedWorkspace,
  type OpenWorkspaceQuery,
  type SendReceipt,
  type SendRequest,
  type SessionListing,
  type WindowOpener,
  type SessionRequest,
  type WaitRequest,
} from '@osdlc/agent-seat'

const tempDir = (prefix: string) => mkdtempSync(join(tmpdir(), `agent-seat-${prefix}-`))
const ok = (stdout = ''): CommandResult => ({ exitCode: 0, stdout, stderr: '' })
const failed = (stderr = 'boom'): CommandResult => ({ exitCode: 1, stdout: '', stderr })

/** A runner that records every argv and answers from `reply` (default: success, no output). */
function recorder(reply: (argv: string[]) => CommandResult = () => ok()) {
  const calls: string[][] = []
  const runner: CommandRunner = {
    run: (argv) => {
      calls.push(argv)
      return reply(argv)
    },
  }
  return { runner, calls }
}

describe('contract', () => {
  test('HostNameSchema validates a host name from config', () => {
    const name: HostName = HostNameSchema.parse('wezterm')
    expect(name).toBe('wezterm')
    expect(HostNameSchema.safeParse('emacs').success).toBe(false)
  })

  test('onPath says whether a binary is on PATH', () => {
    expect(onPath('node')).toBe(true)
    expect(onPath('no-such-binary-for-agent-seat')).toBe(false)
  })

  test('the request and result types a host part takes and returns', () => {
    const wait: WaitRequest = { runId: 'nightly', timeoutMs: 60_000 }
    const session: SessionRequest = {
      cwd: '/work/repo',
      harness: 'claude',
      binary: 'claude',
      prompt: 'Fix the build.',
      title: 'fix build',
      sessionId: 'fix-build',
      wait,
    }
    const command: CommandRequest = { cwd: '/work/repo', argv: ['npm', 'test'], title: 'tests' }
    const query: FindQuery = { cwd: session.cwd, sessionId: session.sessionId }
    const send: SendRequest = { ...query, text: 'Try again.', harness: 'claude' }
    const receipt: SendReceipt = { accepted: true, ack: false, uncertain: true }
    const found: FoundSession = {
      cwd: query.cwd,
      harness: null,
      alive: true,
      lastOutputAt: null,
      handle: 'pane-1',
    }
    expect([command.argv[0], send.text, receipt.uncertain, found.handle]).toEqual([
      'npm',
      'Try again.',
      true,
      'pane-1',
    ])
  })

  test('a HostPart names the part requirePart returns, typed as HostParts[part]', () => {
    const host: Host = {
      name: 'tmux',
      platforms: 'all',
      available: () => true,
      focus: () => true,
    }
    const part: HostPart = 'focus'
    const focus: HostParts['focus'] = requirePart(host, part)
    expect(focus({ cwd: '/work/repo' })).toBe(true)
  })

  test('ensureWorkspace opens a workspace only when enabled and the host can', () => {
    const asked: OpenWorkspaceQuery[] = []
    const host: Host = {
      name: 'vscode',
      platforms: 'all',
      available: () => true,
      openWorkspace(query): OpenedWorkspace {
        asked.push(query)
        query.notice?.(`opening ${query.cwd}...`)
        return { root: '/work', opened: true }
      },
    }
    const notices: string[] = []
    ensureWorkspace(host, '/work/repo', false, (line) => notices.push(line))
    expect(asked).toEqual([])
    ensureWorkspace(host, '/work/repo', true, (line) => notices.push(line))
    expect(asked.map((q) => q.cwd)).toEqual(['/work/repo'])
    expect(notices).toEqual(['opening /work/repo...'])
    // A host without the part is left alone.
    const bare: Host = { name: 'tmux', platforms: 'all', available: () => true }
    expect(() => ensureWorkspace(bare, '/w', true, () => {})).not.toThrow()
  })
})

describe('registry and state', () => {
  test('hostRegistry puts stateful hosts under <runtimeDir>/hosts/<name>', () => {
    const runtimeDir = tempDir('registry')
    const opts: HostRegistryOptions = { runtimeDir, repoRoot: '/work/repo' }
    const hosts = hostRegistry(opts)
    expect(Object.keys(hosts).sort()).toEqual(
      [
        'cmux',
        'herdr',
        'herdr-app',
        'jetbrains',
        'orca',
        'otty',
        'terminal',
        'tmux',
        'vscode',
        'wezterm',
        'window',
      ].sort(),
    )
    expect(hostRegistryDir(runtimeDir, 'herdr')).toBe(join(runtimeDir, 'hosts', 'herdr'))
  })

  test('HostStateOptions: give a runtimeDir, or a registryDir that is used as is', () => {
    const runtimeDir = tempDir('state')
    const registryDir = join(runtimeDir, 'panes')
    const byRuntime: HostStateOptions = { runtimeDir }
    const byRegistry: HostStateOptions = { registryDir }
    expect(makeHerdrHost(byRuntime).name).toBe('herdr')

    // The pane a launch opened is remembered in registryDir, so a later find by session id
    // reaches that pane even though the cwd matches several.
    const { runner } = recorder((argv) => {
      if (argv.includes('create')) return ok('{"result":{"root_pane":{"pane_id":"p1"}}}')
      if (argv.includes('list'))
        return ok(
          JSON.stringify({
            result: {
              panes: [
                {
                  pane_id: 'p1',
                  tab_id: 't1',
                  workspace_id: 'w1',
                  cwd: '/work/repo',
                  agent: 'claude',
                },
                {
                  pane_id: 'p2',
                  tab_id: 't2',
                  workspace_id: 'w2',
                  cwd: '/work/repo',
                  agent: 'codex',
                },
              ],
            },
          }),
        )
      return ok()
    })
    const herdr = makeHerdrHost({ ...byRegistry, runner, available: () => true })
    requirePart(
      herdr,
      'terminal',
    )({
      cwd: '/work/repo',
      argv: ['claude'],
      title: 'review',
      sessionId: 'review-1',
    })
    expect(readdirSync(registryDir).length).toBeGreaterThan(0)
    const found = requirePart(herdr, 'find')({ cwd: '/work/repo', sessionId: 'review-1' })
    expect(found.map((s) => s.handle)).toEqual(['p1'])
  })
})

describe('terminal host', () => {
  test('makeTerminalHost runs the command here through a stream runner and returns its exit code', () => {
    const runs: { binary: string; argv: string[]; cwd: string | undefined }[] = []
    const streamRunner = (binary: string): StreamRunner => ({
      run: (argv, opts) => {
        runs.push({ binary, argv, cwd: opts.cwd })
        return { exitCode: 3 }
      },
    })
    const host = makeTerminalHost({ streamRunner })
    expect(host.available()).toBe(true)
    // `node` is on PATH wherever these tests run; the fake runner never starts it.
    const code = requirePart(
      host,
      'terminal',
    )({ cwd: '/work/repo', argv: ['node', '-v'], title: 't' })
    expect(code).toBe(3)
    expect(runs).toEqual([{ binary: 'node', argv: ['-v'], cwd: '/work/repo' }])
    expect(() => requirePart(host, 'terminal')({ cwd: '/w', argv: [], title: 't' })).toThrow(
      'empty argv',
    )
  })

  test("a session in the terminal host runs in the caller's terminal and returns its exit code", () => {
    const runs: string[][] = []
    const host = makeTerminalHost({
      streamRunner: (binary) => ({
        run: (argv) => {
          runs.push([binary, ...argv])
          return { exitCode: 0 }
        },
      }),
    })
    const result = requirePart(
      host,
      'session',
    )({
      cwd: '/work/repo',
      harness: 'pi',
      binary: 'node',
      prompt: 'hello',
      title: 't',
    })
    expect(result.exitCode).toBe(0)
    expect(result.harnessSessionId).toBeNull()
    expect(runs).toEqual([['node', '--', 'hello']])
  })

  test('terminalHost is the production instance, available everywhere', () => {
    expect(terminalHost.name).toBe('terminal')
    expect(terminalHost.platforms).toBe('all')
    expect(terminalHost.available()).toBe(true)
  })
})

describe('cmux host', () => {
  test('a workspace is created without taking focus, and found again by cwd', () => {
    const { runner, calls } = recorder((argv) =>
      argv[0] === 'sessions'
        ? ok(
            JSON.stringify({
              sessions: [
                { agent: 'claude', cwd: '/work/repo', workspace_id: 'w1', surface_id: 's1' },
              ],
            }),
          )
        : ok(),
    )
    const cmux = makeCmuxHost({ runner, available: () => true })
    expect(cmux.available()).toBe(true)
    expect(
      requirePart(cmux, 'terminal')({ cwd: '/work/repo', argv: ['claude'], title: 'review' }),
    ).toBe(0)
    expect(calls[0]).toEqual([
      'workspace',
      'create',
      '--name',
      'review',
      '--cwd',
      '/work/repo',
      '--command',
      'claude',
      '--focus',
      'false',
    ])
    const [found] = requirePart(cmux, 'find')({ cwd: '/work/repo' })
    expect(found).toMatchObject({ harness: 'claude', alive: true, handle: 'w1/s1' })
  })

  test('send refuses text cmux would type as a key press', () => {
    const cmux = makeCmuxHost({ runner: recorder().runner })
    const receipt = requirePart(cmux, 'send')({ cwd: '/work/repo', text: 'line one\nline two' })
    expect(receipt).toEqual({ accepted: false, ack: false })
  })
})

describe('herdr host', () => {
  test('a launch creates a workspace, then runs the command in its root pane', () => {
    const { runner, calls } = recorder((argv) =>
      argv.includes('create') ? ok('{"result":{"root_pane":{"pane_id":"p1"}}}') : ok(),
    )
    const herdr = makeHerdrHost({
      runtimeDir: tempDir('herdr'),
      runner,
      session: 'work',
      available: () => true,
    })
    expect(herdr.acksSend).toBe(true)
    requirePart(herdr, 'terminal')({ cwd: '/work/repo', argv: ['claude', 'hi'], title: 'review' })
    expect(calls.map((c) => c.slice(0, 4))).toEqual([
      ['--session', 'work', 'workspace', 'create'],
      ['--session', 'work', 'pane', 'run'],
    ])
  })

  test("a failed launch throws with herdr's own error", () => {
    const herdr = makeHerdrHost({
      runtimeDir: tempDir('herdr'),
      runner: recorder(() => ({ ...failed(), stderr: '{"error":{"code":"server_not_running"}}' }))
        .runner,
    })
    expect(() =>
      requirePart(herdr, 'terminal')({ cwd: '/w', argv: ['claude'], title: 't' }),
    ).toThrow('herdr server is not running')
  })
})

describe('herdr-app host', () => {
  /** `hc connect` answers a `terminal.list` request with one JSON line. */
  const terminals = (...list: Record<string, unknown>[]) =>
    ok(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { terminals: list } }))

  test('a launch runs the command in a herdr-core terminal, labelled with the session id', () => {
    const { runner, calls } = recorder(() => ok('{"address":"t7","state":"live"}'))
    const app = makeHerdrAppHost({
      runner,
      available: () => true,
      // No `herdr-app` here: the terminal runs in the core and shows when a window opens.
      appAvailable: () => false,
    })
    expect(app.name).toBe('herdr-app')
    requirePart(
      app,
      'terminal',
    )({ cwd: '/work/repo', argv: ['claude', 'hi'], title: 'review', sessionId: 'pr-7' })
    expect(calls[0]?.slice(0, 11)).toEqual([
      'run',
      '--bg',
      '--json',
      '--no-parent',
      '--no-notify',
      '--cwd',
      '/work/repo',
      '--label',
      `${HC_SESSION_LABEL}=pr-7`,
      '--label',
      // The window shows the terminal in a space named after the folder.
      `herdr.space=${hcSpaceId('/work/repo')}`,
    ])
  })

  test('find reads the terminals in one call and reports the session each was opened for', () => {
    const { runner, calls } = recorder(() =>
      terminals({
        address: 't7',
        state: 'live',
        cwd: '/work/repo',
        labels: { [HC_SESSION_LABEL]: 'pr-7' },
        status: { app: 'claude-code', state: 'idle' },
      }),
    )
    // The window names the tab each terminal is in; `title` is that name.
    const window = recorder(() =>
      ok(
        JSON.stringify({
          spaces: [
            { id: 's1', tabs: [{ id: 'tb1', name: 'PR 7', terminals: [{ terminal: 't7' }] }] },
          ],
        }),
      ),
    )
    const app = makeHerdrAppHost({
      runner,
      appRunner: window.runner,
      appAvailable: () => true,
      coreState: () => 'running',
    })
    expect(JSON.parse(hcListRequest())).toMatchObject({ method: 'terminal.list' })
    expect(requirePart(app, 'find')({ cwd: '/elsewhere', sessionId: 'pr-7' })).toEqual([
      {
        cwd: '/elsewhere',
        harness: 'claude',
        alive: true,
        lastOutputAt: null,
        handle: 't7',
        sessionId: 'pr-7',
        title: 'PR 7',
        // The core reported no foreground process for this terminal.
        pid: null,
      },
    ])
    expect(calls).toEqual([['connect']])
    expect(window.calls).toEqual([herdrAppLsArgv()])
  })

  test('with no herdr-core running, reading parts answer "nothing" and never start one', () => {
    // hcCoreState looks for the core's socket; any `hc` command would start a core.
    const noCore = { HOME: tempDir('hc-home') }
    const state: HcCoreState = hcCoreState(undefined, noCore, 'darwin')
    expect(state).toBe('stopped')
    const { runner, calls } = recorder()
    const app = makeHerdrAppHost({ runner, coreState: () => state })
    expect(requirePart(app, 'find')({ cwd: '/work/repo' })).toEqual([])
    expect(requirePart(app, 'list')()).toEqual({ sessions: [], complete: true })
    expect(calls).toEqual([])
  })

  test('where the socket path is not known for sure, an empty listing is not complete', () => {
    // On Linux the paths come from the app's documentation only.
    const state = hcCoreState(undefined, { HOME: tempDir('hc-home') }, 'linux')
    expect(state).toBe('unknown')
    const app = makeHerdrAppHost({ runner: recorder().runner, coreState: () => state })
    expect(requirePart(app, 'list')()).toEqual({ sessions: [], complete: false })
  })
})

describe('bringing a session forward', () => {
  // A tmux that has one session, `sd-pr-7-…`, and answers every other call with success.
  const tmuxWith = (live: boolean, inside = true) =>
    makeTmuxHost({
      runner: recorder((argv) => (argv[0] === 'has-session' && !live ? failed() : ok())).runner,
      inside: () => inside,
    })
  const query = { cwd: '/work/repo', sessionId: 'pr-7' }

  test('tryFocus brings the session forward, or says why it did not', () => {
    const done: FocusResult = tryFocus(tmuxWith(true), query)
    expect(done).toEqual({ ok: true })
    // A failure has a kind to branch on and a message for the person.
    const missing = tryFocus(tmuxWith(false), query)
    const failure: FocusFailure | null = missing.ok ? null : missing.error
    expect(failure).toEqual({
      kind: 'not-found',
      message: "No session is open at /work/repo for session 'pr-7'.",
    })
    // The kind tells a caller what to offer next.
    const offer: Record<FocusFailureKind, string> = {
      'not-found': 'Open a session',
      'host-unavailable': 'Start the app, then retry',
      unsupported: 'Nothing to offer here',
      failed: 'Show what the host said',
    }
    expect(offer[failure!.kind]).toBe('Open a session')
    // A host with no focus part answers too, so a caller needs no requirePart first.
    expect(tryFocus(terminalHost, query)).toMatchObject({
      ok: false,
      error: { kind: 'unsupported' },
    })
  })

  test('checkFocus answers the same question and moves nothing on screen', () => {
    const { runner, calls } = recorder()
    const tmux = makeTmuxHost({ runner, inside: () => true })
    expect(checkFocus(tmux, query)).toEqual({ ok: true })
    expect(calls.some((argv) => argv[0] === 'switch-client')).toBe(false)
    // Outside tmux there is no client to switch: nothing to retry.
    expect(checkFocus(tmuxWith(true, false), query)).toMatchObject({
      error: { kind: 'unsupported' },
    })
  })

  test('a host of your own gets all three focus parts from one function', () => {
    const shown = new Set(['/work/repo'])
    const raised: string[] = []
    const mine: Host = {
      name: 'window',
      platforms: 'all',
      available: () => true,
      // `act` is false for canFocus: find the session, and stop before moving anything.
      ...focusParts((q, act) => {
        if (!shown.has(q.cwd)) return notFocused('not-found', `Nothing is open at ${q.cwd}.`)
        if (act) raised.push(q.cwd)
        return { ok: true, value: undefined }
      }),
    }
    expect(checkFocus(mine, query)).toEqual({ ok: true })
    expect(raised).toEqual([])
    expect(tryFocus(mine, query)).toEqual({ ok: true })
    expect(raised).toEqual(['/work/repo'])
    // The boolean part and the reason come from the same function, so they agree.
    expect(requirePart(mine, 'focus')({ cwd: '/elsewhere' })).toBe(false)
    expect(tryFocus(mine, { cwd: '/elsewhere' })).toEqual({
      ok: false,
      error: { kind: 'not-found', message: 'Nothing is open at /elsewhere.' },
    })
  })
})

describe('listing sessions', () => {
  test('list returns every session a host shows, and says whether that is all of them', () => {
    const sessions = [
      // name, pane dead, the session id (base64url), the pane's process and terminal, the
      // window's name, the folder it was opened in
      `sd-pr-7-4f1c2a9e\t0\t${Buffer.from('pr-7').toString('base64url')}\t501\t/dev/ttys001\tfix the build\t/work/repo`,
      `scratch\t0\t\t777\t/dev/ttys002\tzsh\t/home/me`,
    ].join('\n')
    const tmux = makeTmuxHost({ runner: recorder(() => ok(sessions)).runner })
    const listing: SessionListing = requirePart(tmux, 'list')()
    expect(listing.complete).toBe(true)
    expect(listing.sessions.map((s) => [s.handle, s.cwd, s.sessionId, s.title])).toEqual([
      // The title is the one shown now: the window's name, which a person can change.
      ['sd-pr-7-4f1c2a9e', '/work/repo', 'pr-7', 'fix the build'],
      ['scratch', '/home/me', null, 'zsh'],
    ])
  })

  test('complete is false when the host could not be read, so "none" is not concluded', () => {
    const orca = makeOrcaHost({
      binary: 'orca',
      runtimeDir: tempDir('orca-list'),
      runner: recorder(() => failed('Orca is not running')).runner,
    })
    expect(requirePart(orca, 'list')()).toEqual({ sessions: [], complete: false })
  })

  test('a session finds its own id in SESSION_ID_ENV', () => {
    expect(SESSION_ID_ENV).toBe('AGENT_SEAT_SESSION_ID')
    const req: CommandRequest = { cwd: '/w', argv: ['claude'], title: 't', sessionId: 'pr-7' }
    // A host that runs the argv itself puts the variable under `env`.
    expect(commandArgv(req, 'linux')).toEqual(['env', 'AGENT_SEAT_SESSION_ID=pr-7', 'claude'])
    // A host that types a line into the person's shell uses a plain prefix, so a `claude`
    // that is a shell alias or function still runs.
    expect(commandLine(req, 'linux')).toBe('AGENT_SEAT_SESSION_ID=pr-7 claude')
  })
})

describe('orca host', () => {
  test('ORCA_BUNDLED_CLI is where the app keeps its CLI, used when orca is not on PATH', () => {
    expect(ORCA_BUNDLED_CLI).toBe('/Applications/Orca.app/Contents/Resources/bin/orca')
  })

  test('an explicit binary opens a terminal and remembers it for the session id', () => {
    const { runner, calls } = recorder((argv) =>
      argv[1] === 'create'
        ? ok('{"result":{"terminal":{"handle":"term_1"}}}')
        : argv[1] === 'list'
          ? ok(
              JSON.stringify({
                result: {
                  terminals: [{ handle: 'term_1', agentIdentity: 'claude', writable: true }],
                },
              }),
            )
          : ok(),
    )
    const orca = makeOrcaHost({
      runtimeDir: tempDir('orca'),
      binary: '/opt/orca/bin/orca',
      runner,
    })
    expect(orca.available()).toBe(true)
    requirePart(
      orca,
      'terminal',
    )({
      cwd: '/work/repo',
      argv: ['claude'],
      title: 'review',
      sessionId: 'review-1',
    })
    expect(calls[0]!.slice(0, 4)).toEqual(['terminal', 'create', '--worktree', 'path:/work/repo'])
    const [found] = requirePart(orca, 'find')({ cwd: '/work/repo', sessionId: 'review-1' })
    expect(found).toMatchObject({ handle: 'term_1', harness: 'claude', alive: true })
  })

  test('binary: null means Orca is not installed', () => {
    const orca = makeOrcaHost({ runtimeDir: tempDir('orca'), binary: null })
    expect(orca.available()).toBe(false)
    expect(requirePart(orca, 'send')({ cwd: '/w', text: 'hi' })).toEqual({
      accepted: false,
      ack: false,
    })
  })
})

describe('otty host', () => {
  test('a tab is tagged in its title so a later find recognises it', () => {
    const { runner, calls } = recorder((argv) =>
      argv[1] === 'list'
        ? ok(JSON.stringify([{ id: 'pane-7', title: 'review [sd-i-review-1-d7071d09]' }]))
        : ok(),
    )
    const otty = makeOttyHost({ runner, available: () => true })
    expect(otty.available()).toBe(true)
    requirePart(
      otty,
      'terminal',
    )({
      cwd: '/work/repo',
      argv: ['claude'],
      title: 'review',
      sessionId: 'review-1',
    })
    expect(calls[0]!.slice(0, 2)).toEqual(['tab', 'new'])
    expect(calls[0]!.join(' ')).toMatch(/--title review \[sd-i-review-1-[0-9a-f]{8}\]/)
    expect(makeOttyHost().name).toBe('otty')
  })
})

describe('window host', () => {
  test('a command opens in a new window and the call returns at once', () => {
    const { runner, calls } = recorder(() => ok())
    const window = makeWindowHost({ runner })
    requirePart(window, 'terminal')({ cwd: '/work/repo', argv: ['claude'], title: 'review' })
    expect(calls[0]).toContain('do script "cd /work/repo && claude"')
    expect(windowShellCommand({ cwd: '/w', argv: ['ls'], title: 't' })).toBe('cd /w && ls')
    expect(terminalAppArgv('ls', { focus: false })).not.toContain('activate')
    expect(makeTerminalAppOpener({ exists: () => false }).available()).toBe(false)
    expect(windowHost.name).toBe('window')
  })

  test('a caller-supplied opener launches another app', () => {
    const { runner, calls } = recorder(() => ok())
    const opener: WindowOpener = {
      available: () => true,
      argv: (shellCommand) => ['open-in-iterm', shellCommand],
    }
    requirePart(
      makeWindowHost({ runner, opener }),
      'terminal',
    )({
      cwd: '/w',
      argv: ['claude'],
      title: 't',
    })
    expect(calls[0]).toEqual(['cd /w && claude'])
  })
})

describe('wezterm host', () => {
  test('a pane is spawned with the command after --, and send needs a pane this host spawned', () => {
    const { runner, calls } = recorder((argv) => (argv[1] === 'spawn' ? ok('12\n') : ok('[]')))
    const wezterm = makeWeztermHost({
      runtimeDir: tempDir('wezterm'),
      runner,
      platform: 'linux',
      available: () => true,
    })
    expect(wezterm.available()).toBe(true)
    expect(
      requirePart(wezterm, 'terminal')({ cwd: '/work/repo', argv: ['claude'], title: 't' }),
    ).toBe(0)
    expect(calls[0]).toEqual(['cli', 'spawn', '--cwd', '/work/repo', '--', 'claude'])
    // The listing does not show pane 12 on a tty this host recorded, so nothing is typed.
    expect(requirePart(wezterm, 'send')({ cwd: '/work/repo', text: 'hi' })).toEqual({
      accepted: false,
      ack: false,
    })
  })
})

describe('harness argv and Claude flags', () => {
  test('harnessArgv builds the bare CLI with the prompt guarded behind --', () => {
    const harness: Harness = 'codex'
    expect(harnessArgv(harness, 'codex', '-rf is not a flag')).toEqual([
      'codex',
      '--',
      '-rf is not a flag',
    ])
    expect(harnessArgv('opencode', 'opencode', 'hi')).toEqual(['opencode', '--prompt=hi'])
    expect(harnessArgv('pi', 'pi', 'hi', {}, {}, ['--session-id', 'abc'])).toEqual([
      'pi',
      '--session-id',
      'abc',
      '--',
      'hi',
    ])
    expect(() => harnessArgv('antigravity', 'agy', 'hi')).toThrow(
      "'antigravity' has no interactive launch",
    )
  })

  test('hasInteractiveArgv, harnessOrNull and HarnessSchema name the harnesses', () => {
    expect(hasInteractiveArgv('claude')).toBe(true)
    expect(hasInteractiveArgv('antigravity')).toBe(false)
    expect(harnessOrNull('codex')).toBe('codex')
    // A binary name or other alias maps to its harness id.
    expect(harnessOrNull('cursor-agent')).toBe('cursor')
    expect(harnessOrNull('my-own-tool')).toBeNull()
    // A schema accepts any tool id, including one the caller declares.
    expect(HarnessSchema.parse('my-own-tool')).toBe('my-own-tool')
    expect(HarnessSchema.safeParse('My Tool').success).toBe(false)
  })

  test('harnessAvailable looks the binary up on PATH', () => {
    expect(harnessAvailable('claude', 'node')).toBe(true)
    expect(harnessAvailable('claude', 'no-such-claude-binary')).toBe(false)
  })

  test('claudeSessionArgv presets the session id and pins the system prompt', () => {
    const flags: ClaudeLaunchFlags = {
      harnessSessionId: '6f1c0000-0000-4000-8000-000000000001',
      appendSystemPrompt: 'Be brief.',
    }
    expect(claudeSessionArgv(flags)).toEqual([
      '--session-id',
      '6f1c0000-0000-4000-8000-000000000001',
      '--append-system-prompt',
      'Be brief.',
    ])
    expect(harnessArgv('claude', 'claude', 'go', flags)).toEqual([
      'claude',
      ...claudeSessionArgv(flags),
      '--',
      'go',
    ])
  })

  test('claudeResumeArgv keeps the launch flags on a resume', () => {
    const flags: ClaudeSessionFlags = { appendSystemPrompt: 'Be brief.' }
    expect(claudeResumeArgv('abc-123', flags)).toEqual([
      '--resume=abc-123',
      '--append-system-prompt',
      'Be brief.',
    ])
    expect(claudeResumeArgv('abc-123')).toEqual(['--resume=abc-123'])
  })

  test('ClaudeSessionFlagsSchema validates the flags stored on a session record', () => {
    const flags = ClaudeSessionFlagsSchema.parse({ hookCommand: 'my-tool hook --harness claude' })
    expect(flags.hookCommand).toBe('my-tool hook --harness claude')
    expect(ClaudeSessionFlagsSchema.safeParse({ appendSystemPrompt: 5 }).success).toBe(false)
  })

  test('claudeHookSettings subscribes the command to every hook event', () => {
    const { hooks } = claudeHookSettings('my-tool hook --harness claude')
    expect(Object.keys(hooks)).toEqual(Object.keys(CLAUDE_HOOK_EVENTS))
    expect(CLAUDE_HOOK_EVENTS.SessionEnd.async).toBe(false)
    expect(hooks['SessionEnd']).toEqual([
      { hooks: [{ type: 'command', command: 'my-tool hook --harness claude', timeout: 10 }] },
    ])
    // With hookCommand set, a launch carries the settings in one --settings value.
    const argv = claudeSessionArgv({ hookCommand: 'my-tool hook' })
    expect(argv[0]).toBe('--settings')
    expect(JSON.parse(argv[1]!)).toEqual(claudeHookSettings('my-tool hook'))
  })

  test('withEnv prefixes the argv with env so the vars reach the process', () => {
    expect(withEnv(['claude', 'hi'], { MODE: 'review', TOKEN: undefined }, 'linux')).toEqual([
      'env',
      '-u',
      'TOKEN',
      'MODE=review',
      'claude',
      'hi',
    ])
    expect(withEnv(['claude'], undefined)).toEqual(['claude'])
  })

  test('commandArgv runs a CommandRequest under its env, as a workspace shell needs', () => {
    expect(commandArgv({ argv: ['zsh'], env: { TAG: 'pr-7' } }, 'linux')).toEqual([
      'env',
      'TAG=pr-7',
      'zsh',
    ])
  })

  test('envPrefixLine is the plain K=V prefix, so a shell function or alias still runs', () => {
    expect(envPrefixLine(['claude', 'hi there'], { MODE: 'review' }, 'linux')).toBe(
      "MODE=review claude 'hi there'",
    )
  })

  test('wrapperSession is the body of a host session(): argv under env, then the id lookup', () => {
    const opened: CommandRequest[] = []
    const req: SessionRequest = {
      cwd: '/work/repo',
      harness: 'claude',
      binary: 'claude',
      prompt: 'go',
      title: 'review',
      env: { MODE: 'review' },
      wrap: ['my-wrapper', 'run', '--'],
    }
    const result = wrapperSession(
      (r) => {
        opened.push(r)
        return 0
      },
      req,
      { hostWaited: true },
    )
    expect(result).toEqual({ exitCode: 0, harnessSessionId: null })
    expect(opened[0]!.argv).toEqual([
      'env',
      'MODE=review',
      'my-wrapper',
      'run',
      '--',
      'claude',
      '--',
      'go',
    ])
    expect(opened[0]!.title).toBe('review')
  })

  test('harnessNativeSend queues into a codex thread; other harnesses have no such route', () => {
    const { runner, calls } = recorder()
    const result: NativeSendResult | null = harnessNativeSend('codex', 'thread-1', 'continue', {
      runner,
    })
    expect(result).toEqual({ accepted: true, ack: false })
    expect(calls).toEqual([['queue', '--thread', 'thread-1', '--message', 'continue']])
    expect(harnessNativeSend('claude', 'id', 'hi', { runner })).toBeNull()
  })
})

describe('codex session ids', () => {
  /** A rollout file name stamped with `ms` in local time, as codex names one. */
  function rolloutName(ms: number, id: string): string {
    const d = new Date(ms)
    const p = (n: number) => String(n).padStart(2, '0')
    const date = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
    const time = `${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`
    return `rollout-${date}T${time}-${id}.jsonl`
  }
  const firstLine = (sessionId: string, cwd: string) =>
    `${JSON.stringify({ type: 'session_meta', payload: { session_id: sessionId, cwd } })}\n`

  test('codexSessionsDir is <codex home>/sessions', () => {
    expect(codexSessionsDir('/tmp/codex-home')).toBe(join('/tmp/codex-home', 'sessions'))
    expect(codexSessionsDir()).toMatch(/\.codex[\\/]sessions$/)
  })

  test('parseRolloutMeta reads the cwd and session id off the first line', () => {
    expect(parseRolloutMeta(firstLine('sid-1', '/work/repo'))).toEqual({
      cwd: '/work/repo',
      sessionId: 'sid-1',
    })
    expect(parseRolloutMeta('not json')).toBeNull()
    expect(parseRolloutMeta('')).toBeNull()
  })

  test('walkRolloutFiles and findCodexSessionId read a fake codex home', () => {
    const codexHome = tempDir('codex')
    const sinceMs = Date.now()
    // codex files a rollout under its local date, `sessions/<yyyy>/<mm>/<dd>/`.
    const day = new Date(sinceMs)
    const p = (n: number) => String(n).padStart(2, '0')
    const dayDir = join(
      codexSessionsDir(codexHome),
      String(day.getFullYear()),
      p(day.getMonth() + 1),
      p(day.getDate()),
    )
    mkdirSync(dayDir, { recursive: true })
    const ours = join(dayDir, rolloutName(sinceMs, 'ours'))
    const theirs = join(dayDir, rolloutName(sinceMs, 'theirs'))
    writeFileSync(ours, firstLine('our-id', '/work/repo'))
    writeFileSync(theirs, firstLine('their-id', '/work/other'))
    writeFileSync(join(dayDir, 'notes.txt'), 'not a rollout')
    // Later files win: make ours the newest.
    utimesSync(ours, new Date(sinceMs + 1_000), new Date(sinceMs + 1_000))

    expect(walkRolloutFiles(codexSessionsDir(codexHome)).sort()).toEqual([ours, theirs].sort())
    expect(walkRolloutFiles(join(codexHome, 'missing'))).toEqual([])
    expect(findCodexSessionId(sinceMs, '/work/repo', { codexHome })).toBe('our-id')
    expect(findCodexSessionId(sinceMs, '/work/none', { codexHome })).toBeNull()
  })
})

describe('receipts', () => {
  test('a receipt tells delivered, unconfirmed and unknown apart', () => {
    const cmuxLike = makeCmuxHost({ runner: recorder().runner })
    const refused: SendReceipt = requirePart(cmuxLike, 'send')({ cwd: '/w', text: 'a\nb' })
    const unconfirmed: SendReceipt = { accepted: true, ack: false }
    const delivered: SendReceipt = { accepted: true, ack: true }
    const unknown: SendReceipt = { accepted: true, ack: false, uncertain: true }
    const verdict = (r: SendReceipt) =>
      !r.accepted
        ? 'try the next route'
        : r.ack
          ? 'delivered'
          : r.uncertain
            ? 'do not resend'
            : 'unconfirmed'
    expect([refused, unconfirmed, delivered, unknown].map(verdict)).toEqual([
      'try the next route',
      'unconfirmed',
      'delivered',
      'do not resend',
    ])
  })

  test('a Host declares whether its send confirms input', () => {
    const hosts = hostRegistry({ runtimeDir: tempDir('receipts') })
    const acking: HostName[] = (Object.keys(hosts) as HostName[]).filter((n) => hosts[n].acksSend)
    expect(acking.sort()).toEqual(['herdr', 'herdr-app', 'orca'])
  })
})

describe('tmuxRunSessionName', () => {
  test('a run id names the session a person attaches to', () => {
    expect(tmuxRunSessionName('run 7')).toBe('sd-run_7')
    expect(tmuxRunSessionName('run-7', 'abc')).toMatch(/^sd-run-7-/)
  })
})

describe('harness processes', () => {
  const ID = '0b9f6c1e-2a4d-4c8e-9f3a-7d5e1b2c3a4f'
  // A macOS machine with two harness processes: one in a tmux pane, one in a plain terminal.
  const table = [
    '  500     1 ttys001  -zsh',
    `  501   500 ttys001  claude --session-id ${ID}`,
    '  900     1 ttys007  codex',
  ].join('\n')
  const machine: ListHarnessProcessesOptions = {
    platform: 'darwin',
    ps: {
      run: (argv) =>
        argv[0] === '-A'
          ? ok(table)
          : ok(
              `501 claude --session-id ${ID} AGENT_SEAT_SESSION_ID=pr-7 HOME=/h\n900 codex HOME=/h`,
            ),
    },
    lsof: { run: () => ok('p501\nfcwd\nn/work/repo\np900\nfcwd\nn/work/other\n') },
    readText: () => null,
    home: '/h',
    env: {},
  }

  test('listHarnessProcesses lists every harness process, whatever started it', () => {
    const listing: HarnessProcessListing = listHarnessProcesses(machine)
    expect(listing.complete).toBe(true)
    const [mine, theirs]: HarnessProcess[] = listing.processes
    expect(mine).toEqual({
      harness: 'claude',
      pid: 501,
      ppid: 500,
      cwd: '/work/repo',
      tty: '/dev/ttys001',
      // The harness's own id for the conversation, and the id this package opened it for.
      conversationId: ID,
      sessionId: 'pr-7',
    })
    // A codex a person started by hand: no host opened it, and it is still listed.
    expect(theirs).toMatchObject({ harness: 'codex', cwd: '/work/other', sessionId: null })
  })

  test('with a host, a session has the processes in its pane and a process has its pane', () => {
    const sessions = `sd-pr-7-4f1c2a9e\t0\t${Buffer.from('pr-7').toString('base64url')}\t500\t/dev/ttys001\tclaude\t/work/repo`
    const tmux = makeTmuxHost({
      runner: recorder(() => ok(sessions)).runner,
      available: () => true,
    })
    const { processes, hosts } = listHarnessProcesses({ ...machine, hosts: [tmux] })
    expect(processes.map((p) => [p.harness, p.host, p.handle])).toEqual([
      ['claude', 'tmux', 'sd-pr-7-4f1c2a9e'],
      ['codex', undefined, undefined],
    ])
    expect(hosts['tmux']?.sessions[0]?.processes?.map((p) => p.pid)).toEqual([501])
    // The sessions nobody's host shows: the ones a supervisor would otherwise open twice.
    expect(processes.filter((p) => p.host === undefined).map((p) => p.cwd)).toEqual(['/work/other'])
  })

  test('the commands it runs, and the id it reads from a command line', () => {
    expect(psProcessTableArgv()).toEqual(['-A', '-ww', '-o', 'pid=,ppid=,tty=,args='])
    expect(psEnvironmentArgv([501, 900])).toEqual([
      '-E',
      '-ww',
      '-o',
      'pid=,args=',
      '-p',
      '501,900',
    ])
    expect(lsofCwdArgv([501, 900])).toEqual(['-a', '-d', 'cwd', '-p', '501,900', '-Fpn'])
    expect(conversationIdFromArgv('claude', ['claude', '--resume', ID])).toBe(ID)
    expect(conversationIdFromArgv('claude', ['claude'])).toBeNull()
  })
})
