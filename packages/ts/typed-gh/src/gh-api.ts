/**
 * The parts the multi-step calls are built from: a GraphQL query or mutation
 * through `gh api graphql`, a REST call through `gh api`, the repository a
 * call is about, and a failure in gh's own words.
 *
 * These calls go through `gh api` rather than gh's own commands because
 * `gh api` behaves the same in every gh release the library supports, from
 * 2.4.0 on, while a command's flags and `--json` fields came and went (see
 * `docs/planning/decisions/same-calls-on-every-gh.md`). Nothing here starts a
 * process: each function returns a {@link GhVerb} to yield from a
 * {@link GhSteps}.
 */

import { CommandFailed, type CommandResult } from '@osdlc/command-seam'
import { FailureError } from '@osdlc/result'

import { classifyGhFailure, type Thing } from './failure.ts'
import {
  noSuch,
  type GhSteps,
  type GhTarget,
  type GhVerb,
  checkTarget,
  hostOf,
  repoOf,
} from './verbs.ts'

/**
 * The repository a call is about, and the host to send it to: `undefined`
 * leaves the host to gh (`GH_HOST`, else the one host gh is signed in to, else
 * github.com).
 */
export interface Place {
  owner: string
  name: string
  host: string | undefined
}

/** `{ GH_HOST }` for a place with a host. `gh api` sends the request there. */
export function hostEnv(host: string | undefined): Record<string, string> | undefined {
  return host === undefined ? undefined : { GH_HOST: host }
}

/** A {@link GhSteps} that runs `run`'s generator. */
export function steps<T>(
  readOnly: boolean,
  run: () => Generator<GhVerb<unknown>, T, unknown>,
): GhSteps<T> {
  return { readOnly, steps: run }
}

/** Run `verb` as one step of a {@link GhSteps}, and get its parsed value back. */
export function* ask<T>(verb: GhVerb<T>): Generator<GhVerb<unknown>, T, unknown> {
  return (yield verb as GhVerb<unknown>) as T
}

/**
 * Where a call goes: the repository `repo` (else the target's) names, or the
 * clone's when neither names one. Both are checked now, so a bad target
 * throws `RangeError` when the call is built, not when it runs.
 *
 * A named repository costs nothing: its host is the target's. For a clone,
 * one `gh repo view --json nameWithOwner,url` asks gh which repository the
 * clone is, as gh's own commands would, and the host is read off its URL.
 * `gh api` would not do that itself: it fills `{owner}` and `{repo}` from the
 * clone but sends every request to gh's default host, so a clone of a GitHub
 * Enterprise Server repository would be looked up on github.com.
 */
export function locate(
  target: GhTarget | undefined,
  repo?: string | undefined,
): () => Generator<GhVerb<unknown>, Place, unknown> {
  checkTarget(target)
  const slug = repoOf({ repo }) ?? repoOf(target)
  if (slug !== undefined) {
    const [owner, name] = slug.split('/') as [string, string]
    const at: Place = { owner, name, host: hostOf(target) }
    // oxlint-disable-next-line require-yield -- a named repository needs no gh run.
    return function* () {
      return at
    }
  }
  return function* () {
    // A run that exits 0 with output it cannot read has thrown already.
    return (yield* ask(cloneRepository()))!
  }
}

/** `gh repo view --json nameWithOwner,url`: the repository of the clone gh runs in. */
export function cloneRepository(): GhVerb<Place | null> {
  return {
    argv: ['repo', 'view', '--json', 'nameWithOwner,url'],
    checked: false,
    readOnly: true,
    parse(r) {
      const data = jsonOf(r)
      if (data === null) return null
      const slug = typeof data['nameWithOwner'] === 'string' ? data['nameWithOwner'] : ''
      const url = typeof data['url'] === 'string' ? data['url'] : ''
      const slash = slug.indexOf('/')
      if (slash <= 0 || slash === slug.length - 1) return null
      let host: string
      try {
        host = new URL(url).host
      } catch {
        return null
      }
      return { owner: slug.slice(0, slash), name: slug.slice(slash + 1), host }
    },
  }
}

/** A JSON object gh printed on a successful run, or null. */
function jsonOf(r: CommandResult): Record<string, unknown> | null {
  if (r.exitCode !== 0) return null
  try {
    const data: unknown = JSON.parse(r.stdout)
    return data !== null && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** One page of a GraphQL connection: its nodes, and the cursor of the next page or null. */
export type Page = { nodes: unknown[]; next: string | null }

/**
 * Up to `want` nodes that `accept` takes, in order, read from the connection
 * `page(first, after)` asks for. A page asks for the nodes still wanted, at
 * most 100. When `filters` says `accept` drops nodes, each page after the
 * first asks for twice as many as the one before, up to 100.
 */
export function* pages(
  want: number,
  page: (first: number, after: string | undefined) => GhVerb<Page | null>,
  opts: { accept?: (node: unknown) => boolean; filters?: boolean } = {},
): Generator<GhVerb<unknown>, unknown[], unknown> {
  const rows: unknown[] = []
  let after: string | undefined
  let size = Math.min(100, want)
  for (;;) {
    const first = opts.filters === true ? size : Math.min(100, want - rows.length)
    size = Math.min(100, size * 2)
    const got = yield* ask(page(first, after))
    for (const node of got!.nodes) {
      if (rows.length < want && (opts.accept?.(node) ?? true)) rows.push(node)
    }
    if (rows.length >= want || got!.next === null) return rows
    after = got!.next
  }
}

/** A GraphQL variable: a string goes with `-f` as written, a number or boolean with `-F`. `undefined` is left out. */
export type Variables = Record<string, string | number | boolean | undefined>

/** `gh api graphql` argv for `document` and `variables`. */
function graphqlArgv(document: string, variables: Variables): string[] {
  const argv = ['api', 'graphql']
  for (const [key, value] of Object.entries(variables)) {
    if (value === undefined) continue
    if (typeof value === 'string') argv.push('-f', `${key}=${value}`)
    else argv.push('-F', `${key}=${String(value)}`)
  }
  argv.push('-f', `query=${document}`)
  return argv
}

/** A GraphQL response's `data`, or null when it has `errors` or no `data` object. */
function dataOf(r: CommandResult): Record<string, unknown> | null {
  const response = jsonOf(r)
  if (response === null) return null
  const errors = response['errors']
  // As gh counts them: anything but a missing, null or empty list is an error.
  if (errors !== undefined && errors !== null && !(Array.isArray(errors) && errors.length === 0)) {
    return null
  }
  const data = response['data']
  return data !== null && typeof data === 'object' && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : null
}

/**
 * A GraphQL query, read by `read`. A failed call throws the classified
 * failure. With `absent`, a failure that says GitHub has no such thing is
 * `null` instead.
 */
export function query<T>(
  document: string,
  variables: Variables,
  host: string | undefined,
  read: (data: Record<string, unknown>) => T | null,
  opts: { absent?: Thing | undefined } = {},
): GhVerb<T | null> {
  return {
    argv: graphqlArgv(document, variables),
    checked: false,
    readOnly: true,
    env: hostEnv(host),
    absent: opts.absent === undefined ? undefined : noSuch(opts.absent),
    parse(r) {
      const data = dataOf(r)
      return data === null ? null : read(data)
    },
  }
}

/**
 * What a {@link mutation} gave back: GitHub's `data`, or, for a failure the
 * mutation was told to accept, gh's text for it.
 */
export type Mutated =
  { ok: true; data: Record<string, unknown> | null } | { ok: false; text: string }

/**
 * A GraphQL mutation. A failed call throws the classified failure, unless
 * `accept` says its text (stderr, then stdout) is an answer the caller
 * handles: then it comes back as `ok: false`.
 */
export function mutation(
  document: string,
  variables: Variables,
  host: string | undefined,
  accept?: (text: string) => boolean,
): GhVerb<Mutated> {
  const argv = graphqlArgv(document, variables)
  const env = hostEnv(host)
  const text = (r: CommandResult): string => `${r.stderr}\n${r.stdout}`
  const parse = (r: CommandResult): Mutated =>
    r.exitCode === 0 ? { ok: true, data: dataOf(r) } : { ok: false, text: text(r) }
  if (accept === undefined) return { argv, checked: true, readOnly: false, env, parse }
  return { argv, checked: false, readOnly: false, env, absent: (r) => accept(text(r)), parse }
}

/** What a REST call gave back: the decoded body, or null for an empty or unreadable one. */
export interface RestAnswer {
  ok: boolean
  body: unknown
}

/**
 * `gh api -X <method> <path>`, with `body` as JSON on stdin. The path is the
 * caller's: it must already be escaped.
 *
 * Checked unless `answer` is given. With it, a failed call whose body
 * `answer` accepts is returned as `ok: false` rather than thrown.
 */
export function rest(
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  opts: {
    body?: unknown
    host: string | undefined
    answer?: ((body: unknown) => boolean) | undefined
  },
): GhVerb<RestAnswer> {
  const argv = ['api', '-X', method, path]
  const verb: GhVerb<RestAnswer> = {
    argv,
    checked: opts.answer === undefined,
    readOnly: method === 'GET',
    env: hostEnv(opts.host),
    parse: (r) => ({ ok: r.exitCode === 0, body: bodyOf(r) }),
  }
  if (opts.body !== undefined) {
    argv.push('--input', '-')
    verb.input = JSON.stringify(opts.body)
  }
  const answer = opts.answer
  if (answer !== undefined) verb.absent = (r) => answer(bodyOf(r))
  return verb
}

function bodyOf(r: CommandResult): unknown {
  if (r.stdout.trim() === '') return null
  try {
    return JSON.parse(r.stdout) as unknown
  } catch {
    return null
  }
}

/**
 * A failure in gh's own words, for a check gh makes before it calls GitHub:
 * classified as gh's failure with `message` on stderr would be.
 */
export function refuse(argv: readonly string[], message: string): FailureError {
  const failed = new CommandFailed(
    [...argv],
    { exitCode: 1, stdout: '', stderr: `${message}\n` },
    'gh',
  )
  return new FailureError(classifyGhFailure(failed))
}

/** `node[key]` when it is an object. */
export function field(node: unknown, key: string): Record<string, unknown> | null {
  if (node === null || typeof node !== 'object') return null
  const value = (node as Record<string, unknown>)[key]
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** A connection's `nodes` and `pageInfo`, or null when it has no `nodes` array. */
export function connection(node: Record<string, unknown> | null): Page | null {
  if (node === null) return null
  const nodes = node['nodes']
  if (!Array.isArray(nodes)) return null
  const info = field(node, 'pageInfo')
  const next =
    info !== null && info['hasNextPage'] === true && typeof info['endCursor'] === 'string'
      ? info['endCursor']
      : null
  return { nodes, next }
}

/** A value for GitHub search: quoted when it holds a space or a quote, as gh quotes it. */
export function searchValue(value: string): string {
  return /[\s"]/.test(value) ? JSON.stringify(value) : value
}
