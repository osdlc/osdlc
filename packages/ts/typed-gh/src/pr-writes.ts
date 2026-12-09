/**
 * Changing pull requests: `createPr`, `prMerge`, `prSetDraft` and
 * `prUpdateBranch`.
 *
 * Each goes through GitHub's GraphQL API with `gh api graphql`, doing what
 * gh's own command does in its current release: the same lookup and the same
 * mutation, and, for the merge, draft and update-branch calls, the same checks
 * with the same messages. The commands
 * themselves differ too much between gh releases to call: gh 2.4.0 has no
 * `pr merge --match-head-commit`, no `pr ready --undo` and no
 * `pr update-branch` (which came in 2.49.0), and its `pr create` needs a
 * clone whose remote is on the target host.
 *
 * Each is a {@link GhSteps}: it reads the pull request first, then changes
 * it. A failure gh would report before calling GitHub (the PR is closed, or
 * blocked from merging) throws the classified failure with gh's message.
 */

import { ask, field, locate, mutation, query, refuse, type Place } from './gh-api.ts'
import type { GhSteps, GhTarget, GhVerb } from './verbs.ts'

/** Build a {@link GhSteps} that changes something. */
function steps<T>(run: () => Generator<GhVerb<unknown>, T, unknown>): GhSteps<T> {
  return { readOnly: false, steps: run }
}

/** `owner/name#n`, as gh names a pull request in its messages. */
function named(at: Place, number: number): string {
  return `${at.owner}/${at.name}#${number}`
}

/** Throw `RangeError` unless `number` is a positive integer. */
function checkNumber(call: string, number: number): void {
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new RangeError(`${call}: number must be a positive integer, got ${number}`)
  }
}

/** The pull request `number`, with `select`, read for a change. A missing one throws `not-found`. */
function* lookup(
  at: Place,
  number: number,
  select: string,
  extra = '',
): Generator<
  GhVerb<unknown>,
  { pr: Record<string, unknown>; data: Record<string, unknown> },
  unknown
> {
  const document = `query PullRequestForChange($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){${select}}}${extra}}`
  const found = yield* ask(
    query(document, { owner: at.owner, name: at.name, number }, at.host, (data) => {
      const pr = field(field(data, 'repository'), 'pullRequest')
      return pr === null ? null : { pr, data }
    }),
  )
  return found!
}

// ── createPr ────────────────────────────────────────────────────────────────

/**
 * Options for {@link createPr}. `head` is the branch to merge from (a fork's
 * as `owner:branch`) and `base` the branch to merge into. `draft` opens the PR
 * as a draft.
 */
export interface CreatePrOptions {
  head: string
  base: string
  title: string
  body: string
  draft?: boolean | undefined
}

/**
 * Open a pull request and return its URL, as gh's `pr create` does: the
 * `createPullRequest` mutation, with maintainers allowed to push to the head
 * branch. It needs no clone, so it works on a client built from `repo` alone.
 * gh's own check for an open PR from the same head is not made: GitHub
 * refuses a second one, and the call throws with GitHub's message.
 */
export function createPr(opts: CreatePrOptions, target?: GhTarget): GhSteps<string> {
  const where = locate(target)
  return steps(function* () {
    const at = yield* where()
    const repo = yield* ask(
      query(
        'query RepositoryId($owner:String!,$name:String!){repository(owner:$owner,name:$name){id}}',
        { owner: at.owner, name: at.name },
        at.host,
        (data) => field(data, 'repository'),
      ),
    )
    const created = yield* ask(
      mutation(
        'mutation PullRequestCreate($repo:ID!,$base:String!,$head:String!,$title:String!,$body:String!,$draft:Boolean!){createPullRequest(input:{repositoryId:$repo,baseRefName:$base,headRefName:$head,title:$title,body:$body,draft:$draft,maintainerCanModify:true}){pullRequest{url}}}',
        {
          repo: String(repo!['id']),
          base: opts.base,
          head: opts.head,
          title: opts.title,
          body: opts.body,
          draft: opts.draft === true,
        },
        at.host,
      ),
    )
    const url = created.ok
      ? field(field(created.data, 'createPullRequest'), 'pullRequest')?.['url']
      : undefined
    return typeof url === 'string' ? url : ''
  })
}

// ── prMerge ─────────────────────────────────────────────────────────────────

/** How {@link prMerge} lands the commits: `squash` into one, `merge` with a merge commit, or `rebase`. */
export type PrMergeMethod = 'squash' | 'merge' | 'rebase'

/** Why gh will not merge a PR in this merge state, as gh says it. Empty when it will. */
function blockedReason(status: unknown): string {
  switch (status) {
    case 'BLOCKED':
      return 'the base branch policy prohibits the merge'
    case 'BEHIND':
      return 'the head branch is not up to date with the base branch'
    case 'DIRTY':
      return 'the merge commit cannot be cleanly created'
    default:
      return ''
  }
}

/**
 * Merge a PR as `gh pr merge <n> --<method> --match-head-commit <sha>` does in
 * gh's current release. The head sha is required: GitHub refuses the merge
 * when the PR head moved since the caller checked it, so a push that lands
 * between the check and the merge is not merged without review. The branch
 * is left alone (gh's `--delete-branch` is not used). Deleting it is the
 * caller's job.
 *
 * As gh does:
 *
 *   - A PR already in the merge queue, or already merged, is left as it is,
 *     and the call succeeds.
 *   - A PR whose base branch requires a merge queue is added to the queue
 *     (`enablePullRequestAutoMerge`): it merges once the queue's checks pass.
 *   - Otherwise a PR GitHub reports as `BLOCKED`, `BEHIND` or `DIRTY` is not
 *     sent to GitHub: the call throws "Pull request o/r#n is not mergeable:
 *     …". This keeps an administrator's token from bypassing the branch's
 *     rules, as gh's check (without `--admin`) does.
 *
 * Whether the repository has merge queues is asked of GitHub's schema first
 * (as gh does on GitHub Enterprise Server), so a server without them is not
 * sent fields it does not know.
 */
export function prMerge(
  number: number,
  opts: { method: PrMergeMethod; headSha: string },
  target?: GhTarget,
): GhSteps<void> {
  checkNumber('prMerge', number)
  const method = { squash: 'SQUASH', merge: 'MERGE', rebase: 'REBASE' }[opts.method]
  if (method === undefined) {
    throw new RangeError(`prMerge: unknown method ${JSON.stringify(opts.method)}`)
  }
  const where = locate(target)
  return steps(function* () {
    const at = yield* where()
    const first = yield* lookup(
      at,
      number,
      'id state mergeStateStatus',
      ' __type(name:"PullRequest"){fields(includeDeprecated:true){name}}',
    )
    const typeFields = field(first.data, '__type')?.['fields']
    const known = new Set(
      (Array.isArray(typeFields) ? typeFields : []).map((f) => field({ f }, 'f')?.['name']),
    )
    let pr = first.pr
    if (known.has('isInMergeQueue') && known.has('isMergeQueueEnabled')) {
      pr = (yield* lookup(
        at,
        number,
        'id state mergeStateStatus isInMergeQueue isMergeQueueEnabled',
      )).pr
    }
    // Already queued, or already merged: gh leaves it and succeeds.
    if (pr['isInMergeQueue'] === true || pr['state'] === 'MERGED') return
    const queue = pr['isMergeQueueEnabled'] === true
    const reason = blockedReason(pr['mergeStateStatus'])
    if (!queue && reason !== '') {
      throw refuse(
        ['pr', 'merge', String(number)],
        `Pull request ${named(at, number)} is not mergeable: ${reason}.`,
      )
    }
    const operation = queue ? 'enablePullRequestAutoMerge' : 'mergePullRequest'
    yield* ask(
      mutation(
        `mutation PullRequestMerge($id:ID!,$method:PullRequestMergeMethod!,$head:GitObjectID!){${operation}(input:{pullRequestId:$id,mergeMethod:$method,expectedHeadOid:$head}){clientMutationId}}`,
        { id: String(pr['id']), method, head: opts.headSha },
        at.host,
      ),
    )
  })
}

// ── prSetDraft ──────────────────────────────────────────────────────────────

/**
 * Mark a PR ready for review (`draft: false`) or convert it back to a draft
 * (`draft: true`), as `gh pr ready [--undo]` does in gh's current release.
 * A PR already in that state is left as it is, and the call succeeds. A PR
 * that is not open throws gh's "Pull request o/r#n is closed" failure.
 */
export function prSetDraft(number: number, draft: boolean, target?: GhTarget): GhSteps<void> {
  checkNumber('prSetDraft', number)
  const where = locate(target)
  return steps(function* () {
    const at = yield* where()
    const { pr } = yield* lookup(at, number, 'id state isDraft')
    if (pr['state'] !== 'OPEN') {
      throw refuse(
        ['pr', 'ready', String(number)],
        `Pull request ${named(at, number)} is closed. Only draft pull requests can be marked as "ready for review"`,
      )
    }
    if (pr['isDraft'] === draft) return
    const operation = draft ? 'convertPullRequestToDraft' : 'markPullRequestReadyForReview'
    yield* ask(
      mutation(
        `mutation PullRequestDraft($id:ID!){${operation}(input:{pullRequestId:$id}){clientMutationId}}`,
        { id: String(pr['id']) },
        at.host,
      ),
    )
  })
}

// ── prUpdateBranch ──────────────────────────────────────────────────────────

/** What gh says when the head cannot take the base's commits without a conflict. */
const CONFLICTS = 'Cannot update PR branch due to conflicts'

/**
 * Bring a PR's head branch up to date with its base, as `gh pr update-branch
 * [--rebase]` does in gh's current release (the command itself came in gh
 * 2.49.0): with a merge commit, or by rebasing the head onto the base.
 *
 * A head that is not behind its base is left as it is, and the call
 * succeeds. A PR GitHub reports as `CONFLICTING`, or whose update meets a
 * conflict, throws gh's "Cannot update PR branch due to conflicts" failure.
 * The update is made only from the head commit read first, so a push in
 * between makes GitHub refuse it.
 */
export function prUpdateBranch(
  number: number,
  style: 'merge' | 'rebase' = 'merge',
  target?: GhTarget,
): GhSteps<void> {
  checkNumber('prUpdateBranch', number)
  if (style !== 'merge' && style !== 'rebase') {
    throw new RangeError(`prUpdateBranch: unknown style ${JSON.stringify(style)}`)
  }
  const argv = ['pr', 'update-branch', String(number)]
  const where = locate(target)
  return steps(function* () {
    const at = yield* where()
    const { pr } = yield* lookup(
      at,
      number,
      'id headRefName headRefOid headRepositoryOwner{login} mergeable',
    )
    if (pr['mergeable'] === 'CONFLICTING') throw refuse(argv, CONFLICTS)
    // A fork's head is compared as `owner:branch`.
    const owner = field(pr, 'headRepositoryOwner')?.['login']
    const headRef =
      typeof owner === 'string' && owner !== at.owner
        ? `${owner}:${String(pr['headRefName'])}`
        : String(pr['headRefName'])
    const compared = yield* ask(
      query(
        'query ComparePullRequestBaseBranchWith($owner:String!,$name:String!,$number:Int!,$headRef:String!){repository(owner:$owner,name:$name){pullRequest(number:$number){baseRef{compare(headRef:$headRef){aheadBy behindBy status}}}}}',
        { owner: at.owner, name: at.name, number, headRef },
        at.host,
        (data) =>
          field(field(field(field(data, 'repository'), 'pullRequest'), 'baseRef'), 'compare'),
      ),
    )
    if (compared!['behindBy'] === 0) return
    const updated = yield* ask(
      mutation(
        'mutation PullRequestUpdateBranch($id:ID!,$head:GitObjectID!,$method:PullRequestBranchUpdateMethod!){updatePullRequestBranch(input:{pullRequestId:$id,expectedHeadOid:$head,updateMethod:$method}){clientMutationId}}',
        { id: String(pr['id']), head: String(pr['headRefOid']), method: style.toUpperCase() },
        at.host,
        (text) => /merge conflict between base and head/i.test(text),
      ),
    )
    if (!updated.ok) throw refuse(argv, CONFLICTS)
  })
}
