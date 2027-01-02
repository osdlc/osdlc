/**
 * `GithubCodeHost`: the `CodeHost` port over `@osdlc/typed-gh`'s `Gh` client.
 *
 * `getPr` reads the PR through `Gh.prViewSettled`, which asks GitHub again
 * while mergeability is `UNKNOWN`, and its activity through `Gh.prActivity`.
 * Every call goes through `gh api`, so the adapter works the same on every gh
 * release `@osdlc/typed-gh` is tested against (2.4.0 on).
 */

import {
  classifyGhFailure,
  Gh,
  ownerRepoSlug,
  parseJsonPages,
  parsePrUrl as ghParsePrUrl,
  PR_LIST_FIELDS,
  PR_REF_FIELDS,
  PR_VIEW_FIELDS,
  type CheckRun,
  type GhFailure,
  type PrActivityItem,
  type PullRequest,
} from '@osdlc/typed-gh'

import {
  classifyFailure,
  CommandFailed,
  withDefaults,
  type CommandResult,
  type CommandRunner,
} from '@osdlc/command-seam'
import { err, FailureError, mapErr, ok, type Result } from '@osdlc/result'
import { rollupChecks } from './checks.ts'
import { fromGhFailure, type CodeHostFailure } from './failure.ts'
import { prHost } from './pr-ref.ts'
import { CommentNotFoundError } from './types.ts'
import type {
  Activity,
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

/** The PR fields `getPr` reads. Comments and reviews come from `prActivity` instead. */
const PR_FIELDS = PR_VIEW_FIELDS.filter((f) => f !== 'comments' && f !== 'reviews')

function checksSummaryFrom(checks: readonly CheckRun[]): CheckSummary {
  // `blocked` stays empty here because this function makes no network calls.
  // Detecting a billing block needs one `gh api` call per failing check, so
  // `GithubCodeHost.getPr` fills it in afterwards (see `detectBlockedChecks`).
  return rollupChecks(checks)
}

/**
 * A GitHub Actions check run's numeric REST id, read from its `detailsUrl`
 * (`.../actions/runs/<runId>/job/<jobId>`). The URL is the only place it
 * appears, because typed-gh's checks (`statusCheckRollup`) carry no
 * `databaseId`. For an Actions check the job id in that URL is the check
 * run's REST id (checked against `gh api repos/{o}/{r}/commits/{sha}/check-runs`
 * on a real failing PR). A check whose URL is not an Actions job link (a
 * third-party CI status, a legacy `StatusContext`) yields `null`, and
 * `detectBlockedChecks` leaves it counted as failing.
 */
export function actionsJobId(url: string): string | null {
  const m = /\/actions\/runs\/\d+\/job\/(\d+)(?:[/?#]|$)/.exec(url)
  return m === null ? null : m[1]!
}

/**
 * The fixed prefix of GitHub's system annotation for an account block: "The
 * job was not started because recent account payments have failed or your
 * spending limit needs to be increased. Please check the 'Billing & plans'
 * section in your settings" (checked against a real blocked check run via
 * `gh api repos/<owner>/<repo>/check-runs/<id>/annotations`).
 *
 * The pattern is anchored at the start. Actions also turns a step's own
 * `::error::` output into annotations, so an unanchored match on "was not
 * started" would treat a step that logs "Error: dev server was not started
 * within 30s" as blocked, when it is a real failure.
 */
const BLOCKED_ANNOTATION_PATTERN = /^The job was not started because\b/

interface RawAnnotation {
  message?: unknown
  /** GitHub's system annotation for this block always has level `failure` and `path: '.github'`. Both are checked with the message prefix, so a step's annotation cannot match on its text alone. */
  annotation_level?: unknown
  path?: unknown
}

/**
 * `gh` naming the repository and host of the PR at `url`, so the calls after
 * the first one do not each look the clone up. `gh` itself for a URL that does
 * not say, or a name typed-gh does not take.
 */
function onRepoOf(gh: Gh, url: string): Gh {
  const at = ghParsePrUrl(url)
  if (at === null || at.repo.startsWith('-')) return gh
  return gh.withRepo(ownerRepoSlug(at)).withHostname(at.hostname)
}

/**
 * Which checks in `failingUrls` failed because GitHub never started the job.
 * Read from each check run's annotations
 * (`repos/{owner}/{repo}/check-runs/{id}/annotations`), only for failing
 * checks. A PR with no failing checks costs no extra call. A failing PR costs
 * one call per failing Actions check. Pass a `gh` that names its repository:
 * one that does not looks the clone up for each. A check with no Actions job
 * id is skipped. When the fetch or parse fails for a check, that check is
 * left out of the result and stays counted as failing, so a failed fetch never
 * hides a real failure.
 */
export function detectBlockedChecks(
  gh: Gh,
  failingUrls: readonly { name: string; url: string }[],
): string[] {
  const blocked: string[] = []
  for (const { name, url } of failingUrls) {
    const jobId = actionsJobId(url)
    if (jobId === null) continue
    const result = gh.api(`repos/{owner}/{repo}/check-runs/${jobId}/annotations`)
    if (!result.ok) continue
    // A body that did not parse (null) reads as "no annotations".
    const annotations: RawAnnotation[] = Array.isArray(result.body)
      ? (result.body as RawAnnotation[])
      : []
    const isBlocked = annotations.some(
      (a) =>
        typeof a.message === 'string' &&
        BLOCKED_ANNOTATION_PATTERN.test(a.message) &&
        a.annotation_level === 'failure' &&
        a.path === '.github',
    )
    if (isBlocked) blocked.push(name)
  }
  return blocked
}

/**
 * The comments, reviews and inline review comments of a PR's activity, in
 * timeline order. Commits and changes of state are left out. Comments and
 * reviews keep their GraphQL node ids. An inline comment takes its REST id,
 * and its thread is the REST id of the thread's first comment, as on
 * GitHub's REST `pulls/<n>/comments`.
 */
function activityFrom(rows: readonly PrActivityItem[]): Activity[] {
  const out: Activity[] = []
  for (const r of rows) {
    const common = { author: r.actor, at: r.at }
    if (r.kind === 'comment') {
      out.push({
        ...common,
        id: r.id,
        kind: 'comment',
        editedAt: r.editedAt,
        body: r.body,
        reviewState: null,
        location: null,
      })
    } else if (r.kind === 'review') {
      out.push({
        ...common,
        id: r.id,
        kind: 'review',
        editedAt: r.editedAt,
        body: r.body,
        reviewState: r.state,
        location: null,
      })
    } else if (r.kind === 'review-comment') {
      const id = r.restId ?? r.id
      const line = r.line ?? r.originalLine
      out.push({
        ...common,
        id,
        kind: 'review-comment',
        editedAt: r.editedAt,
        body: r.body,
        reviewState: null,
        location: {
          file: r.path,
          ...(line !== null ? { line } : {}),
          threadId: r.replyToRestId ?? id,
          ...(r.url !== '' ? { url: r.url } : {}),
        },
      })
    }
  }
  return out
}

/**
 * Maps a typed-gh `PullRequest` and the rows of its `prActivity` to a
 * `CodeHostPr`. Exported for an async caller that runs `@osdlc/typed-gh`'s
 * `prView` and `prActivity` verbs itself (the port is synchronous, see
 * `./types.ts`). Both paths then produce the same shape.
 */
export function codeHostPrFrom(pr: PullRequest, activity: readonly PrActivityItem[]): CodeHostPr {
  const mergeable: CodeHostPr['mergeable'] =
    // Either field alone means a conflict. Check both before `mergeable`
    // alone: GitHub can report `MERGEABLE` with a stale `DIRTY` merge state,
    // and that PR must still read as conflicting.
    pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY'
      ? 'conflicting'
      : pr.mergeable === 'MERGEABLE'
        ? 'mergeable'
        : 'unknown'
  const reviewDecision: CodeHostPr['reviewDecision'] =
    pr.reviewDecision === 'APPROVED'
      ? 'approved'
      : pr.reviewDecision === 'CHANGES_REQUESTED'
        ? 'changes_requested'
        : pr.reviewDecision === 'REVIEW_REQUIRED'
          ? 'review_required'
          : null

  return {
    number: pr.number,
    url: pr.url,
    title: pr.title,
    state: pr.state === 'MERGED' ? 'merged' : pr.state === 'CLOSED' ? 'closed' : 'open',
    isDraft: pr.isDraft,
    author: pr.author,
    baseRef: pr.baseRefName,
    headRef: pr.headRefName,
    headSha: pr.headRefOid,
    headIsFork: pr.isCrossRepository,
    mergedAt: pr.mergedAt,
    mergeable,
    checks: checksSummaryFrom(pr.checks),
    reviewDecision,
    activity: activityFrom(activity),
  }
}

/**
 * The classified failure of a failed `gh api` write, for a mutation to throw. The
 * argv is passed without the `-f body=…` pair, so the comment text is not carried
 * on the failure. A signed-out `gh` is `not-authenticated`, not a bare `exit`.
 */
function writeFailure(argv: string[], res: CommandResult): CodeHostFailure {
  return fromGhFailure(classifyGhFailure(new CommandFailed(argv, res, 'gh')))
}

/** Options for {@link GithubCodeHost}. */
export interface GithubCodeHostOptions {
  /** Runs `gh`. */
  runner: CommandRunner
  /**
   * The repository every call acts on, as `owner/name`. Without it, each call
   * acts on the one `gh repo view` names for the clone, which in a clone with
   * a remote named `upstream` is that remote's, not `origin`'s.
   */
  repo?: string | undefined
  /**
   * The host `repo` is on: `github.com` or a GitHub Enterprise host, with an
   * optional port. Without it, gh's default host. Only used with `repo`.
   */
  hostname?: string | undefined
}

/** A repository as GitHub names it now, and a `gh` that sends every call, `raw` ones too, to its host. */
interface Found {
  gh: Gh
  /** `owner/name`. */
  repo: string
}

export class GithubCodeHost implements CodeHost {
  readonly name = 'github' as const
  // Queries return a `Result`, so they call `gh.try.*`. Mutations throw, so
  // they call the throwing `gh` methods.
  private readonly gh: Gh
  /** What {@link repository} found, kept so only the first call that needs it looks it up. */
  private found: Found | undefined

  /** Throws `RangeError` for a `repo` that is not `owner/name`, or a `hostname` that is not a bare host. */
  constructor(
    private readonly cwd: string,
    private readonly opts: GithubCodeHostOptions,
  ) {
    const { runner, repo, hostname } = opts
    this.gh = new Gh(cwd, repo === undefined ? { runner } : { runner, repo, hostname })
  }

  /**
   * The repository given, else the clone's, as GitHub names it now: a remote
   * keeps the old name after a rename, which a write or a search may not
   * follow. Also for a `gh api` call through `raw`: gh would fill
   * `{owner}/{repo}` from the clone itself, but send the call to its default
   * host, the wrong one in a GitHub Enterprise clone.
   */
  private repository(): Result<Found, CodeHostFailure> {
    if (this.found !== undefined) return ok(this.found)
    const viewed = tried(this.gh.try.repoView(undefined, { fields: ['nameWithOwner', 'url'] }))
    if (!viewed.ok) return viewed
    if (viewed.value === null) {
      return err({
        kind: 'not-found',
        message:
          this.gh.repo === undefined
            ? "GitHub has no repository for this clone, or you can't see it."
            : `GitHub has no repository ${this.gh.repo}, or you can't see it.`,
        host: 'github',
      })
    }
    const { nameWithOwner, url } = viewed.value
    if (!URL.canParse(url)) {
      return err({
        kind: 'unreadable',
        message: "GitHub answered, but its repository's URL could not be read.",
        host: 'github',
      })
    }
    const env = { GH_HOST: this.gh.hostname || new URL(url).host }
    const gh = new Gh(this.cwd, { runner: withDefaults(this.opts.runner, { env }) })
    this.found = { gh, repo: nameWithOwner }
    return ok(this.found)
  }

  /** {@link repository} for a mutation, which throws its failure. */
  private repositoryOrThrow(): Found {
    const found = this.repository()
    if (!found.ok) throw new FailureError(found.error)
    return found.value
  }

  /**
   * The `repo` a listing names. An `author` goes through GitHub search, which
   * finds nothing under a repository's old name, so the one this adapter was
   * given is looked up first. Without one, typed-gh asks gh, which knows the new name.
   */
  private listedRepo(q: {
    author?: string
    repo?: string
  }): Result<string | undefined, CodeHostFailure> {
    if (q.repo !== undefined || q.author === undefined || this.gh.repo === undefined) {
      return ok(q.repo)
    }
    const found = this.repository()
    return found.ok ? ok(found.value.repo) : found
  }

  listPrs(q: {
    state?: 'open' | 'closed' | 'all'
    author?: string
    limit?: number
  }): Result<CodeHostPrSummary[], CodeHostFailure> {
    const repo = this.listedRepo(q)
    if (!repo.ok) return repo
    const rows = tried(
      this.gh.try.prList({
        state: q.state,
        author: q.author,
        repo: repo.value,
        limit: q.limit,
        // `PR_REF_FIELDS` plus only what `CodeHostPrSummary` reads. No `mergeable`/
        // `mergeStateStatus`: those make a listing expensive.
        fields: [...PR_REF_FIELDS, 'author', 'labels', 'isDraft', 'updatedAt'],
      }),
    )
    if (!rows.ok) return rows
    return ok(
      rows.value.rows.map((pr) => ({
        number: pr.number,
        headRef: pr.headRefName,
        author: pr.author,
        labels: pr.labels.map((l) => l.name),
        isDraft: pr.isDraft,
        updatedAt: pr.updatedAt,
      })),
    )
  }

  listPrDetails(q: {
    state?: 'open' | 'closed' | 'all'
    author?: string
    limit?: number
    repo?: string
  }): Result<CodeHostPrDetail[], CodeHostFailure> {
    const repo = this.listedRepo(q)
    if (!repo.ok) return repo
    const rows = tried(
      this.gh.try.prList({
        state: q.state,
        author: q.author,
        repo: repo.value,
        limit: q.limit,
        // `reviews` is not in the default listing, and `reviewCount` needs it.
        fields: [...PR_LIST_FIELDS, 'reviews'],
      }),
    )
    if (!rows.ok) return rows
    return ok(
      rows.value.rows.map((pr) => ({
        number: pr.number,
        title: pr.title,
        url: pr.url,
        baseRef: pr.baseRefName,
        headRef: pr.headRefName,
        headSha: pr.headRefOid,
        isDraft: pr.isDraft,
        labels: pr.labels.map((l) => l.name),
        // GitHub lists the viewer's own unsent review too, as `PENDING`.
        reviewCount: pr.reviews.filter((r) => r.state !== 'PENDING').length,
        isCrossRepository: pr.isCrossRepository,
      })),
    )
  }

  getPr(
    number: number,
    _opts: { since: string | null },
  ): Result<CodeHostPr | null, CodeHostFailure> {
    // `since` is ignored: this always fetches the full state.
    const viewed = tried(this.gh.try.prViewSettled(number, { fields: PR_FIELDS }))
    if (!viewed.ok) return viewed
    const pr = viewed.value
    if (pr === null) return ok(null)
    const gh = onRepoOf(this.gh, pr.url)
    const activity = tried(gh.try.prActivity(number))
    if (!activity.ok) return activity
    // Deleted between the two calls.
    if (activity.value === null) return ok(null)
    const codeHostPr = codeHostPrFrom(pr, activity.value.rows)
    // Look for billing blocks only when a check is failing.
    if (codeHostPr.checks.failing.length === 0) return ok(codeHostPr)
    const blocked = detectBlockedChecks(gh, codeHostPr.checks.failingUrls)
    if (blocked.length === 0) return ok(codeHostPr)
    return ok({ ...codeHostPr, checks: { ...codeHostPr.checks, blocked } })
  }

  postComment(number: number, body: string): { id: string; createdAt: string } {
    // POST through the REST API (not `gh pr comment`, which prints only a URL) so the new comment's
    // id and created_at come straight off the response: no re-listing, so no page limit to miss.
    const { gh, repo } = this.repositoryOrThrow()
    const res = gh.raw([
      'api',
      '-X',
      'POST',
      `repos/${repo}/issues/${number}/comments`,
      '-f',
      `body=${body}`,
    ])
    if (res.exitCode !== 0) {
      throw new FailureError(writeFailure(['api', '-X', 'POST', `issues/${number}/comments`], res))
    }
    try {
      const parsed = JSON.parse(res.stdout) as { id?: unknown; created_at?: unknown }
      return {
        id: typeof parsed.id === 'number' || typeof parsed.id === 'string' ? String(parsed.id) : '',
        createdAt:
          typeof parsed.created_at === 'string' ? parsed.created_at : new Date().toISOString(),
      }
    } catch {
      // Posted (the call succeeded) but the response was unreadable: an empty id, not a fabricated one.
      return { id: '', createdAt: new Date().toISOString() }
    }
  }

  updateComment(_number: number, commentId: string, body: string): void {
    // Issue-comment ids are repo-wide, so the PR number is not part of the call. typed-gh classifies
    // the failure from gh's output, never from the argv (which holds the body).
    const { gh, repo } = this.repositoryOrThrow()
    const res = gh.raw([
      'api',
      '-X',
      'PATCH',
      `repos/${repo}/issues/comments/${commentId}`,
      '-f',
      `body=${body}`,
    ])
    if (res.exitCode === 0) return
    const failure = writeFailure(['api', '-X', 'PATCH', `issues/comments/${commentId}`], res)
    if (failure.kind === 'not-found') throw new CommentNotFoundError(commentId, res.stderr.trim())
    throw new FailureError(failure)
  }

  listComments(
    number: number,
  ): Result<{ id: string; createdAt: string; body: string }[], CodeHostFailure> {
    const found = this.repository()
    if (!found.ok) return found
    const { gh, repo } = found.value
    const argv = ['api', '--paginate', `repos/${repo}/issues/${number}/comments?per_page=100`]
    const res = gh.raw(argv)
    // `gh api` through `raw`, not `gh.api`: the failure needs the whole run to be classified.
    // gh prints the pages one after another (`parseJsonPages`), flattened below.
    if (classifyFailure(res, { binary: 'gh', argv }) !== null) {
      return {
        ok: false,
        error: fromGhFailure(classifyGhFailure(new CommandFailed(argv, res, 'gh'))),
      }
    }
    // A run cut between two pages parses, as if the list ended there.
    const pages = res.outputIncomplete === true ? null : parseJsonPages(res.stdout)
    if (pages === null || !pages.every(Array.isArray)) {
      return err({
        kind: 'unreadable',
        message: 'GitHub answered, but its comment list could not be read.',
        host: 'github',
      })
    }
    const rows = pages.flat() as {
      id?: unknown
      body?: unknown
      created_at?: unknown
    }[]
    const out: { id: string; createdAt: string; body: string }[] = []
    for (const c of rows) {
      if (typeof c.id !== 'number' && typeof c.id !== 'string') continue
      out.push({
        id: String(c.id),
        createdAt: typeof c.created_at === 'string' ? c.created_at : '',
        body: typeof c.body === 'string' ? c.body : '',
      })
    }
    return ok(out)
  }

  setDraft(number: number, draft: boolean): void {
    this.gh.prSetDraft(number, draft)
  }

  updateBranch(number: number, style: 'merge' | 'rebase'): void {
    // As `gh pr update-branch [--rebase]`: a branch already up to date is left alone.
    this.gh.prUpdateBranch(number, style)
  }

  reviewThreads(number: number): Result<ReviewThreadState[], CodeHostFailure> {
    return tried(this.gh.try.prReviewThreads(number))
  }

  mergePr(number: number, opts: { headSha: string; method: MergeMethod }): void {
    this.gh.prMerge(number, opts)
  }

  createPr(input: CreatePrInput): { number: number; url: string } {
    const url = this.gh.createPr(input)
    const ref = ghParsePrUrl(url)
    if (ref === null) throw new Error(`GitHub answered a pull request URL naming no PR: ${url}`)
    return { number: ref.number, url }
  }

  parsePrUrl(url: string): PrRef | null {
    const ref = ghParsePrUrl(url)
    return ref === null
      ? null
      : {
          codeHost: 'github',
          host: prHost(ref.hostname),
          owner: ref.owner,
          repo: ref.repo,
          number: ref.number,
        }
  }

  prForBranch(branch: string): Result<number | null, CodeHostFailure> {
    // Not `openPrFor`: it answers the newest PR, which can be a fork's.
    const rows = tried(
      this.gh.try.prList({
        head: branch,
        limit: 1000,
        fields: [...PR_REF_FIELDS, 'isCrossRepository'],
      }),
    )
    if (!rows.ok) return rows
    const named = rows.value.rows
    return ok((named.find((pr) => !pr.isCrossRepository) ?? named[0])?.number ?? null)
  }
}

/** A `gh.try.*` result with its failure as a {@link CodeHostFailure}. */
function tried<T>(result: Result<T, GhFailure>): Result<T, CodeHostFailure> {
  return mapErr(result, fromGhFailure)
}
