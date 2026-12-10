/**
 * Runs the typed-git conformance suite's cases against this package.
 *
 * The suite is `packages/conformance/typed-git/`, one file per section
 * (`packages/conformance/typed-git/verb_refs.json` and so on), and this
 * package is its reference implementation. `conformance-write.ts` calls
 * {@link run} to write each case's `expect`, and `conformance.test.ts` calls
 * it to check them, so the two cannot drift.
 *
 * A verb case runs one public method of the sync {@link Git} client over a
 * recording fake runner that answers each git call with the case's next
 * canned reply. Its `expect` is the calls the client made (argv after the
 * binary, the environment entries set or removed, stdin, a time limit or
 * output cap, and the working directory when it is not the client's) and
 * what the method returned or the failure it threw. The package README of
 * the suite (`packages/conformance/typed-git/README.md`) states the input
 * and value shapes.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  EMPTY_TREE_SHA1,
  EMPTY_TREE_SHA256,
  GIT_FEATURES,
  GIT_FLOOR,
  Git,
  PUSH_REJECTIONS,
  REF_FORMAT,
  REPOSITORY_VARS,
  emptyTreeId,
  forceWithLeaseArg,
  gitConfigEnv,
  gitSshUrl,
  gitSupports,
  hooksOffEnv,
  isSshRemote,
  parseGitUrl,
  parseGitVersion,
  parseRefRows,
  parseRemoteRepo,
  parseRemoteUrl,
  parseRepoRef,
  parseStatusV2,
  readRemote,
  resolveGitDirs,
  sameRepo,
  withoutRepositoryVars,
  type BytesCommandRunner,
  type CloneProtocol,
  type CommandResult,
  type CommandRunOptions,
  type CommandRunner,
  type GitDirsFs,
  type GitFeature,
  type ObjectFormat,
  type RepoCoordinate,
} from '../src/index.ts'
import { thrownGitFailure } from '../src/failure.ts'

/** The suite's directory, by its path in the repository: `packages/conformance/typed-git/`. */
export const SUITE_DIR = join(import.meta.dirname, '../../../conformance/typed-git')

export interface Case {
  name: string
  input: Record<string, unknown>
  expect?: unknown
  error?: { kind: string; message?: string }
  platforms?: string[]
  skip?: Record<string, string>
}

export interface Section {
  description: string
  cases: Case[]
}

export interface Suite {
  family: string
  reference: string
  referenceVersion: string
  sections: Record<string, Section>
}

/** One suite file: it holds one section, named as the file is. */
export interface SectionFile {
  /** The file's name without `.json`, which is also its section's name. */
  name: string
  path: string
  suite: Suite
}

/** The keys a case may set. */
export const CASE_KEYS = ['name', 'input', 'expect', 'error', 'platforms', 'skip']

/** Every section file of the suite, by section name. */
export function readSections(): Map<string, SectionFile> {
  const out = new Map<string, SectionFile>()
  for (const file of readdirSync(SUITE_DIR).filter((n) => n.endsWith('.json'))) {
    const path = join(SUITE_DIR, file)
    const name = file.slice(0, -'.json'.length)
    out.set(name, { name, path, suite: JSON.parse(readFileSync(path, 'utf8')) as Suite })
  }
  return out
}

/** The verb sections: each runs public client methods, grouped by area. */
export const VERB_SECTIONS = [
  'verb_config',
  'verb_history',
  'verb_objects',
  'verb_refs',
  'verb_remotes',
  'verb_repo',
  'verb_status',
  'verb_submodules',
  'verb_worktrees',
  'verb_write',
]

type Runner = (input: Record<string, unknown>) => unknown

const RUNNERS: Record<string, Runner> = {
  url_parse_remote_url: (i) => plain(parseRemoteUrl(str(i['url']))),
  url_parse_remote_repo: (i) => plain(parseRemoteRepo(str(i['url']))),
  url_parse_git_url: (i) => plain(parseGitUrl(str(i['url']))),
  url_is_ssh_remote: (i) => isSshRemote(str(i['url'])),
  url_git_ssh_url: (i) => gitSshUrl(str(i['url'])),
  url_parse_repo_ref: (i) =>
    plain(parseRepoRef(str(i['input']), (i['protocol'] as CloneProtocol | undefined) ?? 'https')),
  url_read_remote: (i) => {
    const aliases = (i['aliases'] ?? {}) as Record<string, string>
    return plain(readRemote(str(i['url']), (alias) => aliases[alias] ?? null))
  },
  url_same_repo: (i) => sameRepo(i['a'] as RepoCoordinate, i['b'] as RepoCoordinate),
  classify_failure: classifyCase,
  push_report: pushReportCase,
  parse_status_v2: (i) => plain(parseStatusV2(str(i['stdout']))),
  parse_ref_rows: (i) => plain(parseRefRows(i['rows'] as string[])),
  parse_git_version: (i) => plain(parseGitVersion(str(i['output']))),
  git_supports: (i) => {
    const have = parseGitVersion(`git version ${str(i['have'])}`)
    if (have === null) throw new Error(`git_supports: unreadable version ${str(i['have'])}`)
    return gitSupports(i['feature'] as GitFeature, have)
  },
  empty_tree_id: (i) => emptyTreeId(i['format'] as ObjectFormat),
  force_with_lease_arg: (i) => {
    try {
      return {
        returns: forceWithLeaseArg({ ref: str(i['ref']), expect: i['expect'] as string | null }),
      }
    } catch (error) {
      if (!(error instanceof TypeError)) throw error
      return { fails: { kind: 'refused' } }
    }
  },
  constants: (i) => constant(str(i['constant'])),
  git_config_env: (i) =>
    gitConfigEnv(i['entries'] as [string, string][], (i['parent'] ?? {}) as Record<string, string>),
  hooks_off_env: (i) => hooksOffEnv((i['parent'] ?? {}) as Record<string, string>),
  without_repository_vars: withoutRepositoryVarsCase,
  resolve_git_dirs: resolveGitDirsCase,
  ...Object.fromEntries(VERB_SECTIONS.map((s) => [s, (i: Record<string, unknown>) => runVerb(i)])),
}

/** Every section this implementation runs. */
export const SECTION_NAMES = Object.keys(RUNNERS)

/** The result of `input` in `section`: what a case's `expect` holds. */
export function run(section: string, input: Record<string, unknown>): unknown {
  const runner = RUNNERS[section]
  if (runner === undefined) throw new Error(`no runner for section ${section}`)
  return runner(input)
}

// ---------------------------------------------------------------- values

function str(v: unknown): string {
  if (typeof v !== 'string') throw new Error(`expected a string, got ${JSON.stringify(v)}`)
  return v
}

const UTF8 = new TextDecoder('utf-8', { fatal: true })

/** Bytes as the suite writes them: text when they are UTF-8, else `{ hex }`. */
function bytesValue(bytes: Uint8Array): unknown {
  try {
    return UTF8.decode(bytes)
  } catch {
    return { hex: Buffer.from(bytes).toString('hex') }
  }
}

/**
 * A returned value as JSON: `undefined` is `null` (a method that returns
 * nothing), and a key whose value is `undefined` is left out. A `Set` is a
 * sorted list, a `Map` a list of `[key, value]` pairs in its order, and bytes
 * are text or `{ hex }`.
 */
export function plain(v: unknown): unknown {
  if (v === undefined || v === null) return null
  if (v instanceof Set) return [...v].map(plain).sort()
  if (v instanceof Map) return [...v].map(([k, x]) => [plain(k), plain(x)])
  if (v instanceof Uint8Array) return bytesValue(v)
  if (Array.isArray(v)) return v.map(plain)
  if (typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v)
        .filter(([, x]) => x !== undefined)
        .map(([k, x]) => [k, plain(x)]),
    )
  }
  return v
}

/** Replaces every string in `v` by `f(string)`, deeply. */
function mapStrings(v: unknown, f: (s: string) => string): unknown {
  if (typeof v === 'string') return f(v)
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, f))
  if (v !== null && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, f)]))
  }
  return v
}

/** An environment map from JSON: a `null` value removes the variable, as `undefined` does here. */
function envOf(v: unknown): Record<string, string | undefined> | undefined {
  if (v === undefined || v === null) return undefined
  return Object.fromEntries(
    Object.entries(v as Record<string, string | null>).map(([k, x]) => [k, x ?? undefined]),
  )
}

/**
 * A case's options: a top-level `null` is an option left out, and `env`
 * removes a variable for a `null` value. A `null` deeper in is a value
 * (`oldSha: null`, a lease's `expect: null`).
 */
function optionsOf(v: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries((v ?? {}) as Record<string, unknown>)) {
    if (x !== null) out[k] = k === 'env' ? envOf(x) : x
  }
  return out
}

// ---------------------------------------------------------------- the fake runner

/** One canned answer to a git call. Every field is optional. */
export interface Reply {
  /** The exit code; 0 when absent. */
  exitCode?: number
  stdout?: string
  stderr?: string
  /** The run never exited, for this reason (command-seam's `NeverExitedReason`). */
  stopped?: 'spawn' | 'timeout' | 'abort' | 'signal' | 'output'
  /** The runner's own message for a stopped run. */
  error?: string
  /** The signal that ended a stopped run, by name. */
  signal?: NodeJS.Signals
  /** The child exited but its output may be cut short. */
  outputIncomplete?: boolean
}

/** One git call as the suite records it. */
export interface Call {
  argv: string[]
  cwd?: string
  env?: Record<string, string | null>
  input?: string
  timeoutMs?: number
  maxOutputBytes?: number
}

function resultOf(reply: Reply): CommandResult {
  const out: CommandResult = {
    exitCode: reply.exitCode ?? (reply.stopped === undefined ? 0 : 1),
    stdout: reply.stdout ?? '',
    stderr: reply.stderr ?? '',
  }
  if (reply.stopped !== undefined) {
    out.neverExited = true
    out.reason = reply.stopped
  }
  if (reply.error !== undefined) out.error = reply.error
  if (reply.signal !== undefined) out.signal = reply.signal
  if (reply.outputIncomplete === true) out.outputIncomplete = true
  return out
}

/**
 * A runner and a bytes runner that share one queue of replies and one call
 * log. A call past the last reply gets exit 0 and no output.
 */
function fakeRunners(
  replies: readonly Reply[],
  clientCwd: string,
  unroot: (s: string) => string,
): { runner: CommandRunner; bytes: BytesCommandRunner; calls: Call[] } {
  const calls: Call[] = []
  let next = 0
  const answer = (argv: string[], opts: CommandRunOptions): CommandResult => {
    const call: Call = { argv: argv.map(unroot) }
    const tmp = realpathSync(tmpdir())
    const cwd = opts.cwd === tmpdir() || opts.cwd === tmp ? '<tmp>' : unroot(opts.cwd)
    if (cwd !== clientCwd) call.cwd = cwd
    const env = opts.env as Record<string, string | undefined> | undefined
    if (env !== undefined && Object.keys(env).length > 0) {
      call.env = Object.fromEntries(
        Object.keys(env)
          .sort()
          .map((k) => [k, env[k] === undefined ? null : unroot(env[k])]),
      )
    }
    if (opts.input !== undefined) call.input = unroot(String(opts.input))
    if (opts.timeoutMs !== undefined) call.timeoutMs = opts.timeoutMs
    if (opts.maxOutputBytes !== undefined) call.maxOutputBytes = opts.maxOutputBytes
    calls.push(call)
    return resultOf(replies[next++] ?? {})
  }
  return {
    runner: { run: answer },
    bytes: {
      run: (argv, opts) => {
        const r = answer(argv, opts)
        return { ...r, stdout: Buffer.from(r.stdout, 'utf8') }
      },
    },
    calls,
  }
}

// ---------------------------------------------------------------- verbs

/** Client settings a verb case may give. */
interface ClientInput {
  gitDir?: string
  workTree?: string
  env?: Record<string, string | null>
  config?: [string, string][]
  timeoutMs?: number
  /** A pinned git version; `null` leaves it unpinned, so a gated verb probes. Default {@link DEFAULT_GIT_VERSION}. */
  gitVersion?: string | null
}

interface VerbInput {
  method: string
  args?: unknown[]
  options?: Record<string, unknown>
  replies?: Reply[]
  client?: ClientInput
  /** A scratch directory, `<root>`, with these folders and files; the client runs in it. */
  fs?: { dirs?: string[]; files?: Record<string, string> }
}

/**
 * The positional count of each method with an optional positional, so a
 * case's `args` can stop early and the options still land last.
 */
const POSITIONALS: Record<string, number> = {
  branches: 1,
  diffText: 1,
  reflog: 1,
  cherry: 2,
  lsRemote: 2,
  fetch: 2,
  pull: 2,
  init: 1,
  clone: 2,
  cloneAtRef: 3,
  refreshToRef: 1,
  cachedCheckout: 3,
  checkoutIndex: 1,
  remoteOwnerRepo: 1,
}

/** The pinned git version of a verb case that names none. */
export const DEFAULT_GIT_VERSION = '2.50.1'

/** The client's directory in a case with no `fs`. */
export const CLIENT_CWD = '/repo'

/** What a verb case expects: the calls, then the value returned or the failure thrown. */
export function runVerb(raw: Record<string, unknown>): unknown {
  const input = raw as unknown as VerbInput
  let root: string | undefined
  try {
    if (input.fs !== undefined) {
      root = realpathSync(mkdtempSync(join(tmpdir(), 'typed-git-conformance-')))
      for (const d of input.fs.dirs ?? []) mkdirSync(join(root, d), { recursive: true })
      for (const [f, text] of Object.entries(input.fs.files ?? {})) {
        mkdirSync(dirname(join(root, f)), { recursive: true })
        writeFileSync(join(root, f), text)
      }
    }
    const rooted = root
    const enroot = (s: string): string =>
      rooted === undefined ? s : s.replaceAll('<root>', rooted)
    const unroot = (s: string): string =>
      rooted === undefined ? s : s.replaceAll(rooted, '<root>')
    const cwd = rooted ?? CLIENT_CWD
    const replies = mapStrings(input.replies ?? [], enroot) as Reply[]
    const { runner, bytes, calls } = fakeRunners(
      replies,
      rooted === undefined ? CLIENT_CWD : '<root>',
      unroot,
    )
    const client = (mapStrings(input.client ?? {}, enroot) ?? {}) as ClientInput
    let outcome: Record<string, unknown>
    try {
      const git = new Git(cwd, {
        runner,
        bytesRunner: bytes,
        gitDir: client.gitDir,
        workTree: client.workTree,
        env: envOf(client.env),
        config: client.config,
        timeoutMs: client.timeoutMs,
        gitVersion:
          client.gitVersion === null ? undefined : (client.gitVersion ?? DEFAULT_GIT_VERSION),
      })
      // A `null` argument is one left out.
      const args = (mapStrings(input.args ?? [], enroot) as unknown[]).map((a) => a ?? undefined)
      while (args.length < (POSITIONALS[input.method] ?? 0)) args.push(undefined)
      const options = optionsOf(mapStrings(input.options ?? {}, enroot))
      const method = (git as unknown as Record<string, unknown>)[input.method]
      if (typeof method !== 'function') throw new NoSuchMethod(input.method)
      let value: unknown = (method as (...a: unknown[]) => unknown).apply(git, [...args, options])
      // A generator (`catFileBatchChunks`) runs git as it is read: read it all.
      if (isGenerator(value)) value = [...value]
      outcome = { returns: mapStrings(plain(value), unroot) }
    } catch (error) {
      outcome = { fails: failureOf(error, unroot) }
    }
    return { calls, ...outcome }
  } finally {
    if (root !== undefined) rmSync(root, { recursive: true, force: true })
  }
}

/** A case that names no method of the client: a mistake in the suite, never a result. */
class NoSuchMethod extends Error {
  constructor(method: string) {
    super(`Git has no method ${method}`)
  }
}

function isGenerator(v: unknown): v is Generator<unknown> {
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof (v as Generator)[Symbol.iterator] === 'function' &&
    typeof (v as Generator).next === 'function'
  )
}

/**
 * A failure message as the suite records it: without the `typed-git: <name>: `
 * lead some messages carry, which names the function in each language's own
 * spelling (`cachedCheckout` here, `cached_checkout` in Rust).
 */
export function messageOf(message: string): string {
  return message.replace(/^typed-git: [A-Za-z_]+: /, '')
}

/**
 * A thrown value as the suite records it: a git failure's kind and message,
 * or `refused` for an argument the client refused before git ran (a
 * `TypeError` or `RangeError` here, a `refused` failure in Rust). A refusal's
 * message is each language's own, so it is not recorded. Anything else is a
 * bug in the case or the runner, and is thrown.
 */
function failureOf(error: unknown, unroot: (s: string) => string): Record<string, unknown> {
  if (error instanceof NoSuchMethod) throw error
  const failure = thrownGitFailure(error)
  if (failure !== null) {
    const out: Record<string, unknown> = {
      kind: failure.kind,
      message: messageOf(unroot(failure.message)),
    }
    // The line a parse could not read, when it names one.
    if (failure.unreadable !== undefined) out['unreadable'] = failure.unreadable
    return out
  }
  if (error instanceof TypeError || error instanceof RangeError) return { kind: 'refused' }
  throw error
}

// ---------------------------------------------------------------- other sections

/** A failed run through `rawChecked`: the failure the client reads from it. */
function classifyCase(i: Record<string, unknown>): unknown {
  const { runner, bytes } = fakeRunners([i['reply'] as Reply], CLIENT_CWD, (s) => s)
  const git = new Git(CLIENT_CWD, { runner, bytesRunner: bytes, gitVersion: DEFAULT_GIT_VERSION })
  try {
    git.rawChecked((i['argv'] as string[] | undefined) ?? ['status'])
    return null
  } catch (error) {
    const f = thrownGitFailure(error)
    if (f === null) throw error
    return plain({
      kind: f.kind,
      message: f.message,
      hint: f.hint,
      detail: f.detail,
      exitCode: f.exitCode,
      argv: f.argv,
    })
  }
}

/** A recorded `git push --porcelain` answer, read by `push`. */
function pushReportCase(i: Record<string, unknown>): unknown {
  return runVerb({
    method: 'push',
    args: ['origin', 'HEAD:refs/heads/main'],
    replies: [{ exitCode: i['exitCode'], stdout: i['stdout'], stderr: i['stderr'] }],
  })
}

function constant(name: string): unknown {
  switch (name) {
    case 'REF_FORMAT':
      return REF_FORMAT
    case 'EMPTY_TREE_SHA1':
      return EMPTY_TREE_SHA1
    case 'EMPTY_TREE_SHA256':
      return EMPTY_TREE_SHA256
    case 'REPOSITORY_VARS':
      return [...REPOSITORY_VARS]
    case 'GIT_FLOOR':
      return plain(GIT_FLOOR)
    case 'GIT_FEATURES':
      // `usedBy` names each language's methods, so it is left out.
      return Object.entries(GIT_FEATURES).map(([name, spec]) =>
        plain({ name, minimum: spec.minimum, fallback: 'fallback' in spec ? spec.fallback : null }),
      )
    case 'PUSH_REJECTIONS':
      return Object.entries(PUSH_REJECTIONS).map(([kind, info]) => plain({ kind, ...info }))
    default:
      throw new Error(`no constant ${name}`)
  }
}

/** The environment the wrapped runner sees for a call that sets `env`. */
function withoutRepositoryVarsCase(i: Record<string, unknown>): unknown {
  let seen: CommandRunOptions | undefined
  const inner: CommandRunner = {
    run: (_argv, opts) => {
      seen = opts
      return { exitCode: 0, stdout: '', stderr: '' }
    },
  }
  const env = envOf(i['env'])
  withoutRepositoryVars(inner).run(['status'], {
    cwd: CLIENT_CWD,
    ...(env === undefined ? {} : { env }),
  })
  const got = (seen?.env ?? {}) as Record<string, string | undefined>
  return Object.fromEntries(
    Object.keys(got)
      .sort()
      .map((k) => [k, got[k] ?? null]),
  )
}

/**
 * `resolveGitDirs` over a virtual file system: `files` maps a path to its
 * text, `dirs` lists folders (a file's folders exist too), and `links` maps
 * a path to what `realpath` gives for it and everything under it.
 */
function resolveGitDirsCase(i: Record<string, unknown>): unknown {
  const files = (i['files'] ?? {}) as Record<string, string>
  const dirs = new Set<string>((i['dirs'] ?? []) as string[])
  for (const f of Object.keys(files)) {
    for (let d = dirname(f); d !== dirname(d); d = dirname(d)) dirs.add(d)
  }
  const links = (i['links'] ?? {}) as Record<string, string>
  const real = (p: string): string => {
    for (const [from, to] of Object.entries(links)) {
      if (p === from) return to
      if (p.startsWith(`${from}/`)) return to + p.slice(from.length)
    }
    return p
  }
  const fs: GitDirsFs = {
    readText: (p) => files[real(p)] ?? null,
    isDirectory: (p) => dirs.has(real(p)),
    exists: (p) => dirs.has(real(p)) || files[real(p)] !== undefined,
    realpath: (p) => (dirs.has(real(p)) || files[real(p)] !== undefined ? real(p) : null),
  }
  try {
    const invalid = i['invalid'] as 'throw' | 'null' | undefined
    return { returns: plain(resolveGitDirs(str(i['dir']), { fs, invalid })) }
  } catch (error) {
    return { fails: { kind: 'invalid_git_link', message: messageOf((error as Error).message) } }
  }
}
