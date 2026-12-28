/**
 * Runs the agent-seat conformance suite's cases against this package.
 *
 * The suite is `packages/conformance/agent-seat/`, one file per section
 * (`packages/conformance/agent-seat/host_tmux.json` and so on), and this
 * package is its reference implementation. `conformance-write.ts` calls
 * {@link run} to write each case's `expect` or `error`, and
 * `conformance.test.ts` calls it to check them, so the two cannot drift.
 *
 * A host case drives one host through a scripted fake runner: the script
 * answers each command line by its argv, and the case records every command
 * the host ran, the files it left in the runtime directory and what each
 * part returned. Nothing real spawns, except the `terminal` host's PATH check.
 * Dates are read in UTC: this module sets `process.env.TZ` first.
 *
 * Paths that differ per machine are written as placeholders: `$RUNTIME` for
 * the case's runtime directory (inputs may use it too), `$TMP` for the
 * system temp directory, `$CWD` for this process's directory, `$HOME` and
 * `$UID`.
 *
 * An error this package throws untyped becomes a snake_case kind here
 * (`errorKind`); the suite README lists them.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'

import {
  asAsync,
  type CommandResult,
  type CommandRunner,
  type StreamResult,
  type StreamRunner,
} from '@osdlc/command-seam'

import {
  HOST_NAMES,
  HostPartMissing,
  WAIT_TIMEOUT_EXIT,
  checkFocus,
  hostCanWait,
  requirePart,
  supportsPlatform,
  tryFocus,
  type CommandRequest,
  type Host,
  type HostName,
  type HostPart,
} from '../src/contract.ts'
import {
  commandArgv,
  commandLine,
  envPrefixLine,
  SESSION_ID_ENV,
  withEnv,
} from '../src/command-line.ts'
import {
  HarnessSchema,
  ROLLOUT_CREATED_MARGIN_MS,
  SESSION_ID_WAIT_MS,
  codexSessionsDir,
  findCodexSessionId,
  harnessArgv,
  harnessNativeSend,
  newestRolloutSessionIdSince,
  parseRolloutMeta,
  rolloutCreatedMs,
  rolloutDayDirs,
  rolloutNameTimeMs,
  walkRolloutFiles,
  wrapperSession,
} from '../src/harness.ts'
import { harnessOrNull } from '../src/harness-id.ts'
import {
  cmuxCloseArgv,
  cmuxCreateArgv,
  cmuxFocusArgv,
  cmuxReadScreenArgv,
  cmuxSendArgv,
  cmuxSendEnterArgv,
  cmuxSessionMarker,
  cmuxSessionsArgv,
  cmuxSetProgressArgv,
  cmuxTextIsUnsafe,
  cmuxWorkspaceListArgv,
  makeCmuxHost,
  parseCmuxSessions,
  parseCmuxWorkspaces,
} from '../src/hosts/cmux.ts'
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
  type HcCoreState,
} from '../src/hosts/herdr-app.ts'
import {
  herdrAgentPromptArgv,
  herdrErrorCode,
  herdrPaneCloseArgv,
  herdrPaneListArgv,
  herdrPaneReadArgv,
  herdrPaneRunArgv,
  herdrPanesAt,
  herdrPromptReceipt,
  herdrTabFocusArgv,
  herdrWorkspaceCreateArgv,
  herdrWorkspaceFocusArgv,
  makeHerdrHost,
  parseHerdrPanes,
  parseHerdrRootPane,
  type HerdrPane,
} from '../src/hosts/herdr.ts'
import {
  JETBRAINS_PROTOCOL,
  curlRequest,
  makeJetbrainsHost,
  parseRegistryEntry,
  type JetbrainsEndpoint,
} from '../src/hosts/jetbrains.ts'
import {
  ORCA_BUNDLED_CLI,
  isOrcaHandleStale,
  makeOrcaHost,
  orcaCloseArgv,
  orcaCreateArgv,
  orcaFindArgv,
  orcaInterruptArgv,
  orcaListArgv,
  orcaRenameArgv,
  orcaSendArgv,
  orcaSwitchArgv,
  parseOrcaCreatedHandle,
  parseOrcaFindResponse,
  parseOrcaSendResponse,
  parseOrcaTerminalList,
  parseOrcaTruncatedTotal,
  resolveOrcaHandle,
} from '../src/hosts/orca.ts'
import {
  makeOttyHost,
  ottyCaptureArgv,
  ottyCloseArgv,
  ottyCreateArgv,
  ottyFocusArgv,
  ottyListArgv,
  ottySendArgv,
  ottyTag,
  parseOttyPanes,
} from '../src/hosts/otty.ts'
import { deepestContaining, hostRegistryDir, readHostRegistry } from '../src/hosts/registry.ts'
import {
  boundPane,
  recallSessionPane,
  rememberSessionPane,
  rememberedSessionPanes,
  sessionOfPane,
} from '../src/hosts/session-panes.ts'
import { makeTerminalHost } from '../src/hosts/terminal.ts'
import {
  TMUX_SESSION_ID_OPTION,
  makeTmuxHost,
  parseTmuxSessions,
  tmuxAttachArgv,
  tmuxCapturePaneArgv,
  tmuxCreateArgv,
  tmuxHasSessionArgv,
  tmuxIdSessionName,
  tmuxInterruptArgv,
  tmuxKillSessionArgv,
  tmuxListAllArgv,
  tmuxListSessionsArgv,
  tmuxLivePaneArgv,
  tmuxLoadBufferArgv,
  tmuxPaneArgv,
  tmuxPaneStatusArgv,
  tmuxPasteBufferArgv,
  tmuxRenameWindowArgv,
  tmuxRunSessionName,
  tmuxSendEnterArgv,
  tmuxSessionName,
  tmuxSwitchClientArgv,
} from '../src/hosts/tmux.ts'
import { makeVscodeHost } from '../src/hosts/vscode.ts'
import {
  PING_TIMEOUT_MS,
  liveWindows,
  parseReply,
  windowForCwd,
  type VscodeReply,
  type VscodeWindow,
} from '../src/hosts/vscode-client.ts'
import {
  makeWeztermHost,
  normalizePath,
  parseSpawnedPane,
  parseWeztermList,
  parseWeztermRows,
  weztermActivateArgv,
  weztermCwdPath,
  weztermGetTextArgv,
  weztermKillPaneArgv,
  weztermListArgv,
  weztermSendTextArgv,
  weztermSpawnArgv,
} from '../src/hosts/wezterm.ts'
import {
  TERMINAL_APP_PATH,
  makeWindowHost,
  terminalAppArgv,
  windowShellCommand,
  type WindowOpener,
} from '../src/hosts/window.ts'
import { windowWaitCommand } from '../src/hosts/window-wait.ts'
import type { JsonValue } from '../src/json.ts'
import { ensureWorkspace } from '../src/open-workspace.ts'
import { listHarnessProcesses, listHarnessProcessesAsync } from '../src/processes.ts'
import { hostRegistry } from '../src/index.ts'
import { sessionIdSlug } from '../src/util.ts'

process.env.TZ = 'UTC'

/** The suite's directory, by its path in the repository. */
export const SUITE_DIR = join(import.meta.dirname, '../../../conformance/agent-seat')

export interface Case {
  name: string
  input: Record<string, unknown>
  expect?: unknown
  error?: { kind: string; message?: string }
  platforms?: string[]
  skip?: Record<string, string>
}

export interface Suite {
  family: string
  reference: string
  referenceVersion: string
  sections: Record<string, { description: string; cases: Case[] }>
}

/** What a case gives: a value, or an error of a kind. */
export type Outcome = { expect: unknown } | { error: { kind: string; message: string } }

export const CASE_KEYS = ['name', 'input', 'expect', 'error', 'platforms', 'skip']

/** One suite file: it holds one section, named as the file is. */
export function readSections(): Map<string, { name: string; path: string; suite: Suite }> {
  const files = new Map<string, { name: string; path: string; suite: Suite }>()
  for (const file of readdirSync(SUITE_DIR).sort()) {
    if (!file.endsWith('.json')) continue
    const path = join(SUITE_DIR, file)
    const name = file.slice(0, -'.json'.length)
    files.set(name, { name, path, suite: JSON.parse(readFileSync(path, 'utf8')) as Suite })
  }
  return files
}

type Json = unknown
type Obj = Record<string, unknown>

/** A value as JSON holds it: `undefined` dropped, as `JSON.stringify` does. */
function json(value: unknown): Json {
  return value === undefined ? null : JSON.parse(JSON.stringify(value))
}

/** The snake_case kind of an error this package throws. */
function errorKind(e: unknown): string {
  if (e instanceof HostPartMissing) return 'host_part_missing'
  const message = e instanceof Error ? e.message : String(e)
  const rules: [RegExp, string][] = [
    [/^(argv must not be empty|empty argv|window opener returned an empty argv)$/, 'empty_argv'],
    [/^invalid environment variable name/, 'invalid_env_name'],
    [/^must be a tool id/, 'invalid_harness'],
    [/^cannot unset /, 'cannot_unset'],
    [/^harnessArgv needs a binary/, 'invalid_binary'],
    [/has no interactive launch/, 'no_interactive_launch'],
    [/^tool '.*' has no model or effort flags wired/, 'model_args_refused'],
    [/is not on PATH|binary is not configured|is absent$/, 'not_installed'],
    [/server is not running/, 'server_not_running'],
    [/returned no (root pane|address)/, 'unexpected_reply'],
    [/^no VS Code window has |^no running JetBrains IDE/, 'no_workspace'],
    [/refused open: /, 'refused'],
  ]
  for (const [re, kind] of rules) if (re.test(message)) return kind
  return 'launch_failed'
}

function errorOf(e: unknown): { kind: string; message: string } {
  return { kind: errorKind(e), message: e instanceof Error ? e.message : String(e) }
}

// ---------------------------------------------------------------- the case's world

/** One scripted answer: a command line and what it gives. */
interface Answer {
  bin?: string
  argv: string[]
  inputIncludes?: string
  exitCode?: number
  stdout?: string
  stderr?: string
  /** The run never exited: `timeout`, `spawn` or `signal`. */
  stop?: 'timeout' | 'spawn' | 'signal'
  error?: string
  /** For the VS Code transport: the window's raw reply. */
  reply?: Json
}

/** One command a host ran. */
interface Call {
  bin: string
  argv: string[]
  input?: string
  env?: Record<string, string | null>
  cwd?: string
  timeoutMs?: number
  body?: Json
}

/** A case's env (null unsets a variable) as an `EnvOverrides`, whose unset is `undefined`. */
function envIn(env: Json): Record<string, string | undefined> | undefined {
  if (env === null || env === undefined) return undefined
  return Object.fromEntries(
    Object.entries(env as Record<string, Json>).map(([k, v]) => [
      k,
      v === null ? undefined : (v as string),
    ]),
  )
}

/** A request from a case with its `env` read by {@link envIn}. */
function withUnsets(raw: Obj): Obj {
  return raw['env'] === undefined ? raw : { ...raw, env: envIn(raw['env'] as Json) }
}

/** Most commands one case may run; past it every command fails, so a loop ends. */
const CALL_CAP = 200

class World {
  readonly runtime: string
  readonly calls: Call[] = []
  readonly sleeps: number[] = []
  readonly notices: string[] = []
  readonly skips: string[] = []
  deadlines = 0
  clock: number
  private readonly used = new Set<number>()

  readonly script: Answer[]

  constructor(script: Answer[], now: number) {
    this.script = script
    this.runtime = realpathSync(mkdtempSync(join(tmpdir(), 'agent-seat-conf-')))
    this.clock = now
  }

  /** The answer for a command: the first unused match, else the last match again. */
  answer(bin: string, argv: string[], input: string | undefined): Answer | null {
    let last: number | null = null
    for (const [i, a] of this.script.entries()) {
      if (a.bin !== undefined && a.bin !== bin) continue
      if (JSON.stringify(a.argv) !== JSON.stringify(argv)) continue
      if (a.inputIncludes !== undefined && !(input ?? '').includes(a.inputIncludes)) continue
      if (!this.used.has(i)) {
        this.used.add(i)
        return a
      }
      last = i
    }
    return last === null ? null : (this.script[last] ?? null)
  }

  record(call: Call): boolean {
    if (this.calls.length >= CALL_CAP) return false
    this.calls.push(call)
    return true
  }

  runner(bin: string): CommandRunner {
    return {
      binary: bin,
      run: (argv, opts) => {
        const env =
          opts.env === undefined
            ? undefined
            : Object.fromEntries(
                Object.keys(opts.env)
                  .sort()
                  .map((k) => [k, opts.env![k] ?? null]),
              )
        const recorded = this.record({
          bin,
          argv: [...argv],
          ...(opts.input === undefined ? {} : { input: opts.input }),
          ...(env === undefined ? {} : { env }),
          cwd: opts.cwd,
          ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
        })
        const a = recorded ? this.answer(bin, argv, opts.input) : null
        return toResult(a, `scripted runner: no answer for: ${bin} ${argv.join(' ')}`)
      },
    }
  }

  streamRunner(bin: string): StreamRunner {
    return {
      run: (argv, opts) => {
        const env =
          opts.env === undefined
            ? undefined
            : Object.fromEntries(
                Object.keys(opts.env)
                  .sort()
                  .map((k) => [k, opts.env![k] ?? null]),
              )
        const recorded = this.record({
          bin,
          argv: [...argv],
          ...(env === undefined ? {} : { env }),
          cwd: opts.cwd,
        })
        const a = recorded ? this.answer(bin, argv, undefined) : null
        // A scripted stop is one of timeout, spawn and signal, the reasons a streamed run has.
        return toResult(
          a,
          `scripted runner: no answer for: ${bin} ${argv.join(' ')}`,
        ) as StreamResult
      },
    }
  }

  transport(): (w: VscodeWindow, body: Record<string, unknown>, timeoutMs?: number) => VscodeReply {
    return (w, body, timeoutMs) => {
      const argv = [String(w.pid), String(body['op'])]
      const recorded = this.record({
        bin: 'vscode',
        argv,
        body: json(body),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      })
      const a = recorded ? this.answer('vscode', argv, undefined) : null
      if (a === null)
        return { ok: false, error: `scripted transport: no answer for: ${argv.join(' ')}` }
      return parseReply(JSON.stringify(a.reply ?? null))
    }
  }

  sleep = (ms: number): void => {
    this.sleeps.push(ms)
    this.clock += ms
  }

  now = (): number => this.clock

  /** Puts the case's files in the runtime directory. */
  writeFiles(files: Obj[]): void {
    const nowMs = Date.now()
    for (const f of files) {
      const path = join(this.runtime, String(f['path']))
      mkdirSync(dirname(path), { recursive: true })
      const text =
        f['text'] !== undefined ? String(f['text']) : `${JSON.stringify(f['json'], null, 2)}\n`
      writeFileSync(path, text)
      // A set mode, so the umask does not decide whether the registry trusts the file.
      chmodSync(path, typeof f['mode'] === 'string' ? parseInt(f['mode'], 8) : 0o644)
      if (typeof f['mtimeAgoMs'] === 'number') {
        const t = (nowMs - f['mtimeAgoMs']) / 1000
        utimesSync(path, t, t)
      }
    }
    const folders = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) {
          chmodSync(path, 0o755)
          folders(path)
        }
      }
    }
    folders(this.runtime)
    for (const d of (this.dirModes ?? []) as Obj[]) {
      chmodSync(join(this.runtime, String(d['path'])), parseInt(String(d['mode']), 8))
    }
  }

  dirModes: Obj[] | undefined

  /** Every file under the runtime directory, by relative path, parsed when it is JSON. */
  files(): Record<string, Json> {
    const out: Record<string, Json> = {}
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir).sort()) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else {
          const text = readFileSync(path, 'utf8')
          let value: Json
          try {
            value = JSON.parse(text)
          } catch {
            value = text
          }
          out[relative(this.runtime, path).split('\\').join('/')] = value
        }
      }
    }
    walk(this.runtime)
    return out
  }

  close(): void {
    try {
      rmSync(this.runtime, { recursive: true, force: true })
    } catch {
      // Best effort.
    }
  }

  /** `value` with this machine's paths written as placeholders. */
  normalize(value: Json): Json {
    const tmp = tmpdir().replace(/[\\/]+$/, '')
    const uid = process.getuid?.()
    const swaps: [string, string][] = [
      [this.runtime, '$RUNTIME'],
      [tmp, '$TMP'],
      [process.cwd(), '$CWD'],
      [homedir(), '$HOME'],
    ]
    const fix = (s: string): string => {
      let out = s
      for (const [from, to] of swaps)
        if (from !== '' && from !== '/') out = out.split(from).join(to)
      if (uid !== undefined) {
        out = out
          .split(`/run/user/${uid}/`)
          .join('/run/user/$UID/')
          .split(`owned by uid ${uid},`)
          .join('owned by uid $UID,')
      }
      return out
    }
    const walk = (v: Json): Json => {
      if (typeof v === 'string') return fix(v)
      if (Array.isArray(v)) return v.map(walk)
      if (v !== null && typeof v === 'object') {
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [fix(k), walk(x)]))
      }
      return v
    }
    return walk(value)
  }

  /** `value` with `$RUNTIME` and `$HOME` in its strings made real. */
  expand(value: Json): Json {
    const walk = (v: Json): Json => {
      if (typeof v === 'string') {
        return v.split('$RUNTIME').join(this.runtime).split('$HOME').join(homedir())
      }
      if (Array.isArray(v)) return v.map(walk)
      if (v !== null && typeof v === 'object') {
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [walk(k) as string, walk(x)]))
      }
      return v
    }
    return walk(value)
  }
}

/** A scripted answer as a command result. */
function toResult(a: Answer | null, unanswered: string): CommandResult {
  if (a === null) {
    return {
      exitCode: 1,
      neverExited: true,
      reason: 'spawn',
      stdout: '',
      stderr: '',
      error: unanswered,
    }
  }
  const stdout = a.stdout ?? ''
  const stderr = a.stderr ?? ''
  if (a.stop !== undefined) {
    return {
      exitCode: 1,
      neverExited: true,
      reason: a.stop,
      stdout,
      stderr,
      error: a.error ?? `scripted ${a.stop}`,
    }
  }
  return { exitCode: a.exitCode ?? 0, stdout, stderr }
}

/** A command result written in a case (`{exitCode, stdout, stderr, stop, error}`). */
function resultOf(spec: Obj): CommandResult {
  return toResult(spec as unknown as Answer, '')
}

// ---------------------------------------------------------------- hosts

/** Builds the host a host case drives, its runners wired to the case's world. */
function buildHost(name: string, opts: Obj, w: World): Host {
  const available =
    typeof opts['available'] === 'boolean' ? () => opts['available'] as boolean : undefined
  const state = { runtimeDir: w.runtime }
  switch (name) {
    case 'terminal':
      return makeTerminalHost({ streamRunner: (bin) => w.streamRunner(bin) })
    case 'tmux':
      return makeTmuxHost({
        runner: w.runner('tmux'),
        available,
        inside: () => opts['inside'] === true,
        sleep: w.sleep,
        now: w.now,
      })
    case 'wezterm':
      return makeWeztermHost({
        runner: w.runner('wezterm'),
        available,
        platform: (opts['platform'] ?? 'linux') as NodeJS.Platform,
        localHost: (opts['localHost'] ?? 'devbox') as string,
        ...state,
      })
    case 'cmux':
      return makeCmuxHost({
        runner: w.runner('cmux'),
        available,
        ...('binary' in opts ? { binary: opts['binary'] as string | null } : {}),
      })
    case 'otty':
      return makeOttyHost({ runner: w.runner('otty'), available })
    case 'herdr':
      return makeHerdrHost({
        runner: w.runner('herdr'),
        available,
        session: opts['session'] as string | undefined,
        ...state,
      })
    case 'herdr-app':
      return makeHerdrAppHost({
        runner: w.runner('hc'),
        appRunner: w.runner('herdr-app'),
        available,
        appAvailable: () => opts['appAvailable'] === true,
        session: opts['session'] as string | undefined,
        coreState: () => (opts['coreState'] ?? 'running') as HcCoreState,
        sleep: w.sleep,
      })
    case 'orca':
      return makeOrcaHost({
        runner: w.runner('orca'),
        binary: 'binary' in opts ? (opts['binary'] as string | null) : 'orca',
        repoRoot: opts['repoRoot'] as string | undefined,
        ...state,
      })
    case 'vscode':
      return makeVscodeHost({
        available,
        transport: w.transport(),
        ...('windows' in opts ? { windows: () => opts['windows'] as VscodeWindow[] } : {}),
        ...state,
      })
    case 'jetbrains': {
      const alive = opts['alive'] as number[] | undefined
      const roots = (opts['gitRoot'] ?? {}) as Record<string, string | null>
      return makeJetbrainsHost({
        available,
        runner: w.runner('curl'),
        pidAlive: (pid) => alive === undefined || alive.includes(pid),
        now: w.now,
        settings: (opts['settings'] ?? {}) as { ide?: string },
        gitRoot: (cwd) => roots[cwd] ?? null,
        ...state,
      })
    }
    case 'window': {
      // Terminal.app is the host's own opener; any other is the case's: its argv, then the shell command.
      const o = (opts['opener'] ?? { kind: 'terminal-app' }) as Obj
      const opener: WindowOpener | undefined =
        o['kind'] === 'terminal-app'
          ? undefined
          : {
              available: () => o['available'] === true,
              argv: (shell) => [...(o['argv'] as string[]), shell],
            }
      const platforms = opts['platforms'] as NodeJS.Platform[] | 'all' | undefined
      return makeWindowHost({
        runner: w.runner(String((o['argv'] as string[] | undefined)?.[0] ?? 'osascript')),
        ...(opener === undefined ? {} : { opener }),
        ...(platforms === undefined ? {} : { platforms }),
      })
    }
    default:
      throw new Error(`no host ${name}`)
  }
}

/** A command request from a case, its wait's deadline counted in the world. */
function commandRequest(raw: Obj, w: World): CommandRequest {
  const wait = raw['wait'] as Obj | undefined
  return {
    ...(withUnsets(raw) as unknown as CommandRequest),
    ...(wait === undefined
      ? {}
      : {
          wait: {
            runId: String(wait['runId']),
            timeoutMs: Number(wait['timeoutMs']),
            ...(wait['onDeadline'] === true ? { onDeadline: () => w.deadlines++ } : {}),
          },
        }),
  }
}

/** Runs one step of a host case: a part of the host, with its arguments. */
function step(host: Host, s: Obj, w: World): Json {
  const part = String(s['part'])
  const args = (s['args'] ?? {}) as Obj
  switch (part) {
    case 'available':
      return host.available()
    case 'session':
      return requirePart(host, 'session')(commandRequest(args, w) as never)
    case 'terminal':
      return requirePart(host, 'terminal')(commandRequest(args, w))
    case 'send':
      return requirePart(host, 'send')(args as never)
    case 'list':
      return requirePart(host, 'list')()
    case 'openWorkspace':
      return requirePart(
        host,
        'openWorkspace',
      )({
        cwd: String(args['cwd']),
        notice: (line) => w.notices.push(line),
      })
    case 'tryFocus':
      return tryFocus(host, args as never)
    case 'checkFocus':
      return checkFocus(host, args as never)
    case 'find':
    case 'focus':
    case 'focusResult':
    case 'canFocus':
    case 'capture':
    case 'close':
    case 'interrupt':
      return (requirePart(host, part as HostPart) as (q: unknown) => unknown)(args)
    case 'retitle':
      return requirePart(host, 'retitle')(args as never, String(args['title']))
    case 'progress':
      return requirePart(host, 'progress')(args as never, args as never)
    default:
      throw new Error(`no part ${part}`)
  }
}

function hostCase(name: string, input: Obj): Json {
  const w = new World((input['script'] ?? []) as Answer[], Number(input['now'] ?? 1_000_000))
  try {
    const ex = w.expand(input) as Obj
    w.dirModes = ex['dirModes'] as Obj[] | undefined
    w.writeFiles((ex['files'] ?? []) as Obj[])
    const script = (ex['script'] ?? []) as Answer[]
    w.script.splice(0, w.script.length, ...script)
    const host = buildHost(name, (ex['options'] ?? {}) as Obj, w)
    const steps: Json[] = []
    for (const s of (ex['steps'] ?? []) as Obj[]) {
      try {
        steps.push({ value: json(step(host, s, w)) })
      } catch (e) {
        steps.push({ error: errorOf(e) })
      }
    }
    return w.normalize({
      steps,
      calls: w.calls,
      files: w.files(),
      ...(w.sleeps.length > 0 ? { sleeps: w.sleeps } : {}),
      ...(w.notices.length > 0 ? { notices: w.notices } : {}),
      ...(w.deadlines > 0 ? { deadlines: w.deadlines } : {}),
    })
  } finally {
    w.close()
  }
}

// ---------------------------------------------------------------- functions

type Fn = (args: Json[], w: World) => Json

const HARNESS_FNS: Record<string, Fn> = {
  harnessArgv: ([harness, binary, prompt, flags, choice, injected]) =>
    harnessArgv(
      harness as string,
      binary as string,
      prompt as string,
      (flags ?? {}) as never,
      (choice ?? {}) as never,
      (injected ?? undefined) as never,
    ),
  harnessOrNull: ([value]) => harnessOrNull(value),
  validateHarness: ([value]) => {
    const r = HarnessSchema.safeParse(value)
    if (!r.success) throw new Error(r.error.issues[0]?.message ?? 'invalid harness')
    return r.data
  },
  withEnv: ([argv, env, platform]) =>
    withEnv(argv as string[], envIn(env), platform as NodeJS.Platform),
  envPrefixLine: ([argv, env, platform]) =>
    envPrefixLine(argv as string[], envIn(env), platform as NodeJS.Platform),
  commandArgv: ([r, platform]) => commandArgv(req(r), platform as NodeJS.Platform),
  commandLine: ([r, platform]) => commandLine(req(r), platform as NodeJS.Platform),
  sessionIdSlug: ([id, hashChars]) =>
    hashChars === undefined || hashChars === null
      ? sessionIdSlug(id as string)
      : sessionIdSlug(id as string, hashChars as number),
}

const req = (r: Json): CommandRequest => withUnsets(r as Obj) as unknown as CommandRequest
const str = (s: Json): string => s as string
const opt = (s: Json): string | undefined =>
  s === null || s === undefined ? undefined : (s as string)

const ARGV_FNS: Record<string, Fn> = {
  tmuxCreateArgv: ([r]) => tmuxCreateArgv(req(r)),
  tmuxPaneStatusArgv: ([n]) => tmuxPaneStatusArgv(str(n)),
  tmuxLoadBufferArgv: ([n]) => tmuxLoadBufferArgv(str(n)),
  tmuxPasteBufferArgv: ([n]) => tmuxPasteBufferArgv(str(n)),
  tmuxSendEnterArgv: ([n]) => tmuxSendEnterArgv(str(n)),
  tmuxHasSessionArgv: ([n]) => tmuxHasSessionArgv(str(n)),
  tmuxPaneArgv: ([n]) => tmuxPaneArgv(str(n)),
  tmuxLivePaneArgv: ([n]) => tmuxLivePaneArgv(str(n)),
  tmuxAttachArgv: ([n]) => tmuxAttachArgv(str(n)),
  tmuxSwitchClientArgv: ([n]) => tmuxSwitchClientArgv(str(n)),
  tmuxListSessionsArgv: () => tmuxListSessionsArgv(),
  tmuxListAllArgv: () => tmuxListAllArgv(),
  tmuxCapturePaneArgv: ([n]) => tmuxCapturePaneArgv(str(n)),
  tmuxKillSessionArgv: ([n]) => tmuxKillSessionArgv(str(n)),
  tmuxInterruptArgv: ([n]) => tmuxInterruptArgv(str(n)),
  tmuxRenameWindowArgv: ([n, t]) => tmuxRenameWindowArgv(str(n), str(t)),
  weztermSpawnArgv: ([r, nw]) => weztermSpawnArgv(req(r), nw === true),
  weztermListArgv: () => weztermListArgv(),
  weztermSendTextArgv: ([id, noPaste, text]) =>
    weztermSendTextArgv(id as number, noPaste === true, opt(text)),
  weztermActivateArgv: ([id]) => weztermActivateArgv(id as number),
  weztermGetTextArgv: ([id]) => weztermGetTextArgv(id as number),
  weztermKillPaneArgv: ([id]) => weztermKillPaneArgv(id as number),
  cmuxCreateArgv: ([r]) => cmuxCreateArgv(req(r)),
  cmuxSessionsArgv: ([c]) => cmuxSessionsArgv(str(c)),
  cmuxWorkspaceListArgv: () => cmuxWorkspaceListArgv(),
  cmuxSendArgv: ([h, t]) => cmuxSendArgv(str(h), str(t)),
  cmuxSendEnterArgv: ([h]) => cmuxSendEnterArgv(str(h)),
  cmuxFocusArgv: ([h]) => cmuxFocusArgv(str(h)),
  cmuxCloseArgv: ([h]) => cmuxCloseArgv(str(h)),
  cmuxReadScreenArgv: ([h]) => cmuxReadScreenArgv(str(h)),
  cmuxSetProgressArgv: ([h, f, l]) => cmuxSetProgressArgv(str(h), f as number, opt(l)),
  ottyCreateArgv: ([r]) => ottyCreateArgv(req(r)),
  ottyListArgv: () => ottyListArgv(),
  ottySendArgv: ([p, t]) => ottySendArgv(str(p), str(t)),
  ottyFocusArgv: ([p]) => ottyFocusArgv(str(p)),
  ottyCaptureArgv: ([p]) => ottyCaptureArgv(str(p)),
  ottyCloseArgv: ([p]) => ottyCloseArgv(str(p)),
  herdrWorkspaceCreateArgv: ([r, s]) => herdrWorkspaceCreateArgv(req(r), opt(s)),
  herdrPaneRunArgv: ([p, c, s]) => herdrPaneRunArgv(str(p), c as string[] | string, opt(s)),
  herdrPaneListArgv: ([s]) => herdrPaneListArgv(opt(s)),
  herdrAgentPromptArgv: ([p, t, s]) => herdrAgentPromptArgv(str(p), str(t), opt(s)),
  herdrWorkspaceFocusArgv: ([id, s]) => herdrWorkspaceFocusArgv(str(id), opt(s)),
  herdrTabFocusArgv: ([id, s]) => herdrTabFocusArgv(str(id), opt(s)),
  herdrPaneCloseArgv: ([id, s]) => herdrPaneCloseArgv(str(id), opt(s)),
  herdrPaneReadArgv: ([id, s]) => herdrPaneReadArgv(str(id), opt(s)),
  hcRunArgv: ([r, space]) =>
    space === undefined || space === null ? hcRunArgv(req(r)) : hcRunArgv(req(r), str(space)),
  hcConnectArgv: () => hcConnectArgv(),
  hcListRequest: () => hcListRequest(),
  hcSendArgv: ([a, t]) => hcSendArgv(str(a), str(t)),
  hcReadArgv: ([a]) => hcReadArgv(str(a)),
  hcKillArgv: ([a]) => hcKillArgv(str(a)),
  hcRmArgv: ([a]) => hcRmArgv(str(a)),
  hcInterruptArgv: ([a]) => hcInterruptArgv(str(a)),
  herdrAppLsArgv: () => herdrAppLsArgv(),
  herdrAppDoArgv: ([c, a]) =>
    herdrAppDoArgv(str(c), Object.fromEntries(a as [string, JsonValue][])),
  orcaCreateArgv: ([r]) => orcaCreateArgv(req(r)),
  orcaSendArgv: ([h, t, w]) =>
    orcaSendArgv(
      str(h),
      str(t),
      w === null || w === undefined ? {} : { waitSubmitSecs: w as number },
    ),
  orcaSwitchArgv: ([h]) => orcaSwitchArgv(str(h)),
  orcaCloseArgv: ([h, tab]) => orcaCloseArgv(str(h), { tab: tab === true }),
  orcaInterruptArgv: ([h]) => orcaInterruptArgv(str(h)),
  orcaRenameArgv: ([h, t]) => orcaRenameArgv(str(h), str(t)),
  orcaFindArgv: ([q, limit]) =>
    orcaFindArgv(q as never, limit === null || limit === undefined ? undefined : (limit as number)),
  orcaListArgv: ([limit]) =>
    orcaListArgv(limit === null || limit === undefined ? undefined : (limit as number)),
  terminalAppArgv: ([shell, focus]) =>
    terminalAppArgv(
      str(shell),
      focus === null || focus === undefined ? {} : { focus: focus as boolean },
    ),
  windowShellCommand: ([r]) => windowShellCommand(req(r)),
  windowWaitCommand: ([shell, dir]) => windowWaitCommand(str(shell), str(dir)),
  curlRequest: ([ide, path, body, timeoutSec]) =>
    curlRequest(
      ide as JetbrainsEndpoint,
      str(path),
      body === null ? undefined : body,
      timeoutSec === null || timeoutSec === undefined ? undefined : (timeoutSec as number),
    ),
}

const PARSE_FNS: Record<string, Fn> = {
  parseTmuxSessions: ([s]) => parseTmuxSessions(str(s)),
  parseSpawnedPane: ([s]) => parseSpawnedPane(str(s)),
  normalizePath: ([p, platform]) => normalizePath(str(p), platform as NodeJS.Platform),
  weztermCwdPath: ([u, platform, local]) =>
    weztermCwdPath(str(u), platform as NodeJS.Platform, str(local)),
  parseWeztermRows: ([s, platform, local]) =>
    parseWeztermRows(str(s), platform as NodeJS.Platform, str(local)),
  parseWeztermList: ([s, cwd, platform, local]) =>
    parseWeztermList(str(s), str(cwd), platform as NodeJS.Platform, str(local)),
  cmuxTextIsUnsafe: ([t]) => cmuxTextIsUnsafe(str(t)),
  parseCmuxSessions: ([s, cwd]) => parseCmuxSessions(str(s), str(cwd)),
  parseCmuxWorkspaces: ([s, cwd]) => parseCmuxWorkspaces(str(s), str(cwd)),
  parseOttyPanes: ([s, cwd, o]) => parseOttyPanes(str(s), str(cwd), (o ?? {}) as never),
  parseHerdrPanes: ([s]) => parseHerdrPanes(str(s)),
  parseHerdrRootPane: ([s]) => parseHerdrRootPane(str(s)),
  herdrPanesAt: ([panes, cwd]) => herdrPanesAt(panes as HerdrPane[], str(cwd)),
  herdrErrorCode: ([stdout, stderr]) =>
    herdrErrorCode({ stdout: str(stdout), stderr: str(stderr) }),
  herdrPromptReceipt: ([r]) => herdrPromptReceipt(resultOf(r as Obj)),
  parseHcRunAddress: ([s]) => parseHcRunAddress(str(s)),
  parseHcTerminals: ([s]) => parseHcTerminals(str(s)),
  hcSendReceipt: ([r]) => hcSendReceipt(resultOf(r as Obj)),
  parseHerdrAppSpaces: ([s]) => parseHerdrAppSpaces(str(s)),
  parseOrcaCreatedHandle: ([s]) => parseOrcaCreatedHandle(str(s)),
  parseOrcaSendResponse: ([s]) => parseOrcaSendResponse(str(s)),
  isOrcaHandleStale: ([s]) => isOrcaHandleStale(str(s)),
  parseOrcaFindResponse: ([s, cwd]) => parseOrcaFindResponse(str(s), str(cwd)),
  parseOrcaTerminalList: ([s]) => parseOrcaTerminalList(str(s)),
  parseOrcaTruncatedTotal: ([s]) => parseOrcaTruncatedTotal(str(s)),
  parseReply: ([s]) => {
    const r = parseReply(str(s))
    return r.ok ? { ok: true, result: r.result } : { ok: false, error: r.error }
  },
  parseRegistryEntry: ([v]) => parseRegistryEntry(v),
}

const NAME_FNS: Record<string, Fn> = {
  tmuxSessionName: ([c]) => tmuxSessionName(str(c)),
  tmuxIdSessionName: ([id]) => tmuxIdSessionName(str(id)),
  tmuxRunSessionName: ([run, id]) => tmuxRunSessionName(str(run), opt(id)),
  ottyTag: ([c, id]) => ottyTag(str(c), opt(id)),
  cmuxSessionMarker: ([id]) => cmuxSessionMarker(str(id)),
  hcSpaceId: ([c]) => hcSpaceId(str(c)),
  hostRegistryDir: ([dir, name]) => hostRegistryDir(str(dir), str(name)),
}

const CODEX_FNS: Record<string, Fn> = {
  codexSessionsDir: ([home]) => codexSessionsDir(opt(home)),
  parseRolloutMeta: ([line]) => parseRolloutMeta(str(line)),
  rolloutNameTimeMs: ([path]) => rolloutNameTimeMs(str(path)),
  rolloutCreatedMs: ([path, birth, mtime]) =>
    rolloutCreatedMs(str(path), {
      birthtimeMs: birth as number,
      mtimeMs: mtime as number,
    } as never),
  newestRolloutSessionIdSince: ([candidates, sinceMs, cwd]) =>
    newestRolloutSessionIdSince(candidates as never, {
      sinceMs: sinceMs as number,
      cwd: str(cwd),
    }),
  rolloutDayDirs: ([dir, from, to]) => rolloutDayDirs(str(dir), from as number, to as number),
  walkRolloutFiles: ([dir]) => walkRolloutFiles(str(dir)).sort(),
  findCodexSessionId: ([since, cwd, o], w) => {
    const opts = (o ?? {}) as Obj
    return findCodexSessionId(since as number, str(cwd), {
      ...(opts['codexHome'] === undefined ? {} : { codexHome: str(opts['codexHome']) }),
      ...(opts['files'] === undefined ? {} : { listFiles: () => opts['files'] as string[] }),
      waitMs: (opts['waitMs'] ?? 0) as number,
      ...(opts['pollMs'] === undefined ? {} : { pollMs: opts['pollMs'] as number }),
      sleep: w.sleep,
      now: w.now,
    })
  },
}

const REGISTRY_FNS: Record<string, Fn> = {
  readHostRegistry: ([dir, o], w) => {
    const opts = (o ?? {}) as Obj
    const alive = opts['alive'] as number[] | undefined
    return readHostRegistry(
      str(dir),
      (raw) => {
        if (raw === null || typeof raw !== 'object' || typeof (raw as Obj)['pid'] !== 'number') {
          return null
        }
        return raw as { pid: number }
      },
      (pid) => alive === undefined || alive.includes(pid),
      {
        ...('uid' in opts ? { uid: opts['uid'] as number | null } : {}),
        onSkip: (reason) => w.skips.push(reason),
      },
    )
  },
  deepestContaining: ([cwd, candidates]) =>
    deepestContaining(
      str(cwd),
      candidates as { folders: string[]; startedAt: string }[],
      (c) => c.folders,
      (c) => c.startedAt,
    ),
  liveWindows: ([dir, o], w) => {
    const opts = (o ?? {}) as Obj
    const alive = opts['alive'] as number[] | undefined
    return liveWindows(str(dir), (pid) => alive === undefined || alive.includes(pid), {
      ...('uid' in opts ? { uid: opts['uid'] as number | null } : {}),
      onSkip: (reason) => w.skips.push(reason),
    })
  },
  windowForCwd: ([windows, cwd]) => windowForCwd(windows as VscodeWindow[], str(cwd)),
}

const PANE_FNS: Record<string, Fn> = {
  recallSessionPane: ([dir, id]) => recallSessionPane(str(dir), str(id)),
  rememberedSessionPanes: ([dir]) => rememberedSessionPanes(str(dir)),
  rememberSessionPane: ([dir, id, pane, cwd]) =>
    rememberSessionPane(str(dir), str(id), str(pane), str(cwd)),
  boundPane: ([dir, id]) => boundPane(str(dir), id === null ? {} : { sessionId: str(id) }),
  sessionOfPane: ([dir, pane, cwd]) =>
    sessionOfPane(rememberedSessionPanes(str(dir)), str(pane), (r) => r.cwd === cwd),
}

const SOCKET_FNS: Record<string, Fn> = {
  hcSocketCandidates: ([session, env]) => hcSocketCandidates(opt(session), env as never),
  hcCoreState: ([session, env, platform]) =>
    hcCoreState(opt(session), env as never, platform as NodeJS.Platform),
}

/** Runs `{fn, args}` against `fns`, with the case's files in a runtime directory. */
function fnCase(fns: Record<string, Fn>, input: Obj): Outcome {
  const w = new World((input['script'] ?? []) as Answer[], Number(input['now'] ?? 1_000_000))
  try {
    const ex = w.expand(input) as Obj
    w.dirModes = ex['dirModes'] as Obj[] | undefined
    w.writeFiles((ex['files'] ?? []) as Obj[])
    const fn = fns[String(ex['fn'])]
    if (fn === undefined) throw new Error(`no function ${String(ex['fn'])}`)
    const args = (ex['args'] ?? []) as Json[]
    let value: Json
    try {
      value = json(fn(args, w))
    } catch (e) {
      return { error: w.normalize(errorOf(e)) as { kind: string; message: string } }
    }
    const extra: Obj = {}
    if (ex['files'] !== undefined || ex['showFiles'] === true) extra['files'] = w.files()
    if (w.skips.length > 0) extra['skipped'] = w.skips
    if (w.sleeps.length > 0) extra['sleeps'] = w.sleeps
    const out = Object.keys(extra).length === 0 ? value : { value, ...extra }
    return { expect: w.normalize(out) }
  } finally {
    w.close()
  }
}

// ---------------------------------------------------------------- the other sections

function constants(input: Obj): Json {
  const all: Obj = {
    HOST_NAMES,
    SESSION_ID_ENV,
    WAIT_TIMEOUT_EXIT,
    HC_SESSION_LABEL,
    JETBRAINS_PROTOCOL,
    ORCA_BUNDLED_CLI,
    TERMINAL_APP_PATH,
    TMUX_SESSION_ID_OPTION,
    ROLLOUT_CREATED_MARGIN_MS,
    SESSION_ID_WAIT_MS,
    PING_TIMEOUT_MS,
  }
  const name = String(input['name'])
  if (!(name in all)) throw new Error(`no constant ${name}`)
  return all[name]
}

const PARTS: HostPart[] = [
  'session',
  'terminal',
  'send',
  'find',
  'list',
  'focus',
  'focusResult',
  'canFocus',
  'capture',
  'close',
  'interrupt',
  'retitle',
  'progress',
  'openWorkspace',
]

/** A built-in host's name, platforms, ack, hint and parts; or a part asked of it. */
function contract(input: Obj): Json {
  const registry = hostRegistry({ runtimeDir: tmpdir() })
  const name = String(input['host']) as HostName
  const host = registry[name]
  if (input['part'] !== undefined) {
    requirePart(host, input['part'] as HostPart)
    return true
  }
  if (input['platform'] !== undefined) {
    return supportsPlatform(host, input['platform'] as NodeJS.Platform)
  }
  return {
    name: host.name,
    platforms: host.platforms,
    acksSend: host.acksSend === true,
    canWait: hostCanWait(name),
    platformHint: host.platformHint ?? {},
    paneEnv: host.paneEnv ?? null,
    parts: PARTS.filter((p) => host[p] !== undefined),
  }
}

/** `wrapperSession` with a recording terminal, and codex files under the runtime directory. */
function wrapper(input: Obj): Json {
  const w = new World([], Number(input['now'] ?? 1_000_000))
  try {
    const ex = w.expand(input) as Obj
    w.writeFiles((ex['files'] ?? []) as Obj[])
    const exitCode = Number(ex['exitCode'] ?? 0)
    const fail = ex['terminalError'] as string | undefined
    const seen: Json[] = []
    const result = wrapperSession(
      (r) => {
        seen.push(json(r))
        if (fail !== undefined) throw new Error(fail)
        return exitCode
      },
      withUnsets(ex['req'] as Obj) as never,
      {
        hostWaited: ex['hostWaited'] === true,
        ...(ex['waitMs'] === undefined ? {} : { waitMs: ex['waitMs'] as number }),
        codexHome: join(w.runtime, 'codex'),
        sleep: w.sleep,
        now: w.now,
      },
    )
    return w.normalize({
      result,
      terminal: seen,
      ...(w.sleeps.length > 0 ? { sleeps: w.sleeps } : {}),
    })
  } finally {
    w.close()
  }
}

function nativeSend(input: Obj): Json {
  const w = new World((input['script'] ?? []) as Answer[], 0)
  try {
    const result = harnessNativeSend(
      str(input['harness']),
      str(input['sessionId']),
      str(input['text']),
      {
        runner: w.runner('codex'),
      },
    )
    return w.normalize({ result, calls: w.calls })
  } finally {
    w.close()
  }
}

/** `ensureWorkspace` on a built-in host driven as in a host case. */
function openWorkspace(input: Obj): Json {
  const w = new World((input['script'] ?? []) as Answer[], Number(input['now'] ?? 1_000_000))
  try {
    const ex = w.expand(input) as Obj
    w.writeFiles((ex['files'] ?? []) as Obj[])
    w.script.splice(0, w.script.length, ...((ex['script'] ?? []) as Answer[]))
    const host = buildHost(str(ex['host']), (ex['options'] ?? {}) as Obj, w)
    let error: Json = null
    try {
      ensureWorkspace(host, str(ex['cwd']), ex['enabled'] === true, (line) => w.notices.push(line))
    } catch (e) {
      error = errorOf(e)
    }
    return w.normalize({ error, calls: w.calls, notices: w.notices })
  } finally {
    w.close()
  }
}

const HOST_SECTIONS: Record<string, HostName> = {
  host_terminal: 'terminal',
  host_tmux: 'tmux',
  host_wezterm: 'wezterm',
  host_cmux: 'cmux',
  host_otty: 'otty',
  host_herdr: 'herdr',
  host_herdr_app: 'herdr-app',
  host_orca: 'orca',
  host_vscode: 'vscode',
  host_jetbrains: 'jetbrains',
  host_window: 'window',
}

/** How each section runs a case's input. */
const SECTIONS: Record<string, (input: Obj) => Outcome> = {
  constants: (i) => value(() => constants(i)),
  contract: (i) => value(() => contract(i)),
  harness: (i) => fnCase(HARNESS_FNS, i),
  names: (i) => fnCase(NAME_FNS, i),
  argv: (i) => fnCase(ARGV_FNS, i),
  parse: (i) => fnCase(PARSE_FNS, i),
  codex: (i) => fnCase(CODEX_FNS, i),
  registry: (i) => fnCase(REGISTRY_FNS, i),
  session_panes: (i) => fnCase(PANE_FNS, i),
  hc_socket: (i) => fnCase(SOCKET_FNS, i),
  wrapper_session: (i) => value(() => wrapper(i)),
  native_send: (i) => value(() => nativeSend(i)),
  open_workspace: (i) => value(() => openWorkspace(i)),
  resolve_orca_handle: (i) => value(() => orcaHandle(i)),
  list_harness_processes: (i) => value(() => harnessProcesses(i)),
  ...Object.fromEntries(
    Object.entries(HOST_SECTIONS).map(([s, h]) => [s, (i: Obj) => value(() => hostCase(h, i))]),
  ),
}

/** `resolveOrcaHandle` over a scripted `orca terminal list`. */
function orcaHandle(input: Obj): Json {
  const w = new World((input['script'] ?? []) as Answer[], 0)
  try {
    const handle = resolveOrcaHandle(
      w.runner('orca'),
      str(input['cwd']),
      (input['bound'] ?? null) as string | null,
      opt(input['harness']),
    )
    return w.normalize({ handle, calls: w.calls })
  } finally {
    w.close()
  }
}

/**
 * `listHarnessProcesses` over a scripted `ps` and `lsof`, the case's `texts` and `links` as
 * the files it reads, and `hosts` built as a host case builds them, on the same script.
 */
function harnessProcesses(input: Obj): Json {
  const { w, opts } = harnessMachine(input)
  try {
    return w.normalize({ listing: json(listHarnessProcesses(opts)), calls: w.calls })
  } finally {
    w.close()
  }
}

/** {@link harnessProcesses} by `listHarnessProcessesAsync`, which answers every case the same. */
export async function harnessProcessesAsync(input: Obj): Promise<Json> {
  const { w, opts } = harnessMachine(input)
  try {
    const listing = await listHarnessProcessesAsync({
      ...opts,
      ps: asAsync(opts.ps),
      lsof: asAsync(opts.lsof),
    })
    return w.normalize({ listing: json(listing), calls: w.calls })
  } finally {
    w.close()
  }
}

/** The scripted machine of a `list_harness_processes` case. The caller closes `w`. */
function harnessMachine(input: Obj) {
  const w = new World([], Number(input['now'] ?? 1_000_000))
  try {
    const ex = w.expand(input) as Obj
    w.script.splice(0, w.script.length, ...((ex['script'] ?? []) as Answer[]))
    const texts = (ex['texts'] ?? {}) as Record<string, string>
    const links = (ex['links'] ?? {}) as Record<string, string>
    const hosts = ((ex['hosts'] ?? []) as Obj[]).map((h) =>
      buildHost(String(h['name']), (h['options'] ?? {}) as Obj, w),
    )
    const opts = {
      hosts,
      envKeys: ex['envKeys'] as string[] | undefined,
      platform: String(ex['platform'] ?? 'darwin') as NodeJS.Platform,
      ps: w.runner('ps'),
      lsof: w.runner('lsof'),
      readText: (p: string) => (Object.hasOwn(texts, p) ? (texts[p] ?? null) : null),
      readLink: (p: string) => (Object.hasOwn(links, p) ? (links[p] ?? null) : null),
      home: String(ex['home'] ?? '/home/me'),
      env: (ex['env'] ?? {}) as Record<string, string>,
    }
    return { w, opts }
  } catch (e) {
    w.close()
    throw e
  }
}

function value(f: () => Json): Outcome {
  try {
    return { expect: json(f()) }
  } catch (e) {
    return { error: errorOf(e) }
  }
}

export const SECTION_NAMES = Object.keys(SECTIONS)

/** Runs one case of a section. */
export function run(section: string, input: Obj): Outcome {
  const runner = SECTIONS[section]
  if (runner === undefined) throw new Error(`no runner for section ${section}`)
  return runner(input)
}
