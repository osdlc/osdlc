/**
 * `ForgejoCodeHost`: the `CodeHost` port over Forgejo's REST API.
 *
 * `CodeHost` (`./types.ts`) is synchronous, and `fetch` always returns a
 * `Promise`. So this adapter reaches Forgejo the way `./github.ts` reaches
 * GitHub: it runs a CLI through the command seam and waits for it. GitHub has
 * `gh`. Forgejo has no such CLI, so this runs `curl` directly
 * (`-sS -w '<marker><code>'`, parsed by `parseCurlResponse` below).
 *
 * Auth is a Forgejo personal access token, sent as
 * `Authorization: token <token>` (per the Forgejo API docs). The token is a
 * constructor argument. `./select.ts#selectCodeHost` reads it from an
 * environment variable. An adapter that looked up its own secret would be
 * harder to test and to reuse.
 *
 * `host`, `owner` and `repo` are constructor arguments too. `gh` finds the
 * current repository itself, but there is no Forgejo CLI to ask, and a
 * self-hosted instance has no fixed hostname. `./select.ts` reads all three
 * from the `origin` remote before it builds this adapter.
 */

import { classifyFailure, type CommandFailure, type CommandRunner } from '@osdlc/command-seam'
import { err, FailureError, ok, unwrap, type Result } from '@osdlc/result'
import { rollupChecks, type CheckEntry } from './checks.ts'
import type { CodeHostFailure } from './failure.ts'
import { prHost } from './pr-ref.ts'
import { tokenLine } from './token.ts'
import { CodeHostUnsupported, CommentNotFoundError } from './types.ts'
import type {
  Actor,
  CheckSummary,
  CodeHost,
  CodeHostPr,
  CodeHostPrDetail,
  CodeHostPrSummary,
  CreatePrInput,
  MergeMethod,
  PrRef,
  ReviewThreadState,
} from './types.ts'

/**
 * The default env var a Forgejo personal access token is read from. Forgejo has
 * no CLI like `gh` that manages its own auth, so the caller supplies the token.
 * A caller can name another variable with the `forgejoTokenEnv` option.
 */
export const DEFAULT_FORGEJO_TOKEN_ENV = 'FORGEJO_TOKEN'

const STATUS_MARKER = '\nHTTPSTATUS:'

/** What to do when curl is not installed. */
export const CURL_INSTALL_HINT = 'Install curl.'

/** curl's exit code for "operation timed out". */
const CURL_TIMEOUT_EXIT = 28

/**
 * curl exit codes that mean the host could not be reached: 6 could not resolve
 * host, 7 failed to connect, 35 TLS handshake, 52 empty reply, 55/56 send and
 * receive errors, 60 certificate not trusted.
 */
const CURL_NETWORK_EXITS: ReadonlySet<number> = new Set([6, 7, 35, 52, 55, 56, 60])

/** Rows asked for per page of a paginated listing: Forgejo's default `MAX_RESPONSE_ITEMS`. */
const PAGE_SIZE = 50

/** One `curl -w` response, split back into its body and status code. Exported for its own unit test. */
export function parseCurlResponse(stdout: string): { status: number; body: string } | null {
  const at = stdout.lastIndexOf(STATUS_MARKER)
  if (at === -1) return null
  const status = Number(stdout.slice(at + STATUS_MARKER.length).trim())
  if (!Number.isFinite(status)) return null
  return { status, body: stdout.slice(0, at) }
}

/** A failure's `detail` for an answer: the status and the start of the body. */
function statusDetail(status: number, body: string): string {
  const snippet = body.trim().slice(0, 300)
  return snippet === '' ? `HTTP ${status}` : `HTTP ${status}: ${snippet}`
}

/** The `message` of a Forgejo `APIError` body, or `null` when the body has none. */
function apiMessage(body: string): string | null {
  try {
    const message = (JSON.parse(body) as { message?: unknown } | null)?.message
    return typeof message === 'string' && message.trim() !== '' ? message.trim() : null
  } catch {
    return null
  }
}

/** Raw shapes of Forgejo's REST responses, with only the fields this adapter reads. */
interface RawUser {
  login?: unknown
}
interface RawLabel {
  name?: unknown
}
interface RawBranchRef {
  ref?: unknown
  sha?: unknown
  repo?: { full_name?: unknown } | null
}
interface RawPr {
  number?: unknown
  html_url?: unknown
  title?: unknown
  state?: unknown
  merged?: unknown
  draft?: unknown
  user?: RawUser | null
  base?: RawBranchRef | null
  head?: RawBranchRef | null
  mergeable?: unknown
  merged_at?: unknown
  updated_at?: unknown
  labels?: RawLabel[]
}
interface RawComment {
  id?: unknown
  user?: RawUser | null
  body?: unknown
  created_at?: unknown
  updated_at?: unknown
}
/**
 * One `PullReview`. The listing also holds rows that are not submitted
 * reviews ({@link isSubmitted}). A request to a team has no `user`.
 */
interface RawReview {
  id?: unknown
  user?: RawUser | null
  body?: unknown
  /** A `ReviewStateType`: `APPROVED`, `REQUEST_CHANGES`, `COMMENT`, `PENDING`, `REQUEST_REVIEW` or `""`. */
  state?: unknown
  submitted_at?: unknown
  /** Fields of `PullReview` in the Forgejo API docs. */
  dismissed?: unknown
  stale?: unknown
}
/**
 * One `PullReviewComment`. It has no `line`: `position` is the line in the new
 * file, or 0 for a comment on a removed line, whose line in the old file is
 * then `original_position`.
 */
interface RawReviewComment {
  id?: unknown
  pull_request_review_id?: unknown
  user?: RawUser | null
  path?: unknown
  position?: unknown
  original_position?: unknown
  body?: unknown
  html_url?: unknown
  created_at?: unknown
  updated_at?: unknown
}
/** One `CommitStatus`. Its state is in `status`; it has no `state`. */
interface RawStatus {
  id?: unknown
  status?: unknown
  context?: unknown
  target_url?: unknown
}
/**
 * One page of a `CombinedStatus`. Its own `state` and `total_count` are not
 * read: on Forgejo 7 to 16 they describe only the page. `statuses` is `null`
 * on a page past the end there.
 */
interface RawCombinedStatus {
  statuses?: RawStatus[] | null
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null
}

/**
 * Whether a PR's head lives in another repository than its base, compared
 * without case. An unknown head or base repo reads as a fork: fail closed, so
 * a caller never takes a fork's branch name for a branch on origin.
 */
function isForkHead(headRepo: string | null, baseRepo: string | null): boolean {
  return headRepo === null || baseRepo === null || headRepo.toLowerCase() !== baseRepo.toLowerCase()
}

/** Forgejo documents no way to mark a bot login, so the login is used as is. */
function toActor(login: string | null): Actor | null {
  return login === null || login === '' ? null : { login, isBot: false }
}

/**
 * Maps each commit status's state to verdicts for the shared `rollupChecks`,
 * failing closed. Forgejo's `CommitStatusState` values are `pending`,
 * `success`, `error`, `failure`, `warning` and `skipped`. `success`,
 * `warning` and `skipped` pass; `failure` and `error` fail. Anything else is
 * pending: `pending`, a missing or empty value, and an unknown one such as
 * Gitea's `running`. Forgejo stores a posted state unchecked, so `""` and
 * other values do reach this.
 *
 * One `CommitStatus` carries its state in `status` (Forgejo's and Gitea's
 * `modules/structs/status.go`). Only the `CombinedStatus` around the list,
 * and `CreateStatusOption`, name it `state`, so `state` is never read here.
 */
function checksSummaryFrom(statuses: readonly RawStatus[]): CheckSummary {
  // Forgejo documents no billing block like GitHub Actions' "job was not
  // started", so `blocked` is always empty.
  return rollupChecks(
    statuses.map((s): CheckEntry => {
      const state = str(s.status)
      const name = str(s.context)
      return {
        name: name ?? 'unknown',
        verdict:
          state === 'failure' || state === 'error'
            ? 'failure'
            : state === 'success' || state === 'warning' || state === 'skipped'
              ? 'success'
              : 'pending',
        // A failing status with no context is listed by name only, never with a URL.
        url: name === null ? null : str(s.target_url),
      }
    }),
  )
}

/**
 * Whether a row of the review listing is a review its author submitted. The
 * listing also holds a `REQUEST_REVIEW` row for each reviewer who was asked
 * and has not answered, and unsent `PENDING` reviews: the token user's own, or
 * everyone's for an admin's token.
 */
function isSubmitted(review: RawReview): boolean {
  return review.state !== 'REQUEST_REVIEW' && review.state !== 'PENDING'
}

/**
 * When a review was submitted, to compare. Forgejo writes times with its
 * server's offset, which changes with daylight saving, so the text does not
 * sort.
 */
function submittedMs(review: RawReview): number {
  const ms = Date.parse(str(review.submitted_at) ?? '')
  return Number.isNaN(ms) ? 0 : ms
}

/**
 * Forgejo has no `reviewDecision` field, so this derives one from the review
 * list, close to how Forgejo's branch protection counts reviews. Each reviewer's latest
 * `APPROVED`, `REQUEST_CHANGES` or `REQUEST_REVIEW` counts. Any
 * `REQUEST_CHANGES` gives `changes_requested`, then any `APPROVED` gives
 * `approved`, else `review_required`. With nothing left to count, the result
 * is `null`.
 *
 * - A review in any other state (`COMMENT`, an unknown one) leaves its
 *   author's earlier verdict standing. On its own it still counts for
 *   `review_required`, unless it is stale. A `PENDING` one never counts.
 * - A `REQUEST_REVIEW` after a verdict asks for a new one, so the old verdict
 *   no longer counts. A request to a team has no `user` and counts for
 *   `review_required`.
 * - A `dismissed` review never counts. Forgejo dismisses a reviewer's earlier
 *   verdict itself in most cases when they give a new one.
 * - `stale` means the head moved after the review. A stale `REQUEST_CHANGES`
 *   still stands: a branch protection that blocks on requested changes counts
 *   it. Whether a stale `APPROVED` stands depends on the branch protection,
 *   which is not read here, so it is not counted as an approval.
 */
function reviewDecisionFrom(reviews: readonly RawReview[]): CodeHostPr['reviewDecision'] {
  const latestByUser = new Map<string, RawReview>()
  let undecided = false
  for (const [i, r] of reviews.entries()) {
    if (r.dismissed === true || r.state === 'PENDING') continue
    const login = str(r.user?.login)
    if (login === null) {
      if (r.state === 'REQUEST_REVIEW') undecided = true
      continue
    }
    if (r.state !== 'APPROVED' && r.state !== 'REQUEST_CHANGES' && r.state !== 'REQUEST_REVIEW') {
      if (r.stale !== true) undecided = true
      continue
    }
    // Every deleted account reads as `Ghost`, so two of its reviews can be two people's.
    const reviewer = login === 'Ghost' ? `Ghost ${i}` : login
    const existing = latestByUser.get(reviewer)
    if (existing === undefined || submittedMs(r) >= submittedMs(existing)) {
      latestByUser.set(reviewer, r)
    }
  }
  const states = [...latestByUser.values()]
    .filter((r) => !(r.state === 'APPROVED' && r.stale === true))
    .map((r) => r.state)
  if (states.includes('REQUEST_CHANGES')) return 'changes_requested'
  if (states.includes('APPROVED')) return 'approved'
  return states.length > 0 || undecided ? 'review_required' : null
}

/** `updated_at` when it differs from `created_at`. Forgejo sends both, equal on a new comment. */
function editedAt(c: { created_at?: unknown; updated_at?: unknown }): string | null {
  const updatedAt = str(c.updated_at)
  return updatedAt !== str(c.created_at) ? updatedAt : null
}

function commentActivity(entries: readonly RawComment[]): CodeHostPr['activity'] {
  return entries
    .filter((c) => typeof c.id === 'number' || typeof c.id === 'string')
    .map((c) => ({
      id: String(c.id),
      kind: 'comment' as const,
      author: toActor(str(c.user?.login)),
      at: str(c.created_at),
      editedAt: editedAt(c),
      body: str(c.body) ?? '',
      reviewState: null,
      location: null,
    }))
}

/**
 * The submitted reviews. `editedAt` stays null: a review's `updated_at` also
 * moves when a pending review is submitted or a review is dismissed, so it
 * does not tell an edit.
 */
function reviewActivity(entries: readonly RawReview[]): CodeHostPr['activity'] {
  return entries
    .filter((r) => isSubmitted(r) && (typeof r.id === 'number' || typeof r.id === 'string'))
    .map((r) => ({
      id: String(r.id),
      kind: 'review' as const,
      author: toActor(str(r.user?.login)),
      at: str(r.submitted_at),
      editedAt: null,
      body: str(r.body) ?? '',
      reviewState: str(r.state),
      location: null,
    }))
}

/** A line number Forgejo sent, or null for the 0 it sends when there is none. */
function lineNumber(v: unknown): number | null {
  return typeof v === 'number' && v > 0 ? v : null
}

/**
 * Forgejo names no thread. Its conversation is the comments of one review on
 * one line of one file, oldest first, and a reply joins the review it answers.
 * So a thread's id is the id of the first such comment, as on GitHub. A reply
 * sent with its author's own pending review is in that review instead, and
 * reads as a thread of its own.
 */
function reviewCommentActivity(entries: readonly RawReviewComment[]): CodeHostPr['activity'] {
  const threads = new Map<string, string>()
  return entries
    .filter((c) => typeof c.id === 'number' || typeof c.id === 'string')
    .map((c) => {
      const id = String(c.id)
      const path = str(c.path)
      const newLine = lineNumber(c.position)
      const oldLine = lineNumber(c.original_position)
      const line = newLine ?? oldLine
      const url = str(c.html_url)
      // Without a review, a file and a line, nothing shows which comments belong together.
      const review = c.pull_request_review_id
      const known = review !== undefined && review !== null && path !== null && line !== null
      const thread = known ? JSON.stringify([review, path, newLine, oldLine]) : `comment ${id}`
      const threadId = threads.get(thread) ?? id
      threads.set(thread, threadId)
      return {
        id,
        kind: 'review-comment' as const,
        author: toActor(str(c.user?.login)),
        at: str(c.created_at),
        editedAt: editedAt(c),
        body: str(c.body) ?? '',
        reviewState: null,
        location: {
          ...(path !== null ? { file: path } : {}),
          ...(line !== null ? { line } : {}),
          threadId,
          ...(url !== null ? { url } : {}),
        },
      }
    })
}

/** Maps one Forgejo `PullRequest` (plus its comments/reviews/review-comments/checks) onto `CodeHostPr`. */
export function forgejoPrFrom(
  pr: RawPr,
  comments: readonly RawComment[],
  reviews: readonly RawReview[],
  reviewComments: readonly RawReviewComment[],
  statuses: readonly RawStatus[],
): CodeHostPr {
  // Forgejo's `mergeable` is a boolean, not GitHub's three-state enum. Its
  // `false` covers both a conflict and "cannot merge yet", and no other field
  // tells them apart. So a PR still being checked, or whose check errored,
  // reads as `'conflicting'`. This is a limit of the API.
  //
  // Drafts are the one case the payload does separate, through `draft`.
  // Forgejo returns `mergeable: false` for a draft, which is not a conflict,
  // so a draft's `false` reads as `'unknown'`.
  const mergeable: CodeHostPr['mergeable'] =
    pr.draft === true
      ? 'unknown'
      : pr.mergeable === true
        ? 'mergeable'
        : pr.mergeable === false
          ? 'conflicting'
          : 'unknown'

  const headRepoName = str(pr.head?.repo?.full_name)
  const baseRepoName = str(pr.base?.repo?.full_name)
  const activity: CodeHostPr['activity'] = [
    ...commentActivity(comments),
    ...reviewActivity(reviews),
    ...reviewCommentActivity(reviewComments),
  ]

  return {
    number: typeof pr.number === 'number' ? pr.number : 0,
    url: str(pr.html_url) ?? '',
    title: str(pr.title) ?? '',
    state: pr.merged === true ? 'merged' : pr.state === 'closed' ? 'closed' : 'open',
    isDraft: pr.draft === true,
    author: toActor(str(pr.user?.login)),
    baseRef: str(pr.base?.ref) ?? '',
    headRef: str(pr.head?.ref) ?? '',
    headSha: str(pr.head?.sha),
    headIsFork: isForkHead(headRepoName, baseRepoName),
    mergedAt: str(pr.merged_at),
    mergeable,
    checks: checksSummaryFrom(statuses),
    reviewDecision: reviewDecisionFrom(reviews),
    activity,
  }
}

export class ForgejoCodeHost implements CodeHost {
  readonly name = 'forgejo' as const
  private readonly runner: CommandRunner
  private readonly cwd: string
  private readonly host: string
  private readonly owner: string
  private readonly repo: string
  private readonly token: string
  private readonly tokenEnv: string

  constructor(opts: {
    runner: CommandRunner
    cwd: string
    host: string
    owner: string
    repo: string
    token: string
    /** The variable the token came from, named in the hint when the host refuses it. `FORGEJO_TOKEN` when omitted. */
    tokenEnv?: string
  }) {
    this.runner = opts.runner
    this.cwd = opts.cwd
    this.host = opts.host
    this.owner = opts.owner
    this.repo = opts.repo
    this.token = opts.token
    this.tokenEnv = opts.tokenEnv ?? DEFAULT_FORGEJO_TOKEN_ENV
  }

  /**
   * The `Authorization` header as a `curl` config-file line (see
   * `-K`/`--config` in `curl(1)`), not a `-H` argument. An argument stays in
   * the process's command line, where `ps`, `/proc/<pid>/cmdline` and other
   * process listings can read it. `-K -` reads this line from stdin instead,
   * which the seam's `input` option feeds.
   *
   * Quoting follows `curl(1)`'s config-file syntax: a value with a space needs
   * double quotes, and `\` and `"` inside it must be escaped, or they would end
   * the quoted value early. CR and LF are dropped ({@link tokenLine}): the
   * config is read line by line, so a newline in the token would start another
   * curl option, such as `url =` or `output =`.
   */
  private authConfig(): string {
    const escaped = tokenLine(this.token).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    return `header = "Authorization: token ${escaped}"\n`
  }

  /**
   * One authenticated `curl` call against `/api/v1/<path>`. Fails when curl
   * did not run or could not reach the host. The caller reads the HTTP status
   * ({@link call} turns an error status into a failure).
   */
  private request(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: unknown,
  ): Result<{ status: number; body: string }, CodeHostFailure> {
    const argv = [
      // Must be the first argument to take effect. It skips `~/.curlrc`, so a
      // config file the caller does not control cannot add headers, a proxy
      // or a `-K` to every request.
      '-q',
      '-sS',
      '-w',
      `${STATUS_MARKER}%{http_code}`,
      '-K',
      '-',
    ]
    if (body !== undefined) {
      argv.push('-H', 'Content-Type: application/json', '-X', method, '-d', JSON.stringify(body))
    } else if (method !== 'GET') {
      argv.push('-X', method)
    }
    const url = `https://${this.host}/api/v1/${path}`
    argv.push(url)
    // `cwd` does not affect curl (every URL is absolute), but
    // `CommandRunOptions.cwd` is required. `input` is the `-K -` config text
    // above, which keeps the token out of argv.
    const result = this.runner.run(argv, { cwd: this.cwd, input: this.authConfig() })
    // The failure names the URL, never the argv: a request body is the caller's text.
    const failed = classifyFailure(result, { binary: 'curl', argv: [url] })
    if (failed !== null) return err(this.curlFailure(failed))
    const parsed = parseCurlResponse(result.stdout)
    if (parsed === null) {
      return err({
        kind: 'unreadable',
        message: `Forgejo at ${this.host} answered, but the response could not be read.`,
        host: 'forgejo',
      })
    }
    return ok(parsed)
  }

  /** The failure for a curl run that did not complete: the command seam's kind, with the network kinds named. */
  private curlFailure(failed: CommandFailure): CodeHostFailure {
    const base = { host: 'forgejo' as const, cause: failed }
    const detail = failed.detail === undefined ? {} : { detail: failed.detail }
    if (failed.kind === 'not-installed') {
      return {
        kind: 'not-installed',
        message: failed.message,
        hint: CURL_INSTALL_HINT,
        ...detail,
        ...base,
      }
    }
    if (failed.kind === 'exit' && failed.exitCode === CURL_TIMEOUT_EXIT) {
      return {
        kind: 'timeout',
        message: `Forgejo at ${this.host} did not answer in time.`,
        hint: 'Check your network connection and try again.',
        ...detail,
        ...base,
      }
    }
    if (
      failed.kind === 'exit' &&
      failed.exitCode !== null &&
      CURL_NETWORK_EXITS.has(failed.exitCode)
    ) {
      return {
        kind: 'network',
        message: `Forgejo at ${this.host} could not be reached.`,
        hint: 'Check your network connection and that the host is reachable.',
        ...detail,
        ...base,
      }
    }
    return { kind: failed.kind, message: failed.message, ...detail, ...base }
  }

  /** The failure for an HTTP error status the host answered. */
  private statusFailure(status: number, body: string): CodeHostFailure {
    const base = { host: 'forgejo' as const, status, detail: statusDetail(status, body) }
    if (status === 401 || status === 403) {
      return {
        kind: 'not-authenticated',
        message: `Forgejo at ${this.host} refused the token.`,
        hint: `Set ${this.tokenEnv} to a valid token.`,
        ...base,
      }
    }
    if (status === 404) {
      return {
        kind: 'not-found',
        message: `Forgejo at ${this.host} has no such repository or pull request, or the token cannot see it.`,
        hint: 'Check the repository name and that the token can see it.',
        ...base,
      }
    }
    if (status === 429) {
      return {
        kind: 'rate-limited',
        message: `Forgejo at ${this.host} rate limit was reached.`,
        hint: 'Wait a few minutes and try again.',
        ...base,
      }
    }
    return { kind: 'http', message: `Forgejo at ${this.host} answered HTTP ${status}.`, ...base }
  }

  /** {@link request}, with an error status as a failure. */
  private call(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: unknown,
  ): Result<{ status: number; body: string }, CodeHostFailure> {
    const res = this.request(method, path, body)
    if (!res.ok) return res
    if (res.value.status < 200 || res.value.status >= 300) {
      return err(this.statusFailure(res.value.status, res.value.body))
    }
    return res
  }

  /** `GET` a JSON value; a body that is not JSON is `unreadable`. */
  private getJson(path: string): Result<unknown, CodeHostFailure> {
    const res = this.call('GET', path)
    if (!res.ok) return res
    try {
      return ok(JSON.parse(res.value.body) as unknown)
    } catch {
      return err(this.unreadable())
    }
  }

  private unreadable(): CodeHostFailure {
    return {
      kind: 'unreadable',
      message: `Forgejo at ${this.host} answered, but the response could not be read.`,
      host: 'forgejo',
    }
  }

  /**
   * `GET` a JSON array of objects; anything else is `unreadable`. Forgejo
   * answers `null` for a PR it could not load. Leaving that row out would hide
   * a PR, so it fails the read, with a `detail` that says so.
   */
  private getArrayResult(path: string): Result<object[], CodeHostFailure> {
    const res = this.getJson(path)
    if (!res.ok) return res
    const rows: unknown = res.value
    if (!Array.isArray(rows)) return err(this.unreadable())
    if (!rows.every((r) => typeof r === 'object' && r !== null)) {
      return err({
        ...this.unreadable(),
        detail: `An entry of ${path} is not an object. Forgejo sends null for one it could not load.`,
      })
    }
    return ok(rows as object[])
  }

  /**
   * Every row of PR `number`'s review listing, oldest first. Forgejo answers
   * 30 a page by default and 50 at most, so one page can leave out the newest
   * verdict. The read stops at an empty page or one with no row it has not
   * seen, as {@link listRawPrs} does, so a PR with reviews costs one request
   * more than its pages: a short page can also come from a server with a lower
   * `MAX_RESPONSE_ITEMS`. Forgejo leaves out other people's pending reviews
   * after it cuts the page, so a whole page of them would end the read early.
   */
  private listReviews(repo: string, number: number): Result<RawReview[], CodeHostFailure> {
    const out: RawReview[] = []
    const seen = new Set<unknown>()
    for (let page = 1; ; page++) {
      const rows = this.getArrayResult(
        `repos/${repo}/pulls/${number}/reviews?page=${page}&limit=${PAGE_SIZE}`,
      )
      if (!rows.ok) return rows
      let fresh = 0
      for (const r of rows.value as RawReview[]) {
        const key = typeof r.id === 'number' || typeof r.id === 'string' ? r.id : JSON.stringify(r)
        if (seen.has(key)) continue
        seen.add(key)
        fresh++
        out.push(r)
      }
      if (fresh === 0) return ok(out)
    }
  }

  /**
   * Raw PR listing for `owner/repo`, filtered and capped. Forgejo's `pulls`
   * listing is paginated, so this reads page after page until `limit` matching
   * rows are in or a page brings no PR it has not seen. A short page does not
   * end the listing: a server whose `MAX_RESPONSE_ITEMS` is below the page size
   * asked for answers every page short. An empty page ends it, and so does a
   * page of repeats, as from a server that ignores `page`. The author filter
   * ignores case, as a Forgejo login does, and runs on each page before the
   * cap, as `gh pr list --author --limit` does, so `limit` counts the author's
   * PRs, not the newest PRs of anyone.
   */
  private listRawPrs(q: {
    state?: 'open' | 'closed' | 'all'
    author?: string
    limit?: number
    repo?: string
  }): Result<RawPr[], CodeHostFailure> {
    const state = q.state ?? 'open'
    const target = q.repo ?? `${this.owner}/${this.repo}`
    // With no author filter every row counts, so a small limit needs only a small page.
    const pageSize =
      q.author === undefined && q.limit !== undefined
        ? Math.max(1, Math.min(q.limit, PAGE_SIZE))
        : PAGE_SIZE
    const author = q.author?.toLowerCase()
    const out: RawPr[] = []
    // PR numbers already read, so a page that repeats an earlier one (pages
    // shifting under a new PR, or `page` ignored) neither duplicates rows nor
    // pages forever. A row with no number is keyed by its whole body.
    const seen = new Set<unknown>()
    for (let page = 1; q.limit === undefined || out.length < q.limit; page++) {
      const rows = this.getArrayResult(
        `repos/${target}/pulls?state=${state}&page=${page}&limit=${pageSize}`,
      )
      if (!rows.ok) return rows
      let fresh = 0
      for (const pr of rows.value as RawPr[]) {
        const key = typeof pr.number === 'number' ? pr.number : JSON.stringify(pr)
        if (seen.has(key)) continue
        seen.add(key)
        fresh++
        if (author === undefined || str(pr.user?.login)?.toLowerCase() === author) out.push(pr)
      }
      if (fresh === 0) break
    }
    return ok(out.slice(0, q.limit ?? undefined))
  }

  listPrs(q: {
    state?: 'open' | 'closed' | 'all'
    author?: string
    limit?: number
  }): Result<CodeHostPrSummary[], CodeHostFailure> {
    const rows = this.listRawPrs(q)
    if (!rows.ok) return rows
    return ok(
      rows.value.map((pr) => ({
        number: typeof pr.number === 'number' ? pr.number : 0,
        headRef: str(pr.head?.ref) ?? '',
        author: toActor(str(pr.user?.login)),
        labels: (pr.labels ?? []).map((l) => str(l.name) ?? '').filter((n) => n !== ''),
        isDraft: pr.draft === true,
        updatedAt: str(pr.updated_at),
      })),
    )
  }

  listPrDetails(q: {
    state?: 'open' | 'closed' | 'all'
    author?: string
    limit?: number
    repo?: string
  }): Result<CodeHostPrDetail[], CodeHostFailure> {
    const rows = this.listRawPrs(q)
    if (!rows.ok) return rows
    const target = q.repo ?? `${this.owner}/${this.repo}`
    const details: CodeHostPrDetail[] = []
    for (const pr of rows.value) {
      const number = typeof pr.number === 'number' ? pr.number : 0
      // Read per PR, because the listing has no review count. A failed
      // request fails the whole listing. Reading it as "no reviews" would let
      // a caller rewrite a PR that has reviews.
      const reviews = this.listReviews(target, number)
      if (!reviews.ok) return reviews
      const headRepo = str(pr.head?.repo?.full_name)
      const baseRepo = str(pr.base?.repo?.full_name) ?? target
      details.push({
        number,
        title: str(pr.title) ?? '',
        url: str(pr.html_url) ?? '',
        baseRef: str(pr.base?.ref) ?? '',
        headRef: str(pr.head?.ref) ?? '',
        headSha: str(pr.head?.sha),
        isDraft: pr.draft === true,
        labels: (pr.labels ?? []).map((l) => str(l.name) ?? '').filter((n) => n !== ''),
        reviewCount: reviews.value.filter(isSubmitted).length,
        isCrossRepository: isForkHead(headRepo, baseRepo),
      })
    }
    return ok(details)
  }

  getPr(
    number: number,
    _opts: { since: string | null },
  ): Result<CodeHostPr | null, CodeHostFailure> {
    const res = this.request('GET', `repos/${this.owner}/${this.repo}/pulls/${number}`)
    if (!res.ok) return res
    // 404 on one PR number is the answer "there is no such PR", as it is for `gh pr view`.
    if (res.value.status === 404) return ok(null)
    if (res.value.status < 200 || res.value.status >= 300) {
      return err(this.statusFailure(res.value.status, res.value.body))
    }
    let pr: RawPr | null
    try {
      pr = JSON.parse(res.value.body) as RawPr | null
    } catch {
      return err(this.unreadable())
    }
    // Forgejo answers 200 with `null` for a PR it could not load.
    if (pr === null || typeof pr !== 'object') return err(this.unreadable())

    // If any call below fails, the whole `getPr` fails. A failed status call
    // read as "no statuses" would give `rollup: 'none'`, which looks like a PR
    // with no checks that can be merged. A failed reviews call would read as
    // no reviews. The caller gets the failure and decides.
    const commentsRes = this.getArrayResult(
      `repos/${this.owner}/${this.repo}/issues/${number}/comments`,
    )
    if (!commentsRes.ok) return commentsRes
    const comments = commentsRes.value as RawComment[]
    const reviewsRes = this.listReviews(`${this.owner}/${this.repo}`, number)
    if (!reviewsRes.ok) return reviewsRes
    const reviews = reviewsRes.value

    // Forgejo has no single endpoint for per-line comments like GitHub's REST
    // `pulls/<n>/comments`. Inline comments sit under each review, so this
    // costs one request per submitted review.
    const reviewComments: RawReviewComment[] = []
    for (const r of reviews) {
      if (!isSubmitted(r) || (typeof r.id !== 'number' && typeof r.id !== 'string')) continue
      const entries = this.getArrayResult(
        `repos/${this.owner}/${this.repo}/pulls/${number}/reviews/${r.id}/comments`,
      )
      if (!entries.ok) return entries
      reviewComments.push(...(entries.value as RawReviewComment[]))
    }

    const headSha = str(pr.head?.sha)
    let statuses: RawStatus[] = []
    if (headSha !== null) {
      const read = this.listStatuses(headSha)
      if (!read.ok) return read
      statuses = read.value
    }

    return ok(forgejoPrFrom(pr, comments, reviews, reviewComments, statuses))
  }

  /**
   * Every commit status of `sha`, read page after page from the combined
   * status endpoint. Forgejo answers at most `limit` statuses a page (30 by
   * default, 50 at most), newest context first, so one page can leave out a
   * failing status. The read stops at a page with no statuses (`[]`, or
   * `null` on Forgejo 7 to 16) or with none it has not seen, as from a server
   * that ignores `page`, as {@link listRawPrs} does. A status is keyed by its
   * `id`, so a repeat from pages shifting under a new status is read once. A
   * context that is on two pages with two ids counts twice: any failure of
   * either fails the rollup, else any pending makes it pending. One gap
   * stays: a context on a page not read yet that gets a new status moves to
   * page 1, which was read, so this read misses it.
   */
  private listStatuses(sha: string): Result<RawStatus[], CodeHostFailure> {
    const out: RawStatus[] = []
    const seen = new Set<unknown>()
    for (let page = 1; ; page++) {
      const res = this.getJson(
        `repos/${this.owner}/${this.repo}/commits/${sha}/status?page=${page}&limit=${PAGE_SIZE}`,
      )
      if (!res.ok) return res
      const body = res.value as RawCombinedStatus | null
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        return err(this.unreadable())
      }
      const rows = body.statuses
      if (rows === undefined || rows === null) break
      if (!Array.isArray(rows)) return err(this.unreadable())
      let fresh = 0
      for (const s of rows as unknown[]) {
        if (s === null || typeof s !== 'object') return err(this.unreadable())
        const row = s as RawStatus
        const key =
          typeof row.id === 'number' || typeof row.id === 'string' ? row.id : JSON.stringify(row)
        if (seen.has(key)) continue
        seen.add(key)
        fresh++
        out.push(row)
      }
      if (fresh === 0) break
    }
    return ok(out)
  }

  postComment(number: number, body: string): { id: string; createdAt: string } {
    const res = unwrap(
      this.call('POST', `repos/${this.owner}/${this.repo}/issues/${number}/comments`, { body }),
    )
    try {
      const parsed = JSON.parse(res.body) as { id?: unknown; created_at?: unknown }
      return {
        id: typeof parsed.id === 'number' || typeof parsed.id === 'string' ? String(parsed.id) : '',
        createdAt: str(parsed.created_at) ?? new Date().toISOString(),
      }
    } catch {
      return { id: '', createdAt: new Date().toISOString() }
    }
  }

  updateComment(_number: number, commentId: string, body: string): void {
    const res = this.request(
      'PATCH',
      `repos/${this.owner}/${this.repo}/issues/comments/${commentId}`,
      { body },
    )
    if (res.ok && res.value.status === 404) throw new CommentNotFoundError(commentId, 'HTTP 404')
    if (res.ok && (res.value.status < 200 || res.value.status >= 300)) {
      throw new FailureError(this.statusFailure(res.value.status, res.value.body))
    }
    unwrap(res)
  }

  listComments(
    number: number,
  ): Result<{ id: string; createdAt: string; body: string }[], CodeHostFailure> {
    const rows = this.getArrayResult(`repos/${this.owner}/${this.repo}/issues/${number}/comments`)
    if (!rows.ok) return rows
    const out: { id: string; createdAt: string; body: string }[] = []
    for (const c of rows.value as { id?: unknown; body?: unknown; created_at?: unknown }[]) {
      if (typeof c.id !== 'number' && typeof c.id !== 'string') continue
      out.push({
        id: String(c.id),
        createdAt: typeof c.created_at === 'string' ? c.created_at : '',
        body: typeof c.body === 'string' ? c.body : '',
      })
    }
    return ok(out)
  }

  /** Forgejo has no ready/draft toggle (its `WIP:` title prefix is a different mechanism). */
  setDraft(_number: number, _draft: boolean): void {
    throw new CodeHostUnsupported('forgejo', 'setDraft')
  }

  /**
   * `POST repos/<owner>/<repo>/pulls/<n>/update`. Forgejo refuses a branch that
   * is already up to date, with HTTP 500, so that throws an `http` failure
   * here, where the GitHub adapter leaves the branch alone.
   */
  updateBranch(number: number, style: 'merge' | 'rebase'): void {
    unwrap(
      this.call('POST', `repos/${this.owner}/${this.repo}/pulls/${number}/update?style=${style}`),
    )
  }

  /**
   * This adapter reads no thread resolution state from Forgejo, so it cannot
   * say whether threads are resolved. It returns an `unsupported` failure
   * ("unknown"), which a caller that blocks merges on threads treats as a
   * refusal.
   */
  reviewThreads(_number: number): Result<ReviewThreadState[], CodeHostFailure> {
    return err({
      kind: 'unsupported',
      message: `Forgejo at ${this.host} review threads cannot be read.`,
      host: 'forgejo',
    })
  }

  /**
   * `POST repos/<owner>/<repo>/pulls/<n>/merge` with Forgejo's
   * `MergePullRequestOption` fields `Do` (the merge style), `head_commit_id`
   * and `delete_branch_after_merge: false`. `squash`, `merge` and `rebase` are
   * Forgejo's styles of the same names: `rebase` rebases, then fast-forwards.
   * Forgejo answers 200 once the merge is pushed and the PR is marked merged.
   *
   * `head_commit_id` makes Forgejo refuse the merge in the same request when
   * the head is no longer `opts.headSha`. Forgejo compares the full sha
   * exactly, so a short sha is refused as a moved head. A blank `headSha`
   * would turn that check off, so it throws before any request.
   *
   * Every refusal throws a `FailureError`. Its message carries Forgejo's own
   * reason when the answer has one. A merge conflict's answer has none: git's
   * output is only in `detail`. A 404 is `not-found`: no such PR, or a closed
   * one. A 405 or 409 is `http`: the PR cannot be merged now (a conflict, a
   * mergeability check still running, a missing approval or check), or its
   * head moved (409 "head out of date", or 405 while Forgejo checks the new
   * head). The status alone does not tell these apart, so read the PR again
   * with `getPr`.
   *
   * On a 405 or 409 with no reason (Forgejo's answer for a PR merged
   * already) and on a 5xx (Forgejo can fail after the merge was pushed), this
   * reads the PR. It returns when the PR is merged and its head is still
   * `opts.headSha`. A PR merged with another head throws. That is stricter
   * than `gh pr merge`, which succeeds on any merged PR. Forgejo reports a
   * merged PR's head as its branch's tip now, so a push after the merge
   * makes this throw too. A 5xx whose PR cannot be read throws with a hint
   * that it may have been merged.
   */
  mergePr(number: number, opts: { headSha: string; method: MergeMethod }): void {
    if (opts.headSha.trim() === '') {
      throw new Error('mergePr needs the head sha the caller checked; it was empty.')
    }
    const path = `repos/${this.owner}/${this.repo}/pulls/${number}/merge`
    const res = unwrap(
      this.request('POST', path, {
        Do: opts.method,
        head_commit_id: opts.headSha,
        delete_branch_after_merge: false,
      }),
    )
    if (res.status >= 200 && res.status < 300) return
    const failure = this.statusFailure(res.status, res.body)
    if (res.status === 404) {
      throw new FailureError({
        ...failure,
        message: `Forgejo at ${this.host} found no open pull request #${number} in ${this.owner}/${this.repo}, or the token cannot see it.`,
        hint: 'A closed pull request answers 404 too. Read it with getPr to see its state.',
      })
    }
    if (failure.kind !== 'http') throw new FailureError(failure)
    const reason = apiMessage(res.body)
    // Forgejo refuses a PR merged already with no reason (405, or 409 in a
    // race), and can answer 5xx after the merge was pushed. So read the PR.
    const mergedAlready = (res.status === 405 || res.status === 409) && reason === null
    if (mergedAlready || res.status >= 500) {
      const read = this.readMerged(number)
      if (read?.merged === true && read.headSha === opts.headSha) return
      if (read?.merged === true) {
        const now = read.headSha ?? 'unknown'
        throw new FailureError({
          ...failure,
          message: mergedAlready
            ? `Forgejo at ${this.host} did not merge pull request #${number}: it is merged already, and its head reads ${now}, not ${opts.headSha}.`
            : `Forgejo at ${this.host} answered HTTP ${res.status} to the merge of pull request #${number}, which reads merged with head ${now}, not ${opts.headSha}.`,
          hint: 'Read it with getPr to see its state.',
        })
      }
      if (read === null && res.status >= 500) {
        throw new FailureError({
          ...failure,
          message: `Forgejo at ${this.host} answered HTTP ${res.status} to the merge of pull request #${number}${reason === null ? '.' : `: ${reason}`}`,
          hint: 'The pull request may have been merged. Read it with getPr before you try again.',
        })
      }
    }
    if (res.status === 409 && reason === 'head out of date') {
      throw new FailureError({
        ...failure,
        message: `Forgejo at ${this.host} did not merge pull request #${number}: its head is no longer ${opts.headSha}.`,
        hint: 'Check the new head, then merge again.',
      })
    }
    throw new FailureError({
      ...failure,
      message:
        reason === null
          ? `Forgejo at ${this.host} did not merge pull request #${number} (HTTP ${res.status}).`
          : `Forgejo at ${this.host} did not merge pull request #${number} (HTTP ${res.status}): ${reason}`,
      hint: 'Read the pull request with getPr to see its state, then try again.',
    })
  }

  /** Whether PR `number` reads as merged, and its head sha. `null` when it cannot be read. */
  private readMerged(number: number): { merged: boolean; headSha: string | null } | null {
    const res = this.request('GET', `repos/${this.owner}/${this.repo}/pulls/${number}`)
    if (!res.ok || res.value.status < 200 || res.value.status >= 300) return null
    let pr: RawPr | null
    try {
      pr = JSON.parse(res.value.body) as RawPr | null
    } catch {
      return null
    }
    if (pr === null || typeof pr !== 'object') return null
    return { merged: pr.merged === true, headSha: str(pr.head?.sha) }
  }

  /**
   * `POST repos/<owner>/<repo>/pulls` with Forgejo's `CreatePullRequestOption`
   * fields `head`, `base`, `title` and `body`. Forgejo answers 201 with the PR.
   *
   * A PR already open from `head` into `base` is refused with HTTP 409. That
   * throws a `FailureError` whose failure has `kind: 'http'` and
   * `status: 409`. A 404 (`not-found`) means the repository, the head or the
   * base was not found: most often a head branch that is not pushed.
   *
   * `draft: true` throws `CodeHostUnsupported` before any request. The option
   * has no draft field, and Forgejo's `WIP:` title prefix is a different
   * mechanism (see {@link setDraft}), so the title is never changed.
   *
   * A 2xx answer with no PR number or URL throws an `unreadable` failure with
   * the status and the start of the body. The PR may have been opened anyway.
   * For a head that is a branch of this repository with one open PR,
   * `prForBranch(head)` finds it. For a fork head (`owner:branch`) it does not,
   * and for a head open into more than one base it answers the newest: list the
   * open PRs and match head and base.
   */
  createPr(input: CreatePrInput): { number: number; url: string } {
    if (input.draft === true) throw new CodeHostUnsupported('forgejo', 'createPr with draft: true')
    const { head, base, title, body } = input
    const path = `repos/${this.owner}/${this.repo}/pulls`
    const res = unwrap(this.request('POST', path, { head, base, title, body }))
    if (res.status === 409) {
      throw new FailureError({
        ...this.statusFailure(res.status, res.body),
        message: `Forgejo at ${this.host} already has an open pull request from ${head} into ${base}.`,
        hint: 'Use the open pull request, or close it and try again.',
      })
    }
    if (res.status === 404) {
      throw new FailureError({
        ...this.statusFailure(res.status, res.body),
        message: `Forgejo at ${this.host} found no repository ${this.owner}/${this.repo}, no head ${head} or no base ${base}, or the token cannot see them.`,
        hint: `Check that the head branch ${head} is pushed and that the base ${base} exists.`,
      })
    }
    if (res.status < 200 || res.status >= 300) {
      throw new FailureError(this.statusFailure(res.status, res.body))
    }
    // The host accepted the request, so the PR may exist even when its answer cannot be read.
    const unusable = (): FailureError<CodeHostFailure> =>
      new FailureError({
        ...this.unreadable(),
        status: res.status,
        detail: statusDetail(res.status, res.body),
        hint: 'The pull request may have been opened. Look for it before you try again.',
      })
    let pr: RawPr | null
    try {
      pr = JSON.parse(res.body) as RawPr | null
    } catch {
      throw unusable()
    }
    const number = pr?.number
    const url = str(pr?.html_url)
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0 || !url) {
      throw unusable()
    }
    return { number, url }
  }

  /**
   * A Forgejo PR URL is `https://<host>/<owner>/<repo>/pulls/<n>`, with
   * `pulls`, not GitHub's `pull`. Only a URL on this instance's host counts,
   * per `CodeHost.parsePrUrl`. A URL from another Forgejo instance is a real
   * PR, but not one this adapter can act on.
   */
  parsePrUrl(url: string): PrRef | null {
    const m = /^(?:https?:\/\/)?([^/\s]+)\/([^/\s]+)\/([^/\s]+)\/pulls\/(\d+)(?:[/?#].*)?$/i.exec(
      url.trim(),
    )
    if (m === null || m[1]!.toLowerCase() !== this.host.toLowerCase()) return null
    const number = Number(m[4])
    if (!Number.isSafeInteger(number) || number <= 0) return null
    return { codeHost: 'forgejo', host: prHost(m[1]!), owner: m[2]!, repo: m[3]!, number }
  }

  prForBranch(branch: string): Result<number | null, CodeHostFailure> {
    const rows = this.listRawPrs({ state: 'open' })
    if (!rows.ok) return rows
    const named = rows.value.filter((pr) => str(pr.head?.ref) === branch)
    const own = named.find(
      (pr) =>
        !isForkHead(
          str(pr.head?.repo?.full_name),
          str(pr.base?.repo?.full_name) ?? `${this.owner}/${this.repo}`,
        ),
    )
    const number = (own ?? named[0])?.number
    return ok(typeof number === 'number' ? number : null)
  }
}
