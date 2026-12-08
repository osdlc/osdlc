/**
 * The verb table: every `gh` call this library knows, as data.
 *
 * It has the same shape as `@osdlc/typed-git`'s. A {@link GhVerb} pairs the
 * argv to run with the function that reads the result, and nothing here
 * starts a process. So the sync client, the async client and callers with
 * their own runner all use the same definitions and the same parsing.
 *
 * `checked` marks a verb the runner throws for on a non-zero exit, with
 * stderr. That is every mutation, `prDiff`, which is a read, and
 * `rawChecked`. Other queries run unchecked, and `parse` turns a failure into
 * `null`, which is what `soft` returns. The clients' methods that throw read
 * them through `settle` (see `doors.ts`) instead. There a failure throws,
 * except where the verb declares `absent` or is a `probe`.
 */

import { notAnOption, stderrOrError, type CommandResult } from '@osdlc/command-seam'

import {
  parseLabels,
  parsePrActivity,
  parsePrSearchHit,
  parsePullRequest,
  parseRepository,
} from './parse.ts'
import { parseJsonPages } from './pages.ts'
import { isAbsent, type Thing } from './failure.ts'
import { isRepoSlug, parsePrUrl } from './repo.ts'
import type {
  IssueRow,
  Label,
  PrActivityItem,
  PrSearchHit,
  PullRequest,
  Repository,
} from './types.ts'

/** Whether a failed run says GitHub has no such `thing`. Reads the same text the classifier reads. */
function noSuch(thing: Thing): (r: CommandResult) => boolean {
  return (r) => isAbsent(thing, `${r.stderr}\n${r.stdout}`)
}

/** One `gh` invocation: what to run, and how to read what came back. */
export interface GhVerb<T> {
  argv: string[]
  /** True for every mutation, `prDiff` and `rawChecked`: throw on a non-zero exit instead of parsing. */
  checked: boolean
  /**
   * True when the call only reads and changes nothing on GitHub. Every query
   * is read-only, and so is `prDiff`. No mutation is, and neither are `raw`
   * and `rawChecked`, whose argv the library cannot judge. A caller that
   * keeps an allowlist of safe calls can check this before running a verb.
   */
  readOnly: boolean
  /** Written to the child's stdin, for a verb whose payload is too large or structured for argv. */
  input?: string | undefined
  /**
   * Variables to set on the child process, for a target gh has no flag for:
   * `GH_HOST` on `gh search` and `gh repo list`.
   */
  env?: Record<string, string> | undefined
  /**
   * True for `raw` and `rawChecked`, whose caller owns the argv and reads the
   * output itself. `runVerb` then leaves colour to the caller's environment.
   * Every other verb is run with {@link NO_COLOUR_ENV} under its own `env`.
   */
  leaveColour?: boolean | undefined
  /**
   * True for a call whose failure is part of its answer. `installed`,
   * `authStatus`, `api` and `raw` return what `parse` makes of any result,
   * from the plain method and from `try`; they have no soft form. Other reads
   * throw from the plain method when gh exits non-zero.
   */
  probe?: boolean | undefined
  /**
   * Whether a non-zero result is still an answer. For a read of one thing, it
   * says GitHub has no such thing (`prView`, `issueView`, `repoView`), and
   * `parse` makes `null` of it, because a missing item is an answer. For
   * `graphql` with `partial`, it says gh exited 1 over a response that
   * carries `errors` alongside its `data`, and `parse` reads the pages. The
   * plain method returns what `parse` makes of it. Other non-zero results
   * fail the call.
   */
  absent?: ((result: CommandResult) => boolean) | undefined
  parse(result: CommandResult): T
}

/**
 * The repository and host a verb talks to. Both are optional. With no `repo`,
 * gh uses the repository of the clone at the client's working directory. With
 * no `hostname`, it uses gh's default host.
 */
export interface GhTarget {
  /** `owner/name`. */
  repo?: string | undefined
  /**
   * A GitHub host: `github.com`, a GitHub Enterprise Server host such as
   * `github.acme.com`, or a `<tenant>.ghe.com` host. Other forges are not
   * supported, because gh supports only GitHub's API. `''` means the same as
   * `undefined`, so a value read from config can be passed as it is.
   */
  hostname?: string | undefined
}

/**
 * A bare host, with an optional port: letters, digits, dots and hyphens, that
 * starts and ends with a letter or digit, then optionally `:` and digits
 * (`github.com`, `ghe.acme.com`, `localhost:8080`). No scheme, path, spaces or
 * leading `-`, so the value cannot be read by gh as a flag or a URL. It does
 * not check that the host exists or that its labels are well formed, and it
 * does not accept IPv6 literals.
 */
const HOSTNAME = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::\d+)?$/

/** The target's host, or `undefined` when it has none. `''` is "not set". */
function hostOf(target: GhTarget | undefined): string | undefined {
  return target?.hostname === '' ? undefined : target?.hostname
}

/**
 * Throw `RangeError` unless `target.repo` is `owner/name` and
 * `target.hostname` is a bare host. Run by every verb that uses a target, so
 * no text can reach gh as a flag or change the endpoint a call hits.
 */
export function checkTarget(target: GhTarget | undefined): void {
  if (target?.repo !== undefined && !isRepoSlug(target.repo)) {
    throw new RangeError(`repo must be owner/name, got ${JSON.stringify(target.repo)}`)
  }
  const hostname = hostOf(target)
  if (hostname !== undefined && !HOSTNAME.test(hostname)) {
    throw new RangeError(`hostname must be a bare host, got ${JSON.stringify(hostname)}`)
  }
}

/**
 * Throws `TypeError` unless `opts.repo` is set: the options-only form names
 * a repository, so a missing one would silently read the process's own clone.
 */
export function requireRepo(client: string, opts: GhTarget | undefined): void {
  if (typeof opts !== 'object' || opts === null || opts.repo === undefined) {
    throw new TypeError(
      `new ${client}(options) needs options.repo; pass a directory, as new ${client}(cwd, options), for a clone`,
    )
  }
}

/**
 * `[host/]owner/name` for `repo` (else the target's repo), the form `--repo`
 * and `gh repo view` take, or `undefined` when neither names one. The host is
 * the target's, through {@link hostOf}, so a hostname of `''` is "not set".
 * Both are checked first.
 */
function qualifiedRepo(
  target: GhTarget | undefined,
  repo?: string | undefined,
): string | undefined {
  checkTarget(target)
  if (repo !== undefined) checkTarget({ repo })
  const slug = repo ?? target?.repo
  if (slug === undefined) return undefined
  const hostname = hostOf(target)
  return hostname === undefined ? slug : `${hostname}/${slug}`
}

/** `--repo [host/]owner/name` for `pr`, `issue` and `label` verbs. `repo` overrides the target's. */
function repoArgs(target: GhTarget | undefined, repo?: string | undefined): string[] {
  const qualified = qualifiedRepo(target, repo)
  return qualified === undefined ? [] : ['--repo', qualified]
}

/** `--hostname <host>` for `api` and `auth` verbs. */
function hostArgs(target: GhTarget | undefined): string[] {
  checkTarget(target)
  const hostname = hostOf(target)
  return hostname === undefined ? [] : ['--hostname', hostname]
}

/**
 * Variables `runVerb` sets on every verb whose output the library parses.
 * gh colours a pipe when `CLICOLOR_FORCE` or `GH_FORCE_TTY` is set, and the
 * escape codes break JSON and diff parsing. `NO_COLOR` turns colour off. The
 * two force variables map to `undefined`, which removes them (see
 * `CommandRunOptions.env` in @osdlc/command-seam), because gh may read any
 * value as on.
 *
 * `raw` and `rawChecked` do not get it. A caller that parses their output can
 * set it itself: `withDefaults(runner, { env: NO_COLOUR_ENV })` from
 * @osdlc/command-seam, or `env: NO_COLOUR_ENV` on its own run options.
 */
export const NO_COLOUR_ENV: Readonly<Record<string, string | undefined>> = {
  NO_COLOR: '1',
  CLICOLOR_FORCE: undefined,
  GH_FORCE_TTY: undefined,
}

/** `GH_HOST` for the verbs gh gives no host flag. */
function hostEnv(target: GhTarget | undefined): Record<string, string> | undefined {
  checkTarget(target)
  const hostname = hostOf(target)
  return hostname === undefined ? undefined : { GH_HOST: hostname }
}

/**
 * A placeholder gh fills from the clone: `{owner}`, `{repo}` or `{branch}`,
 * or the older `:owner`, `:repo` or `:branch` where no letter, digit or `_`
 * follows.
 */
const GH_PLACEHOLDER = /\{(?:owner|repo|branch)\}|:(?:owner|repo|branch)(?![A-Za-z0-9_])/

/**
 * `endpoint` with `{owner}` and `{repo}` filled from the target. With no
 * target repo they are left for gh to fill from the clone. With one, any
 * placeholder gh would still fill from the clone throws `RangeError`.
 */
function fillRepo(endpoint: string, target: GhTarget | undefined): string {
  checkTarget(target)
  if (target?.repo === undefined) return endpoint
  const [owner, name] = target.repo.split('/') as [string, string]
  const filled = endpoint.replaceAll('{owner}', owner).replaceAll('{repo}', name)
  const left = GH_PLACEHOLDER.exec(filled)?.[0]
  if (left !== undefined) {
    throw new RangeError(
      `api endpoint: gh would fill ${left} from the clone, not from ${target.repo}; write its value into the endpoint`,
    )
  }
  return filled
}

/**
 * The smallest useful set: enough to identify a PR and nothing more.
 *
 * Use it when the question is "which PR is this branch?". `mergeable` and
 * `mergeStateStatus` are left out on purpose. GitHub computes them per PR
 * when asked, so asking for them across many branches can hit the rate
 * limit.
 */
export const PR_REF_FIELDS = ['number', 'state', 'headRefName', 'url'] as const

/**
 * The smaller field set for triage: enough to decide what to do with a PR,
 * without its body, comments, reviews, or check rollup.
 *
 * `mergeable` and `mergeStateStatus` are the costly pair. GitHub computes
 * them only when asked and answers `UNKNOWN` until it has. So a first query
 * over many PRs often needs a retry. `prViewSettled` on the clients does it.
 *
 * `baseRefOid` is left out: gh knows it only from v2.63.0, and an older gh
 * rejects the whole call over a field it does not know. Ask for it with
 * `fields: [...PR_LIST_FIELDS, 'baseRefOid']`; without it
 * `PullRequest.baseRefOid` is `null`.
 */
export const PR_LIST_FIELDS = [
  'number',
  'state',
  'title',
  'url',
  'isDraft',
  'baseRefName',
  'headRefName',
  'headRefOid',
  'isCrossRepository',
  'mergeable',
  'mergeStateStatus',
  'reviewDecision',
  'author',
  'labels',
  'mergedAt',
  'createdAt',
  'updatedAt',
] as const

/** {@link PR_LIST_FIELDS} plus the costly fields, for a single PR. */
export const PR_VIEW_FIELDS = [
  ...PR_LIST_FIELDS,
  'body',
  'comments',
  'reviews',
  'statusCheckRollup',
] as const

/** Parse a `--json` payload that is a single object. */
function oneOrNull(r: CommandResult): PullRequest | null {
  if (r.exitCode !== 0) return null
  let data: unknown
  try {
    data = JSON.parse(r.stdout)
  } catch {
    return null
  }
  return parsePullRequest(data)
}

/**
 * Parse a `--json` payload that is an array. Null, not `[]`, when the call
 * failed. A caller must be able to tell "no PRs" from "couldn't ask".
 */
function manyOrNull(r: CommandResult): PullRequest[] | null {
  return rowsOrNull(r, (item) => parsePullRequest(item))
}

/**
 * A list query's answer: the rows, and whether `limit` cut the list short.
 * The verb asks gh for one row more than `limit`. `truncated` is true when
 * that row came back, and `rows` holds at most `limit`. A query that goes
 * through GitHub search, which returns at most 1000 results, is also
 * `truncated` when 1000 rows came back: `prList` with a non-empty `search` or
 * an `author`, `issueList` with a `label`, and `searchPrs`.
 *
 * `prActivity` has no `limit` and reads every page. Its `truncated` is true
 * when a review held more inline comments than it reads.
 */
export interface ListResult<T> {
  rows: T[]
  truncated: boolean
}

/** Throw `RangeError` unless `limit` is a positive integer. */
function checkLimit(limit: number): void {
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw new RangeError(`limit must be a positive integer, got ${limit}`)
  }
}

/**
 * The most results GitHub search returns for one query. A call that goes
 * through search and gets this many rows may have been cut off by search,
 * whatever the `limit`. gh uses search for `pr list` with a non-empty
 * `--search` or with `--author`, for `issue list` with `--label`, and for
 * `search prs`.
 */
const SEARCH_RESULT_CAP = 1000

/**
 * `rows` cut to `limit`, with whether there were more. With `cap`, reaching
 * it counts as more too, since the source stops there. Null stays null.
 */
function limited<T>(rows: T[] | null, limit: number, cap?: number): ListResult<T> | null {
  if (rows === null) return null
  const truncated = rows.length > limit || (cap !== undefined && rows.length >= cap)
  return { rows: rows.slice(0, limit), truncated }
}

/** A mutation's result carries no value. */
function nothing(): void {}

/**
 * Parse a `gh label list --json name,color,description` payload. Null, not
 * `[]`, when the call failed, as in {@link manyOrNull}. A repo with no labels
 * and a `gh` call that never ran must not give the same value.
 */
function manyLabelsOrNull(r: CommandResult): Label[] | null {
  if (r.exitCode !== 0) return null
  let data: unknown
  try {
    data = JSON.parse(r.stdout || '[]')
  } catch {
    return null
  }
  if (!Array.isArray(data)) return null
  return parseLabels(data)
}

/** The `gh issue list`/`view --json` field set an {@link IssueRow} reads. */
const ISSUE_FIELDS = 'number,title,body,labels,state'

/** Parse one `gh issue list`/`view --json` row into an {@link IssueRow}. */
function parseIssueRow(data: unknown): IssueRow | null {
  if (data === null || typeof data !== 'object') return null
  const rec = data as Record<string, unknown>
  const number = rec['number']
  if (typeof number !== 'number') return null
  return {
    number,
    title: typeof rec['title'] === 'string' ? rec['title'] : '',
    body: typeof rec['body'] === 'string' ? rec['body'] : '',
    labels: parseLabels(rec['labels']),
    state: typeof rec['state'] === 'string' ? rec['state'] : '',
  }
}

/** Parse a `gh issue view --json` payload that is a single object. */
function oneIssueOrNull(r: CommandResult): IssueRow | null {
  if (r.exitCode !== 0) return null
  let data: unknown
  try {
    data = JSON.parse(r.stdout)
  } catch {
    return null
  }
  return parseIssueRow(data)
}

/**
 * Parse a `gh issue list --json` payload that is an array. Null, not `[]`,
 * on failure, as {@link manyOrNull} does for PRs.
 */
function manyIssuesOrNull(r: CommandResult): IssueRow[] | null {
  return rowsOrNull(r, parseIssueRow)
}

// ── queries ─────────────────────────────────────────────────────────────────

/** What to narrow a listing to. Every filter is optional. None means "all open". */
export interface PrListOptions {
  /**
   * `owner/name` to list from, instead of the repository at the client's cwd.
   * The only way to reach a repository this machine has no checkout of.
   */
  repo?: string | undefined
  state?: 'open' | 'closed' | 'merged' | 'all' | undefined
  /** Exact base branch filter (gh-side). */
  base?: string | undefined
  /**
   * Head branch filter, exact: `task/foo` does not match `task/foo-2`. Passed
   * as gh's `--head`, and the rows are filtered again on `headRefName`. Two
   * forks can share a branch name. Ask for `headRepositoryOwner` to tell them
   * apart; it parses to {@link PullRequest.headRepositoryOwner}.
   */
  head?: string | undefined
  /**
   * Every PR whose head branch starts with this prefix, such as `task/`.
   *
   * Sent as a `head:<prefix>` term of a GitHub search, with any `search`
   * grouped after it in parentheses, so an `OR` there cannot escape the
   * prefix. The rows are filtered again on `headRefName`, since GitHub's
   * `head:` match ignores case and git branch names do not.
   *
   * Going through search brings search's limits: a short index lag after a
   * push, the search rate limit, and at most 1000 results, so a `limit` over
   * 999 throws `RangeError`. `truncated` counts the rows gh returned before
   * the case filter, so it can be true with fewer than `limit` rows.
   *
   * Passing it with `head` throws `RangeError`, as does an empty prefix or
   * one holding whitespace, `"`, `(` or `)`, which GitHub search would read
   * as syntax.
   */
  headPrefix?: string | undefined
  /** Raw `--search` query, for anything the flags do not cover. */
  search?: string | undefined
  author?: string | undefined
  limit?: number | undefined
  /** Field subset. Defaults to {@link PR_LIST_FIELDS}. `number` is always requested. */
  fields?: readonly string[] | undefined
}

/** `gh pr list …`: open PRs by default. `opts.repo` overrides the target's repo. */
export function prList(
  opts: PrListOptions = {},
  target?: GhTarget,
): GhVerb<ListResult<PullRequest> | null> {
  const limit = opts.limit ?? 100
  checkLimit(limit)
  const { head, headPrefix } = opts
  if (headPrefix !== undefined) {
    if (head !== undefined) throw new RangeError('prList: pass head or headPrefix, not both')
    if (limit > 999) {
      throw new RangeError(
        `prList: headPrefix goes through GitHub search, which returns at most 1000 results; limit ${limit} is over 999`,
      )
    }
    if (headPrefix === '' || /[\s"()]/.test(headPrefix)) {
      throw new RangeError(
        `prList: headPrefix must be a non-empty branch prefix, got ${JSON.stringify(headPrefix)}`,
      )
    }
  }
  const argv = ['pr', 'list', '--state', opts.state ?? 'open', ...repoArgs(target, opts.repo)]
  if (opts.base !== undefined) argv.push('--base', opts.base)
  if (head !== undefined) argv.push('--head', head)
  // The caller's search is grouped so its `OR` cannot escape the prefix:
  // GitHub search binds AND tighter than OR.
  const own = opts.search?.trim()
  const search =
    headPrefix === undefined
      ? opts.search
      : own === undefined || own === ''
        ? `head:${headPrefix}`
        : `head:${headPrefix} (${own})`
  if (search !== undefined) argv.push('--search', search)
  if (opts.author !== undefined) argv.push('--author', opts.author)
  // A row without `number` does not parse and is dropped, so always ask for it.
  // The head filters below also read `headRefName`.
  const filtered = head !== undefined || headPrefix !== undefined
  const asked = withFields(opts.fields ?? PR_LIST_FIELDS, [
    'number',
    ...(filtered ? ['headRefName'] : []),
  ])
  argv.push('--json', asked.join(','))
  argv.push('--limit', String(limit + 1))
  const keep = (name: string): boolean =>
    head !== undefined ? name === head : headPrefix === undefined || name.startsWith(headPrefix)
  return {
    argv,
    checked: false,
    readOnly: true,
    parse(r) {
      // A search stops at 1000 results, so 1000 rows may be a cut, not the end.
      // `search` here is the one sent, `head:<prefix>` included.
      const result = limited(
        manyOrNull(r),
        limit,
        (search ?? '') !== '' || opts.author !== undefined ? SEARCH_RESULT_CAP : undefined,
      )
      if (result === null || !filtered) return result
      return { ...result, rows: result.rows.filter((pr) => keep(pr.headRefName)) }
    },
  }
}

/** `fields` with each of `required` added once, ahead of the rest. */
function withFields(fields: readonly string[], required: readonly string[]): string[] {
  return [...new Set([...required.filter((f) => !fields.includes(f)), ...fields])]
}

/**
 * Throw `RangeError` when a string bound for gh's argv as a positional
 * argument would read as a flag.
 */
function notAFlag(what: string, value: string): void {
  const message = (v: string) => `${what} must not start with "-", got ${JSON.stringify(v)}`
  notAnOption(value, (v) => new RangeError(message(v)))
}

/**
 * `gh pr view <number|branch|url> --json …`: one PR, with the full field set
 * by default.
 *
 * A branch is the PR whose head is that branch, as gh picks it. A URL names
 * its own repository and host, so the target is not passed with one. A
 * string that starts with `-` throws `RangeError`.
 */
export function prView(
  ref: number | string,
  fields: readonly string[] = PR_VIEW_FIELDS,
  target?: GhTarget,
): GhVerb<PullRequest | null> {
  if (typeof ref === 'string') notAFlag('prView ref', ref)
  // `parsePullRequest` yields null without a `number`, so a field subset that
  // omits it would read as "no such PR". Always ask for it, and each field once.
  const asked = withFields(fields, ['number'])
  const isUrl = typeof ref === 'string' && parsePrUrl(ref) !== null
  // gh reads a selector as a URL only with an http(s) scheme; a scheme-less
  // one (`github.com/o/r/pull/7`, which parsePrUrl accepts) would be taken as
  // a branch name.
  const selector =
    typeof ref === 'string' && isUrl && !/^https?:\/\//i.test(ref.trim())
      ? `https://${ref.trim()}`
      : String(ref)
  return {
    argv: ['pr', 'view', selector, ...(isUrl ? [] : repoArgs(target)), '--json', asked.join(',')],
    checked: false,
    readOnly: true,
    absent: noSuch('pr'),
    parse: oneOrNull,
  }
}

/**
 * Open PRs whose head is exactly `branch`.
 *
 * The usual way to ask "which PR is this branch?". It uses the smallest field
 * set and a small limit. More than one row comes back only when forks
 * share the branch name.
 */
export function openPrsForBranch(
  branch: string,
  limit = 5,
  target?: GhTarget,
): GhVerb<ListResult<PullRequest> | null> {
  return prList({ head: branch, limit, fields: PR_REF_FIELDS }, target)
}

/**
 * `gh pr view <n> --json body -q .body`: just the PR body. Null when gh
 * failed. gh's `-q` output ends with a newline that is not part of the body,
 * so every trailing `\r` and `\n` is trimmed (including any that were part of
 * the body, such as the `\r\n` of a body saved with CRLF line endings).
 */
export function prBody(number: number, target?: GhTarget): GhVerb<string | null> {
  return {
    argv: ['pr', 'view', String(number), ...repoArgs(target), '--json', 'body', '-q', '.body'],
    checked: false,
    readOnly: true,
    parse: (r) => (r.exitCode === 0 ? r.stdout.replace(/[\r\n]+$/, '') : null),
  }
}

/** One `gh api` answer: HTTP status, entity tag, and the decoded JSON body. */
export interface ApiResponse {
  /** True iff gh exited 0 and the status is below 400 (2xx, or a 304 on a conditional GET). */
  ok: boolean
  /** HTTP status, read only when headers were requested (`etag` or `includeHeaders`, which pass `-i`). Without them it is made up from the exit code (200 on exit 0, 0 on failure). */
  status: number
  /** The response `ETag`, when headers were requested and one came back. */
  etag: string | null
  /** The decoded JSON body, whatever gh's exit code (on failure, GitHub's error object). Null when empty (such as a 304) or not valid JSON. */
  body: unknown
  /** `body.message` when the body is an object with a string `message` (GitHub's error text), else null. */
  message: string | null
  /** True when a non-empty body arrived but was not valid JSON (`body` is then null). This includes a failed call with a non-JSON body. */
  malformed: boolean
  /** gh's stderr, trimmed. */
  stderr: string
  /** The runner's own message when gh never ran or was stopped (a failed spawn, a timeout). */
  error?: string | undefined
}

/**
 * Options for {@link api}. All are optional. With none, the call is a plain
 * `gh api <endpoint>` and the response carries no status or ETag.
 */
export interface ApiOptions {
  /** Send `If-None-Match: <etag>` (implies `includeHeaders`). */
  etag?: string | null | undefined
  /** Pass `-i` and read status/ETag off the header block (the last one, if several). */
  includeHeaders?: boolean | undefined
  /**
   * Fetch every page (`--paginate`). `body` is then the pages joined into one
   * array when every page is an array, else the list of pages. When a call
   * fails after some pages, gh 2.45 and later leaves REST array output
   * unfinished, so `body` is null and `malformed` is true.
   * With a non-empty `etag` or `includeHeaders: true` it throws `RangeError`,
   * because with `-i` gh prints a header block per page. `status` is made up from the exit code, as
   * without `-i`.
   */
  paginate?: boolean | undefined
}

/**
 * `gh api [-i] [-H If-None-Match: …] <endpoint>`: a GET against the REST API. `{owner}` and
 * `{repo}` placeholders in the endpoint are filled from the target's repo, or by gh from the
 * cwd's repo when the target names none. Unchecked. Failure is a value (`ok: false`), so a
 * caller can tell a 304 from an outage.
 *
 * Throws `RangeError` before gh runs for a target whose repo is not `owner/name` or whose host
 * is not a bare host, for an endpoint that starts with `-`, for `paginate` with a non-empty
 * `etag` or `includeHeaders: true`, and, with a target repo, for a placeholder gh would still
 * fill from the cwd's clone: `{branch}`, or gh's older `:owner`, `:repo` and `:branch`. Write
 * the branch into the endpoint.
 */
export function api(
  endpoint: string,
  opts: ApiOptions = {},
  target?: GhTarget,
): GhVerb<ApiResponse> {
  notAFlag('api endpoint', endpoint)
  const conditional = opts.etag !== undefined && opts.etag !== null && opts.etag !== ''
  const withHeaders = conditional || opts.includeHeaders === true
  const paginate = opts.paginate === true
  if (paginate && withHeaders) {
    throw new RangeError('api: paginate cannot be combined with etag or includeHeaders')
  }
  const argv = ['api', ...hostArgs(target)]
  if (withHeaders) argv.push('-i')
  if (conditional) argv.push('-H', `If-None-Match: ${opts.etag}`)
  if (paginate) argv.push('--paginate')
  argv.push(fillRepo(endpoint, target))
  return {
    argv,
    checked: false,
    readOnly: true,
    probe: true,
    parse: (r) => (paginate ? parseApiPages(r) : parseApi(r, withHeaders)),
  }
}

/**
 * The pages a paginated run printed, or `null` when they cannot be read whole.
 * Output flagged `outputIncomplete` is not read: cut between two pages it
 * would pass for the whole answer.
 */
function pagesPrinted(r: CommandResult): unknown[] | null {
  return r.outputIncomplete === true ? null : parseJsonPages(r.stdout)
}

/** {@link parseApi} for a paginated run: the pages joined into one array when every page is one. */
function parseApiPages(r: CommandResult): ApiResponse {
  // Everything but the body, which is not one JSON document here.
  const response = parseApi({ ...r, stdout: '' }, false)
  if (r.stdout.trim() === '') return response
  const pages = pagesPrinted(r)
  if (pages === null) return { ...response, malformed: true }
  return { ...response, body: pages.every(Array.isArray) ? pages.flat() : pages }
}

/** `gh api graphql` output as a list of responses: one without `paginate`. */
function graphqlResponses(r: CommandResult, paginate: boolean): unknown[] | null {
  if (paginate) return pagesPrinted(r)
  try {
    return [JSON.parse(r.stdout)]
  } catch {
    return null
  }
}

/**
 * A GraphQL variable filled from the target's repository: its owner, or its
 * name. Make one with {@link fromTarget}.
 *
 * @experimental
 */
export interface FromTarget {
  readonly fromTarget: 'owner' | 'repo'
}

/**
 * A {@link graphql} variable that holds the target repository's owner or
 * name. With a target repo, the value comes from it. Without one, gh fills
 * it from the clone's repository. A plain string is always sent as written,
 * so a real value of `{owner}` stays `{owner}`.
 *
 * ```ts
 * gh.graphql(query, { owner: fromTarget('owner'), name: fromTarget('repo') })
 * ```
 *
 * @experimental
 */
export function fromTarget(part: 'owner' | 'repo'): FromTarget {
  if (part !== 'owner' && part !== 'repo') {
    throw new RangeError(`fromTarget: expected 'owner' or 'repo', got ${JSON.stringify(part)}`)
  }
  return Object.freeze({ fromTarget: part })
}

/**
 * A GraphQL variable. gh sends a string with `-f`, as written, and the rest
 * with `-F`. A {@link FromTarget} is filled from the target's repository.
 *
 * @experimental
 */
export type GraphqlVariable = string | number | boolean | null | FromTarget

/**
 * Options for {@link graphql}.
 *
 * @experimental
 */
export interface GraphqlOptions {
  /**
   * Follow every page (`--paginate`). The query must take
   * `$endCursor: String` and select `pageInfo { hasNextPage endCursor }` on
   * the one connection it pages through. gh follows only that connection, to
   * its end. There is no page cap: to stop early, page yourself (see the
   * README's "Reading every page").
   */
  paginate?: boolean | undefined
  /**
   * Unset or `false`: a page with `errors` fails the call. Pass
   * {@link GraphqlPartialOptions} to read partial pages instead.
   */
  partial?: false | undefined
}

/**
 * Options for {@link graphql} that read a partial answer: each page's `data`
 * with the `errors` that came with it.
 *
 * @experimental
 */
export interface GraphqlPartialOptions extends Omit<GraphqlOptions, 'partial'> {
  /**
   * Return each page as a {@link GraphqlPage}, so a page whose `data` came
   * back with `errors` is still read. GitHub answers this way when part of a
   * query fails: an aliased pull request that was deleted is `null` in
   * `data`, and an error names its path.
   */
  partial: true
}

/**
 * One entry of a GraphQL response's `errors`.
 *
 * @experimental
 */
export interface GraphqlError {
  /** What GitHub said went wrong. `''` when the error had no message. */
  readonly message: string
  /** GitHub's error type, such as `NOT_FOUND` or `FORBIDDEN`. `null` when it gave none. */
  readonly type: string | null
  /**
   * Where in `data` the error happened: field names (an alias, when the
   * query used one) and list indexes, from the root. Empty when the error
   * names no path, as one about the whole query does.
   */
  readonly path: readonly (string | number)[]
}

/**
 * One page of a partial {@link graphql} answer: the page's `data`, and the
 * `errors` that came with it. `errors` is empty for a page that came back
 * whole. A field the errors name is `null` in `data`.
 *
 * @experimental
 */
export interface GraphqlPage {
  readonly data: unknown
  readonly errors: readonly GraphqlError[]
}

/** One `errors` entry, read leniently: a string is its message, anything else counts with none. */
function readGraphqlError(entry: unknown): GraphqlError {
  if (typeof entry === 'string') return { message: entry, type: null, path: [] }
  if (entry === null || typeof entry !== 'object') return { message: '', type: null, path: [] }
  const rec = entry as Record<string, unknown>
  const path = rec['path']
  const wellFormed =
    Array.isArray(path) && path.every((p) => typeof p === 'string' || typeof p === 'number')
  return {
    message: typeof rec['message'] === 'string' ? rec['message'] : '',
    type: typeof rec['type'] === 'string' ? rec['type'] : null,
    path: wellFormed ? (path as (string | number)[]) : [],
  }
}

/**
 * A page's `errors`. None when the field is missing or `null`. gh counts a
 * string as an error, as an array of entries is, so both are read here.
 */
function readGraphqlErrors(errors: unknown): GraphqlError[] {
  if (errors === undefined || errors === null) return []
  return Array.isArray(errors) ? errors.map(readGraphqlError) : [readGraphqlError(errors)]
}

/**
 * True when anything in `value` says `hasNextPage: true`. gh's own test for
 * another page reads the first `pageInfo` it meets. This one reads every
 * `hasNextPage`, so it says yes whenever gh would have, and sometimes when it
 * would not have.
 */
function mentionsNextPage(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(mentionsNextPage)
  if (value === null || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  if (rec['hasNextPage'] === true) return true
  return Object.values(rec).some(mentionsNextPage)
}

/**
 * Read `gh api graphql` output as partial pages, or `null` when it is no
 * answer. Every page must be an object whose `data` is an object.
 *
 * gh exits 1 when a response carries `errors`, after printing it. So a
 * non-zero exit is an answer only when the last page has errors, which is
 * why gh stopped. Any other non-zero exit is a failure that left some output
 * behind, such as earlier pages before a network error. With `paginate`, gh
 * also stops at the first page with errors. When that page says there was a
 * next one, the pages after it were never fetched, so the answer is short and
 * is not read.
 */
function readPartialPages(r: CommandResult, paginate: boolean): GraphqlPage[] | null {
  const pages = graphqlResponses(r, paginate)
  if (pages === null) return null
  const out: GraphqlPage[] = []
  for (const page of pages) {
    if (page === null || typeof page !== 'object') return null
    const rec = page as Record<string, unknown>
    if (rec['data'] === null || typeof rec['data'] !== 'object') return null
    out.push({ data: rec['data'], errors: readGraphqlErrors(rec['errors']) })
  }
  if (r.exitCode !== 0) {
    const last = out.at(-1)
    if (last === undefined || last.errors.length === 0) return null
    if (paginate && mentionsNextPage(last.data)) return null
  }
  return out
}

/**
 * True when any operation in a GraphQL document is a `mutation` or a
 * `subscription`. Strings and comments are dropped first, and only the words
 * outside every `{…}` and `(…)` are read, which is where an operation's
 * keyword stands. So a leading fragment, a leading `,` (an ignored token) or a
 * second operation after a query cannot hide one.
 */
function writesOrStreams(document: string): boolean {
  const code = document.replace(/"""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"|#[^\n]*/g, ' ')
  let depth = 0
  for (const token of code.matchAll(/[{}()]|[_A-Za-z][_0-9A-Za-z]*/g)) {
    const t = token[0]
    if (t === '{' || t === '(') depth += 1
    else if (t === '}' || t === ')') depth = Math.max(0, depth - 1)
    else if (depth === 0 && (t === 'mutation' || t === 'subscription')) return true
  }
  return false
}

/**
 * `gh api graphql -f query=… [--paginate]`: a GraphQL query.
 *
 * Returns each page's `data`, one entry per page (one without `paginate`).
 * Returns null when the call failed, the output did not parse, or any page
 * carries `errors` or lacks `data`. A partial answer counts as a failure. Read one
 * connection across the pages with {@link nodesAt}.
 *
 * With `partial: true` ({@link GraphqlPartialOptions}), returns each page as
 * a {@link GraphqlPage}, its `data` with its `errors`, so a batch of aliased
 * lookups keeps the ones that worked. gh exits 1 for a response with
 * `errors`; the verb declares that result an answer (`absent`), so the
 * methods that throw return it. It is still null when the output did not
 * parse, a page has no `data` object, gh failed for another reason, or
 * `paginate` stopped at a page with errors that says it has a next page. gh
 * stops at the first page with errors, so the pages after it were never
 * fetched.
 *
 * A {@link fromTarget} variable is filled from the target's repo, or by gh
 * from the clone. A plain string is sent as written. A document holding any mutation or
 * subscription throws `RangeError`, as does a variable named `query` or
 * `operationName`, which gh would send as the request's own fields. This is a
 * read, and changes go through `raw`.
 *
 * @experimental
 */
export function graphql(
  query: string,
  variables: Record<string, GraphqlVariable> | undefined,
  opts: GraphqlPartialOptions,
  target?: GhTarget,
): GhVerb<GraphqlPage[] | null>
export function graphql(
  query: string,
  variables?: Record<string, GraphqlVariable>,
  opts?: GraphqlOptions,
  target?: GhTarget,
): GhVerb<unknown[] | null>
export function graphql(
  query: string,
  variables: Record<string, GraphqlVariable> | undefined,
  opts: GraphqlOptions | GraphqlPartialOptions,
  target?: GhTarget,
): GhVerb<unknown[] | GraphqlPage[] | null>
export function graphql(
  query: string,
  variables: Record<string, GraphqlVariable> = {},
  opts: GraphqlOptions | GraphqlPartialOptions = {},
  target?: GhTarget,
): GhVerb<unknown[] | GraphqlPage[] | null> {
  checkTarget(target)
  if (writesOrStreams(query)) {
    throw new RangeError('graphql: only queries are allowed; send a mutation through raw')
  }
  const paginate = opts.paginate === true
  if (paginate && !query.includes('$endCursor')) {
    throw new RangeError('graphql: paginate needs a query that takes $endCursor')
  }
  const argv = ['api', 'graphql', ...hostArgs(target)]
  if (paginate) argv.push('--paginate')
  const [owner, name] = target?.repo?.split('/') ?? []
  for (const [key, value] of Object.entries(variables)) {
    // gh lifts `query` and `operationName` out of the variables into the
    // request itself, so either would replace the checked document or pick
    // another operation in it.
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || key === 'query' || key === 'operationName') {
      throw new RangeError(`graphql: bad variable name ${JSON.stringify(key)}`)
    }
    if (typeof value === 'object' && value !== null) {
      const part = value.fromTarget
      if (part !== 'owner' && part !== 'repo') {
        throw new RangeError(`graphql: variable ${key} is not a fromTarget marker`)
      }
      const filled = part === 'owner' ? owner : name
      // `-F` lets gh fill the placeholder from the clone; `-f` never fills.
      if (filled !== undefined) argv.push('-f', `${key}=${filled}`)
      else argv.push('-F', `${key}={${part}}`)
    } else if (typeof value === 'string') {
      argv.push('-f', `${key}=${value}`)
    } else {
      argv.push('-F', `${key}=${value === null ? 'null' : String(value)}`)
    }
  }
  argv.push('-f', `query=${query}`)
  if (opts.partial === true) {
    // `settle` calls `absent` and then `parse` on the same result, so each
    // result's output is parsed once and kept here.
    const read = new WeakMap<CommandResult, GraphqlPage[] | null>()
    const pagesOf = (r: CommandResult): GraphqlPage[] | null => {
      if (!read.has(r)) read.set(r, readPartialPages(r, paginate))
      return read.get(r) ?? null
    }
    return {
      argv,
      checked: false,
      readOnly: true,
      // A response with errors exits 1. When it still holds the pages, it is
      // the answer, not a failure.
      absent: (r) => pagesOf(r) !== null,
      parse: pagesOf,
    }
  }
  return {
    argv,
    checked: false,
    readOnly: true,
    parse(r) {
      if (r.exitCode !== 0) return null
      const pages = graphqlResponses(r, paginate)
      if (pages === null) return null
      const out: unknown[] = []
      for (const page of pages) {
        if (page === null || typeof page !== 'object') return null
        const rec = page as Record<string, unknown>
        if (Array.isArray(rec['errors']) && rec['errors'].length > 0) return null
        if (rec['data'] === null || typeof rec['data'] !== 'object') return null
        out.push(rec['data'])
      }
      return out
    },
  }
}

/**
 * The `nodes` of one connection, joined across {@link graphql} pages. It
 * follows `path` into each page and takes its `nodes` array. Null when `pages` is
 * null, or any page lacks the path or a `nodes` array, so a page that came
 * back short is never read as fewer rows.
 *
 * With `{ partial: true }`, it reads the {@link GraphqlPage}s of a partial
 * `graphql` call. It follows `path` into each page's `data`, and returns the
 * joined `nodes` with every error of every page, as {@link PartialNodes}. A
 * node that failed is `null` among the nodes, and its error's `path` names
 * it. It is null on the same terms as the plain form: a connection that is
 * itself `null` because of an error has no nodes to give, and the errors are
 * on the pages.
 *
 * @experimental
 */
export function nodesAt(
  pages: readonly GraphqlPage[] | null,
  path: readonly string[],
  opts: { partial: true },
): PartialNodes | null
export function nodesAt(pages: readonly unknown[] | null, path: readonly string[]): unknown[] | null
export function nodesAt(
  pages: readonly unknown[] | null,
  path: readonly string[],
  opts: { partial?: boolean | undefined } = {},
): unknown[] | PartialNodes | null {
  if (pages === null) return null
  const partial = opts.partial === true
  const nodes: unknown[] = []
  const errors: GraphqlError[] = []
  for (const page of pages) {
    let at: unknown = page
    if (partial) {
      if (page === null || typeof page !== 'object') return null
      const { data, errors: pageErrors } = page as Partial<GraphqlPage>
      if (!Array.isArray(pageErrors)) return null
      // Read each entry as `graphql` does, so a hand-built page cannot pass
      // a malformed error through as a GraphqlError.
      errors.push(...(pageErrors as unknown[]).map(readGraphqlError))
      at = data
    }
    for (const key of path) {
      if (at === null || typeof at !== 'object') return null
      at = (at as Record<string, unknown>)[key]
    }
    if (at === null || typeof at !== 'object') return null
    const found = (at as Record<string, unknown>)['nodes']
    if (!Array.isArray(found)) return null
    nodes.push(...found)
  }
  return partial ? { nodes, errors } : nodes
}

/**
 * One connection's nodes across partial {@link graphql} pages, and the errors
 * that came with them. What {@link nodesAt} returns with `{ partial: true }`.
 *
 * @experimental
 */
export interface PartialNodes {
  /** The joined `nodes`. A node GitHub could not resolve is `null`. */
  readonly nodes: unknown[]
  /** Every error of every page, in page order, including any outside `path`. */
  readonly errors: readonly GraphqlError[]
}

/** Split one header block off the front of `text`: the block, and what follows its blank line. */
function takeHeaderBlock(text: string): { block: string; rest: string } {
  const crlf = text.indexOf('\r\n\r\n')
  const lf = text.indexOf('\n\n')
  const useCrlf = crlf >= 0 && (lf < 0 || crlf < lf)
  const sepIdx = useCrlf ? crlf : lf
  if (sepIdx < 0) return { block: text, rest: '' }
  return { block: text.slice(0, sepIdx), rest: text.slice(sepIdx + (useCrlf ? 4 : 2)) }
}

const STATUS_LINE = /^HTTP\/[\d.]+\s+\d{3}/i

/**
 * Split a `gh api -i` payload (status line + headers, blank line, body) and decode it.
 * A real `gh` prints one block. If there are several, the last one is read:
 * its status and ETag, and the body that follows it.
 */
function parseApi(r: CommandResult, withHeaders: boolean): ApiResponse {
  let status = r.exitCode === 0 ? 200 : 0
  let etag: string | null = null
  let bodyText = r.stdout
  if (withHeaders) {
    let { block: headerBlock, rest } = takeHeaderBlock(r.stdout)
    while (STATUS_LINE.test(rest)) ({ block: headerBlock, rest } = takeHeaderBlock(rest))
    bodyText = rest.replace(/^[\r\n]+/, '')
    const statusMatch = headerBlock.match(/HTTP\/[\d.]+\s+(\d{3})/i)
    if (statusMatch) status = Number(statusMatch[1])
    const etagMatch = headerBlock.match(/^etag:\s*(.+)$/im)
    if (etagMatch) etag = etagMatch[1]!.trim()
  }
  let body: unknown = null
  let malformed = false
  if (bodyText.trim() !== '') {
    try {
      body = JSON.parse(bodyText)
    } catch {
      malformed = true
    }
  }
  const ok = r.exitCode === 0 && status >= 200 && status < 400
  const rawMessage =
    body !== null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)['message']
      : undefined
  return {
    ok,
    status,
    etag,
    body,
    message: typeof rawMessage === 'string' ? rawMessage : null,
    malformed,
    stderr: r.stderr.trim(),
    ...(r.error === undefined ? {} : { error: r.error }),
  }
}

/** `gh --version`: checks that `gh` is installed. True when `gh` runs. */
export function installed(): GhVerb<boolean> {
  return {
    argv: ['--version'],
    checked: false,
    readOnly: true,
    probe: true,
    parse: (r) => r.exitCode === 0,
  }
}

/**
 * What `gh auth status` said: whether it passed, and its output (stderr, else the runner's
 * `error`, else stdout), trimmed.
 */
export interface AuthStatus {
  ok: boolean
  detail: string
}

/** `gh auth status [--hostname <host>]`: checks credentials, for one host when the target names it. */
export function authStatus(target?: GhTarget): GhVerb<AuthStatus> {
  return {
    argv: ['auth', 'status', ...hostArgs(target)],
    checked: false,
    readOnly: true,
    probe: true,
    parse: (r) => ({ ok: r.exitCode === 0, detail: stderrOrError(r) || r.stdout.trim() }),
  }
}

/**
 * `gh label list --json name,color,description`: every label on the repo,
 * up to `limit` (default 1000. `gh`'s own default is 30).
 */
export function labelList(
  opts: { limit?: number | undefined } = {},
  target?: GhTarget,
): GhVerb<ListResult<Label> | null> {
  const limit = opts.limit ?? 1000
  checkLimit(limit)
  return {
    argv: [
      'label',
      'list',
      ...repoArgs(target),
      '--json',
      'name,color,description',
      '--limit',
      String(limit + 1),
    ],
    checked: false,
    readOnly: true,
    parse: (r) => limited(manyLabelsOrNull(r), limit),
  }
}

/** What to narrow an issue listing to. Every filter is optional. */
export interface IssueListOptions {
  /** Exact label filter, applied by `gh`. */
  label?: string | undefined
  /** The most issues to return. Defaults to 200. */
  limit?: number | undefined
}

/** `gh issue list --json …`: open issues, optionally by label. */
export function issueList(
  opts: IssueListOptions = {},
  target?: GhTarget,
): GhVerb<ListResult<IssueRow> | null> {
  const limit = opts.limit ?? 200
  checkLimit(limit)
  const argv = ['issue', 'list', ...repoArgs(target)]
  if (opts.label !== undefined) argv.push('--label', opts.label)
  argv.push('--json', ISSUE_FIELDS, '--limit', String(limit + 1))
  // gh lists issues by label through search, which stops at 1000 results.
  const cap = opts.label === undefined ? undefined : SEARCH_RESULT_CAP
  return {
    argv,
    checked: false,
    readOnly: true,
    parse: (r) => limited(manyIssuesOrNull(r), limit, cap),
  }
}

/** `gh issue view <n> --json …`: one issue, same field set as {@link issueList}. */
export function issueView(number: number, target?: GhTarget): GhVerb<IssueRow | null> {
  return {
    argv: ['issue', 'view', String(number), ...repoArgs(target), '--json', ISSUE_FIELDS],
    checked: false,
    readOnly: true,
    absent: noSuch('issue'),
    parse: oneIssueOrNull,
  }
}

/** The `gh repo list`/`view --json` fields a {@link Repository} reads. */
export const REPO_FIELDS = [
  'nameWithOwner',
  'description',
  'defaultBranchRef',
  'visibility',
  'isArchived',
  'url',
] as const

/** The `gh search prs --json` fields a {@link PrSearchHit} reads. */
export const SEARCH_PR_FIELDS = [
  'number',
  'title',
  'state',
  'url',
  'isDraft',
  'repository',
  'author',
  'labels',
  'createdAt',
  'updatedAt',
  'closedAt',
] as const

/** Parse a `--json` array payload with `parse`, dropping rows it rejects. Null on failure. */
function rowsOrNull<T>(r: CommandResult, parse: (raw: unknown) => T | null): T[] | null {
  if (r.exitCode !== 0) return null
  let data: unknown
  try {
    data = JSON.parse(r.stdout || '[]')
  } catch {
    return null
  }
  if (!Array.isArray(data)) return null
  return data.map(parse).filter((row): row is T => row !== null)
}

/** What to narrow a repository listing to. Every filter is optional. */
export interface RepoListOptions {
  /** True for archived repositories only, false to leave them out. Both when absent. */
  archived?: boolean | undefined
  visibility?: 'public' | 'private' | 'internal' | undefined
  /** The most repositories to return. Defaults to 100. */
  limit?: number | undefined
  /** Field subset. Defaults to {@link REPO_FIELDS}. `nameWithOwner` is always asked for. */
  fields?: readonly string[] | undefined
}

/**
 * `gh repo list <owner> --json …`: an owner's repositories. The host comes
 * from the target (`GH_HOST`). The target's repo is not used. Each row's
 * `owner` is in GitHub's casing, not as passed. To build paths that match
 * your config, use your own value.
 */
export function repoList(
  owner: string,
  opts: RepoListOptions = {},
  target?: GhTarget,
): GhVerb<ListResult<Repository> | null> {
  notAFlag('repoList owner', owner)
  const limit = opts.limit ?? 100
  checkLimit(limit)
  const argv = ['repo', 'list', owner]
  if (opts.archived === true) argv.push('--archived')
  if (opts.archived === false) argv.push('--no-archived')
  if (opts.visibility !== undefined) argv.push('--visibility', opts.visibility)
  argv.push('--json', withFields(opts.fields ?? REPO_FIELDS, ['nameWithOwner']).join(','))
  argv.push('--limit', String(limit + 1))
  return {
    argv,
    checked: false,
    readOnly: true,
    env: hostEnv(target),
    parse: (r) => limited(rowsOrNull(r, parseRepository), limit),
  }
}

/**
 * `gh repo view [<[host/]owner/name>] --json …`: one repository. That is `repo`,
 * else the target's repo, else the clone at the client's cwd. The result's
 * `owner` and `name` are in GitHub's casing, not as passed.
 */
export function repoView(
  repo?: string | undefined,
  fields: readonly string[] = REPO_FIELDS,
  target?: GhTarget,
): GhVerb<Repository | null> {
  // The same `[host/]owner/name` rule as `--repo`.
  const qualified = qualifiedRepo(target, repo)
  const argv = ['repo', 'view']
  if (qualified !== undefined) argv.push(qualified)
  argv.push('--json', withFields(fields, ['nameWithOwner']).join(','))
  return {
    argv,
    checked: false,
    readOnly: true,
    absent: noSuch('repo'),
    parse(r) {
      if (r.exitCode !== 0) return null
      try {
        return parseRepository(JSON.parse(r.stdout))
      } catch {
        return null
      }
    },
  }
}

/** What to narrow a pull request search to. Every filter is optional. */
export interface SearchPrsOptions {
  /** Only repositories this user or organization owns. */
  owner?: string | undefined
  /** Only this `owner/name` repository. */
  repo?: string | undefined
  /** `merged` is `--merged`. `open` and `closed` are `--state`. */
  state?: 'open' | 'closed' | 'merged' | undefined
  /** The most hits to return. Defaults to 100. */
  limit?: number | undefined
  /** Field subset. Defaults to {@link SEARCH_PR_FIELDS}. `number` is always asked for. */
  fields?: readonly string[] | undefined
}

/**
 * `gh search prs [flags] -- <query>`: pull requests across repositories,
 * with GitHub's search syntax in `query` (it may start with `-`, as in
 * `-label:bug`). The host comes from the target (`GH_HOST`). The target's
 * repo is not used, so pass `opts.repo` or `opts.owner` to narrow.
 */
export function searchPrs(
  query: string,
  opts: SearchPrsOptions = {},
  target?: GhTarget,
): GhVerb<ListResult<PrSearchHit> | null> {
  const limit = opts.limit ?? 100
  checkLimit(limit)
  const argv = ['search', 'prs']
  if (opts.owner !== undefined) {
    notAFlag('searchPrs owner', opts.owner)
    argv.push('--owner', opts.owner)
  }
  if (opts.repo !== undefined) {
    checkTarget({ repo: opts.repo })
    argv.push('--repo', opts.repo)
  }
  if (opts.state === 'merged') argv.push('--merged')
  else if (opts.state !== undefined) argv.push('--state', opts.state)
  argv.push('--json', withFields(opts.fields ?? SEARCH_PR_FIELDS, ['number']).join(','))
  // gh refuses a search limit over 1000, so ask for at most that. 1000 rows
  // then read as truncated: search may hold more.
  argv.push('--limit', String(Math.min(limit + 1, SEARCH_RESULT_CAP)))
  if (query !== '') argv.push('--', query)
  return {
    argv,
    checked: false,
    readOnly: true,
    env: hostEnv(target),
    parse: (r) => limited(rowsOrNull(r, parsePrSearchHit), limit, SEARCH_RESULT_CAP),
  }
}

// ── mutations (checked: a non-zero exit throws the classified failure) ──────

/**
 * Options for {@link createPr}. `head` is the branch to merge from and `base`
 * the branch to merge into. `draft` opens the PR as a draft.
 */
export interface CreatePrOptions {
  head: string
  base: string
  title: string
  body: string
  draft?: boolean | undefined
}

/**
 * `gh pr create …`, returning the new PR's URL: the last line gh printed that
 * starts with `http://` or `https://`. `''` when it printed none, as
 * {@link prComment} does. A line after the URL, such as a tip, is skipped.
 */
export function createPr(opts: CreatePrOptions, target?: GhTarget): GhVerb<string> {
  const argv = ['pr', 'create', ...repoArgs(target), '--head', opts.head, '--base', opts.base]
  if (opts.draft) argv.push('--draft')
  argv.push('--title', opts.title, '--body', opts.body)
  return {
    argv,
    checked: true,
    readOnly: false,
    parse(r) {
      const urls = r.stdout
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => /^https?:\/\//.test(l))
      return urls[urls.length - 1] ?? ''
    },
  }
}

/** `gh pr edit <n>`: change the title or the body. */
export function editPr(
  number: number,
  opts: { title?: string | undefined; body?: string | undefined },
  target?: GhTarget,
): GhVerb<void> {
  const argv = ['pr', 'edit', String(number), ...repoArgs(target)]
  if (opts.title !== undefined) argv.push('--title', opts.title)
  if (opts.body !== undefined) argv.push('--body', opts.body)
  return { argv, checked: true, readOnly: false, parse: nothing }
}

/** `gh pr edit <n> --body`: rewrite just the body. */
export function editPrBody(number: number, body: string, target?: GhTarget): GhVerb<void> {
  return editPr(number, { body }, target)
}

/** `gh pr update-branch <n> [--rebase]`: bring the head up to date with its base. */
export function prUpdateBranch(
  number: number,
  style: 'merge' | 'rebase' = 'merge',
  target?: GhTarget,
): GhVerb<void> {
  const argv = ['pr', 'update-branch', String(number), ...repoArgs(target)]
  if (style === 'rebase') argv.push('--rebase')
  return { argv, checked: true, readOnly: false, parse: nothing }
}

/** `gh pr ready <n> [--undo]`: mark a draft PR ready for review, or (with `draft`) convert it back to a draft. */
export function prSetDraft(number: number, draft: boolean, target?: GhTarget): GhVerb<void> {
  const argv = ['pr', 'ready', String(number), ...repoArgs(target)]
  if (draft) argv.push('--undo')
  return { argv, checked: true, readOnly: false, parse: nothing }
}

/**
 * `gh api -X PATCH repos/{owner}/{repo}/issues/comments/<id> -f body=…`: rewrite one
 * conversation comment.
 *
 * `commentId` is the comment's numeric REST id, as text. That is the `id` that
 * `gh api repos/{owner}/{repo}/issues/<n>/comments` returns. It is not the
 * GraphQL node id (such as `IC_kw…`) that `gh pr view --json comments` gives
 * in `Comment.id`. The REST path answers 404 for a node id.
 *
 * Throws `RangeError` when `commentId` is not all digits, so a node id fails
 * at once and no text can change which endpoint the PATCH reaches.
 *
 * @experimental
 */
export function issueCommentEdit(commentId: string, body: string, target?: GhTarget): GhVerb<void> {
  if (!/^[0-9]+$/.test(commentId)) {
    throw new RangeError(
      `issueCommentEdit: commentId must be a numeric REST id, got ${JSON.stringify(commentId)}`,
    )
  }
  return {
    argv: [
      'api',
      ...hostArgs(target),
      '-X',
      'PATCH',
      fillRepo(`repos/{owner}/{repo}/issues/comments/${commentId}`, target),
      '-f',
      `body=${body}`,
    ],
    checked: true,
    readOnly: false,
    parse: nothing,
  }
}

/** How {@link prMerge} lands the commits: `squash` into one, `merge` with a merge commit, or `rebase`. */
export type PrMergeMethod = 'squash' | 'merge' | 'rebase'

/**
 * `gh pr merge <n> --<method> --match-head-commit <sha>`. The head sha is
 * required. GitHub refuses the merge when the PR head moved since the caller
 * checked it. So a push that lands between the check and the merge cannot be
 * merged without review. The branch is left alone (no `--delete-branch`).
 * Deleting it is the caller's job.
 */
export function prMerge(
  number: number,
  opts: { method: PrMergeMethod; headSha: string },
  target?: GhTarget,
): GhVerb<void> {
  const argv = [
    'pr',
    'merge',
    String(number),
    ...repoArgs(target),
    `--${opts.method}`,
    '--match-head-commit',
    opts.headSha,
  ]
  return { argv, checked: true, readOnly: false, parse: nothing }
}

/** One review thread: whether it is resolved and who spoke last. */
export interface ReviewThread {
  isResolved: boolean
  isOutdated: boolean
  /** Login of the author of the thread's newest comment. Null when the account is gone. */
  lastCommentAuthor: string | null
}

const REVIEW_THREADS_QUERY =
  'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){pageInfo{hasNextPage} nodes{isResolved isOutdated comments(last:1){nodes{author{login}}}}}}}}'

/**
 * A PR's review threads over GraphQL (`gh pr view --json` has no thread
 * field). Null, never `[]`, when the call failed, the payload was not the
 * expected shape, or more than 100 threads exist. A caller deciding whether a
 * PR is clear to merge must tell "could not tell" from "no threads".
 */
export function prReviewThreads(number: number, target?: GhTarget): GhVerb<ReviewThread[] | null> {
  checkTarget(target)
  // `-F` lets gh fill the placeholders from the clone. Real values go as plain strings.
  const [owner, name] = target?.repo?.split('/') ?? []
  const repo =
    owner === undefined || name === undefined
      ? ['-F', 'owner={owner}', '-F', 'name={repo}']
      : ['-f', `owner=${owner}`, '-f', `name=${name}`]
  return {
    argv: [
      'api',
      'graphql',
      ...hostArgs(target),
      ...repo,
      '-F',
      `number=${number}`,
      '-f',
      `query=${REVIEW_THREADS_QUERY}`,
    ],
    checked: false,
    readOnly: true,
    parse(r) {
      if (r.exitCode !== 0) return null
      let data: unknown
      try {
        data = JSON.parse(r.stdout)
      } catch {
        return null
      }
      type Node = {
        isResolved?: unknown
        isOutdated?: unknown
        comments?: { nodes?: { author?: { login?: unknown } | null }[] }
      }
      const threads = (
        data as {
          data?: {
            repository?: {
              pullRequest?: {
                reviewThreads?: { pageInfo?: { hasNextPage?: unknown }; nodes?: Node[] }
              } | null
            } | null
          }
        }
      )?.data?.repository?.pullRequest?.reviewThreads
      if (threads === undefined || !Array.isArray(threads.nodes)) return null
      if (threads.pageInfo?.hasNextPage === true) return null
      return threads.nodes.map((n) => {
        const login = n.comments?.nodes?.[0]?.author?.login
        return {
          isResolved: n.isResolved === true,
          isOutdated: n.isOutdated === true,
          lastCommentAuthor: typeof login === 'string' ? login : null,
        }
      })
    },
  }
}

/**
 * The timeline item types {@link prActivity} reads, by their GraphQL
 * `itemTypes` names: what was written, what was pushed, and changes of
 * state. Labels, assignees, review requests, references and the other item
 * types are left out.
 */
const PR_ACTIVITY_ITEM_TYPES = [
  'ISSUE_COMMENT',
  'PULL_REQUEST_REVIEW',
  'PULL_REQUEST_COMMIT',
  'CLOSED_EVENT',
  'REOPENED_EVENT',
  'MERGED_EVENT',
  'READY_FOR_REVIEW_EVENT',
  'CONVERT_TO_DRAFT_EVENT',
  'HEAD_REF_FORCE_PUSHED_EVENT',
  'BASE_REF_CHANGED_EVENT',
]

/**
 * The most inline comments read per review and per review thread, and the
 * most review threads read. More makes the answer `truncated`. gh follows
 * only the timeline's own pages.
 */
const PR_ACTIVITY_REVIEW_COMMENTS = 100
const PR_ACTIVITY_REVIEW_THREADS = 100

const ACTOR = 'author { __typename login }'
const TEXT = 'fullDatabaseId body lastEditedAt url'
const REVIEW_COMMENT = `id ${ACTOR} createdAt ${TEXT} path line originalLine outdated replyTo { id fullDatabaseId }`

/**
 * The query {@link prActivity} sends. gh follows the first `pageInfo` in the
 * answer, so the timeline's is the only one, and comes first.
 *
 * The timeline leaves out a review that only replies in an existing thread,
 * and so its comments. `reviewThreads` holds every inline comment, and is
 * sent again on every page.
 */
const PR_ACTIVITY_QUERY = [
  'query($owner: String!, $name: String!, $number: Int!, $since: DateTime, $endCursor: String) {',
  '  repository(owner: $owner, name: $name) {',
  '    pullRequest(number: $number) {',
  `      timelineItems(first: 100, after: $endCursor, since: $since, itemTypes: [${PR_ACTIVITY_ITEM_TYPES.join(', ')}]) {`,
  '        pageInfo { hasNextPage endCursor }',
  '        nodes {',
  '          __typename',
  `          ... on IssueComment { id ${ACTOR} createdAt ${TEXT} }`,
  `          ... on PullRequestReview { id ${ACTOR} state submittedAt ${TEXT}`,
  `            comments(first: ${PR_ACTIVITY_REVIEW_COMMENTS}) { totalCount nodes { ${REVIEW_COMMENT} } } }`,
  '          ... on PullRequestCommit { id commit { oid committedDate messageHeadline author { user { __typename login } } } }',
  '          ... on ClosedEvent { id actor { __typename login } createdAt }',
  '          ... on ReopenedEvent { id actor { __typename login } createdAt }',
  // `Commit` here, `Commit!` on a commit: one response key may not have both.
  '          ... on MergedEvent { id actor { __typename login } createdAt mergeCommit: commit { oid } }',
  '          ... on ReadyForReviewEvent { id actor { __typename login } createdAt }',
  '          ... on ConvertToDraftEvent { id actor { __typename login } createdAt }',
  '          ... on HeadRefForcePushedEvent { id actor { __typename login } createdAt beforeCommit { oid } afterCommit { oid } }',
  '          ... on BaseRefChangedEvent { id actor { __typename login } createdAt previousRefName currentRefName }',
  '        }',
  '      }',
  `      reviewThreads(first: ${PR_ACTIVITY_REVIEW_THREADS}) { totalCount nodes {`,
  `        comments(first: ${PR_ACTIVITY_REVIEW_COMMENTS}) { totalCount nodes { ${REVIEW_COMMENT}`,
  `          pullRequestReview { id ${ACTOR} state submittedAt ${TEXT} } } } } }`,
  '    }',
  '  }',
  '}',
].join('\n')

/** An ISO 8601 date and time with a zone: `2026-11-05T09:30:00Z`, `2026-11-05T10:30:00.5+01:00`. */
const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i

/**
 * The time `text` names, in milliseconds, or `NaN` unless it is an
 * {@link ISO_DATE_TIME} on a real calendar day. `Date.parse` alone reads
 * `02-30` as March 2nd and hour 24 as the next day.
 */
function isoTime(text: string): number {
  const m = ISO_DATE_TIME.exec(text)
  if (m === null) return Number.NaN
  const [year, month, day, hour] = m.slice(1, 5).map(Number) as [number, number, number, number]
  // Not `Date.UTC`, which reads the years 0 to 99 as 1900 to 1999.
  const calendar = new Date(0)
  calendar.setUTCFullYear(year, month - 1, day)
  const real =
    calendar.getUTCFullYear() === year &&
    calendar.getUTCMonth() === month - 1 &&
    calendar.getUTCDate() === day &&
    hour <= 23
  return real ? Date.parse(text) : Number.NaN
}

/**
 * Options for {@link prActivity}.
 *
 * @experimental
 */
export interface PrActivityOptions {
  /**
   * Only the items GitHub's `since` filter keeps: an ISO 8601 date and time
   * with a zone, such as `2026-11-05T09:30:00Z`. It is sent in UTC. `null`
   * and `''` mean the same as leaving it out, so a stored value can be passed
   * as it is. Anything else throws `RangeError`.
   */
  since?: string | null | undefined
}

/**
 * A pull request's activity as one list: its comments, reviews and their
 * inline comments, commits, force pushes, and changes of state (closed,
 * reopened, merged, ready for review, back to draft, a new base). It reads
 * the PR's GraphQL `timelineItems` and follows every page.
 *
 * The rows are in GitHub's timeline order, oldest first, and each review is
 * followed by its inline comments. The timeline leaves out a review that
 * only replies in an existing thread. Such a review and its replies are read
 * from the PR's review threads and placed by time, before the first timeline
 * row that is newer. `truncated` is true when a review or a thread held more
 * than 100 inline comments, or the PR has more than 100 review threads: only
 * the first 100 are read.
 *
 * With `since`, GitHub filters the timeline itself and returns only the
 * items it dates from that time on. GitHub does not say whether an item at
 * exactly `since` is kept, and its times are to the second, so to poll, pass
 * the newest `at` seen and drop the ids already seen. Nor does it say that
 * an older item edited later comes back, so read without `since` to see
 * edits. Review threads take no `since`, so a reply read from them is kept
 * when its own time is at or after `since`.
 *
 * Null when the call failed or a page could not be read whole, as for
 * {@link graphql}. GitHub's "Could not resolve to a PullRequest" is `absent`,
 * so the methods that throw return `null` for a PR that does not exist. A
 * `number` that is not a positive integer throws `RangeError`.
 *
 * @experimental
 */
export function prActivity(
  number: number,
  opts: PrActivityOptions = {},
  target?: GhTarget,
): GhVerb<ListResult<PrActivityItem> | null> {
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new RangeError(`prActivity: number must be a positive integer, got ${number}`)
  }
  const variables: Record<string, GraphqlVariable> = {
    owner: fromTarget('owner'),
    name: fromTarget('repo'),
    number,
  }
  const since = opts.since
  if (since !== undefined && since !== null && since !== '') {
    const time = isoTime(since)
    if (Number.isNaN(time)) {
      throw new RangeError(
        `prActivity: since must be an ISO 8601 date and time with a zone, got ${JSON.stringify(since)}`,
      )
    }
    variables['since'] = new Date(time).toISOString()
  }
  const sinceTime = typeof variables['since'] === 'string' ? Date.parse(variables['since']) : null
  const query = graphql(PR_ACTIVITY_QUERY, variables, { paginate: true }, target)
  return {
    ...query,
    absent: noSuch('pr'),
    parse(r) {
      const pages = query.parse(r)
      return pages === null ? null : parsePrActivity(pages, sinceTime)
    },
  }
}

/** A label to create. `color` is hex digits such as `d73a4a`. */
export interface CreateLabelOptions {
  name: string
  color: string
  description: string
}

/**
 * `gh label create <name> --color <hex> --description <text> --force`.
 * `--force` makes it safe to repeat. When the label already exists, its color
 * and description are set to these instead of failing.
 */
export function createLabel(opts: CreateLabelOptions, target?: GhTarget): GhVerb<void> {
  notAFlag('createLabel name', opts.name)
  const argv = [
    'label',
    'create',
    opts.name,
    ...repoArgs(target),
    '--color',
    opts.color,
    '--description',
    opts.description,
    '--force',
  ]
  return { argv, checked: true, readOnly: false, parse: nothing }
}

/** `gh label edit <name>`: change the color or description. A flag not given is left out. */
export function editLabel(
  name: string,
  opts: { color?: string | undefined; description?: string | undefined },
  target?: GhTarget,
): GhVerb<void> {
  notAFlag('editLabel name', name)
  const argv = ['label', 'edit', name, ...repoArgs(target)]
  if (opts.color !== undefined) argv.push('--color', opts.color)
  if (opts.description !== undefined) argv.push('--description', opts.description)
  return { argv, checked: true, readOnly: false, parse: nothing }
}

/**
 * `gh issue edit <n> [--remove-label <current>] --add-label <new>`: swap one
 * label for another on an issue in one call. The issue is never left with
 * neither label or both labels between the remove and the add.
 *
 * That covers only the call itself. `currentLabel` is whatever the caller
 * read earlier, perhaps from a `gh issue list` minutes before. It is not read
 * again here. If someone relabeled the issue since then, `--remove-label
 * <currentLabel>` names a label the issue no longer has. `gh` skips that
 * removal with no error and still adds `newLabel`. The issue then has both
 * its current label and `newLabel`. A caller that cares reads the label again
 * just before calling this. Pass `null` for `currentLabel` when there is no
 * label to remove. The `--remove-label` flag is then left out.
 */
export function setIssueLabel(
  number: number,
  currentLabel: string | null,
  newLabel: string,
  target?: GhTarget,
): GhVerb<void> {
  const argv = ['issue', 'edit', String(number), ...repoArgs(target)]
  if (currentLabel !== null) argv.push('--remove-label', currentLabel)
  argv.push('--add-label', newLabel)
  return { argv, checked: true, readOnly: false, parse: nothing }
}

/** `gh pr diff <n>`: the PR's unified diff, as text. Checked, so an empty diff is a value and a failed call throws. */
export function prDiff(number: number, target?: GhTarget): GhVerb<string> {
  return {
    argv: ['pr', 'diff', String(number), ...repoArgs(target)],
    checked: true,
    readOnly: true,
    parse: (r) => r.stdout,
  }
}

/** `gh pr comment <n> --body <body>`: post a conversation comment, returning the URL gh prints ('' if none). */
export function prComment(number: number, body: string, target?: GhTarget): GhVerb<string> {
  return {
    argv: ['pr', 'comment', String(number), ...repoArgs(target), '--body', body],
    checked: true,
    readOnly: false,
    parse(r) {
      const lines = r.stdout
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l !== '')
      const last = lines[lines.length - 1] ?? ''
      return /^https?:\/\//.test(last) ? last : ''
    },
  }
}

/**
 * One inline comment of a review: a line on the right (new) side of the diff.
 *
 * @experimental
 */
export interface ReviewComment {
  path: string
  /** Line number in the new version of the file. */
  line: number
  body: string
}

/**
 * What {@link createReview} posts: the commit, the summary and the inline comments.
 *
 * @experimental
 */
export interface CreateReviewOptions {
  /** The commit the review is on. Line numbers refer to the diff at this sha. */
  commitId: string
  /** The review summary. GitHub rejects a review whose body and comments are both empty. */
  body: string
  comments: readonly ReviewComment[]
}

/**
 * Create a PR review with inline comments, returning the review's URL (empty
 * when GitHub's reply carried none). The event is always `COMMENT`. This
 * library does not offer a way to approve or request changes. It goes through
 * `gh api` with the payload on stdin, because `gh pr review` cannot attach
 * comments to lines. `{owner}`/`{repo}` come from the target's repo, or
 * are filled in by `gh` from the client's working directory.
 *
 * @experimental
 */
export function createReview(
  number: number,
  opts: CreateReviewOptions,
  target?: GhTarget,
): GhVerb<string> {
  const payload = {
    commit_id: opts.commitId,
    body: opts.body,
    event: 'COMMENT',
    comments: opts.comments.map((c) => ({
      path: c.path,
      line: c.line,
      side: 'RIGHT',
      body: c.body,
    })),
  }
  return {
    argv: [
      'api',
      ...hostArgs(target),
      '--method',
      'POST',
      fillRepo(`repos/{owner}/{repo}/pulls/${number}/reviews`, target),
      '--input',
      '-',
    ],
    checked: true,
    readOnly: false,
    input: JSON.stringify(payload),
    parse(r) {
      try {
        const url = (JSON.parse(r.stdout) as { html_url?: unknown }).html_url
        return typeof url === 'string' ? url : ''
      } catch {
        return ''
      }
    },
  }
}

// ── raw calls ───────────────────────────────────────────────────────────────

/**
 * Any `gh` call, as a verb whose value is the `CommandResult`, whatever the
 * exit code: `Gh.raw` as data. It adds no `--repo` and no host, so put them
 * in `argv`. It is a `probe`, so `runVerb` returns a failed or cut-short
 * result rather than throwing, and it is not `readOnly`, since the library
 * cannot tell what `argv` does.
 *
 * It runs with the caller's environment, colour settings included: unlike
 * the other verbs it does not get {@link NO_COLOUR_ENV}. So `CLICOLOR_FORCE`
 * or `GH_FORCE_TTY` in the environment can put escape codes in its output,
 * and `GH_FORCE_TTY` can also send it through `GH_PAGER`. A caller that
 * parses the output can run it with `NO_COLOUR_ENV`, for example through
 * `withDefaults(runner, { env: NO_COLOUR_ENV })` from @osdlc/command-seam.
 */
export function raw(argv: readonly string[]): GhVerb<CommandResult> {
  return {
    argv: [...argv],
    checked: false,
    readOnly: false,
    probe: true,
    leaveColour: true,
    parse: (r) => r,
  }
}

/**
 * {@link raw}, checked: `Gh.rawChecked` as data. `runVerb` returns the
 * `CommandResult` when gh exits 0 with its whole output, and otherwise throws
 * a `FailureError` carrying the classified `GhFailure`. So a tool that runs
 * one call the verb table lacks needs no `Gh` for it.
 *
 * Like {@link raw}, it keeps the caller's colour settings: it does not get
 * {@link NO_COLOUR_ENV}, so `CLICOLOR_FORCE` or `GH_FORCE_TTY` can colour its
 * output or run `GH_PAGER`.
 */
export function rawChecked(argv: readonly string[]): GhVerb<CommandResult> {
  return { argv: [...argv], checked: true, readOnly: false, leaveColour: true, parse: (r) => r }
}

// ── helpers over the parsed rows ────────────────────────────────────────────

/**
 * The first row whose `headRefName` exactly equals `branch`, or null.
 *
 * Takes the rows, or the `ListResult` that {@link openPrsForBranch} and
 * `prList` return, so their parsed answer passes straight in. Null (a failed
 * call) stays null.
 *
 * `prList({ head })` already filters exactly. The filter here is for rows
 * from anywhere else, such as a `search` query with gh's `head:` qualifier,
 * which matches `task/foo-2` for `task/foo`.
 */
export function pickPrForBranch(
  rows: readonly PullRequest[] | ListResult<PullRequest> | null,
  branch: string,
): PullRequest | null {
  if (rows === null) return null
  const list = 'rows' in rows ? rows.rows : rows
  return list.find((r) => r.headRefName === branch) ?? null
}

/**
 * The PR a branch names, from `prList({ head, state: 'all' })` rows: the open
 * one, or else the first row (gh lists newest first). Null when there are no
 * rows or the call failed.
 */
export function branchPr(result: ListResult<PullRequest> | null): PullRequest | null {
  if (result === null) return null
  return result.rows.find((r) => r.state === 'OPEN') ?? result.rows[0] ?? null
}

/** The field set {@link branchPr} needs, ahead of `fields`. */
export function branchPrFields(fields: readonly string[]): string[] {
  return withFields(fields, ['number', 'state', 'headRefName'])
}

/**
 * True when GitHub has not finished computing this PR's mergeability.
 *
 * The first answer may not be final. GitHub starts the merge computation when
 * asked and answers `UNKNOWN` until it finishes. A caller that treats the
 * first `UNKNOWN` as final misjudges a PR whose computation is slow. So ask a
 * few times before trusting it.
 */
export function needsMergeStateRetry(pr: PullRequest): boolean {
  return pr.mergeable === 'UNKNOWN' || pr.mergeStateStatus === 'UNKNOWN'
}
