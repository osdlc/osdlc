/**
 * Posting to a PR: a review, a thread reply, a conversation comment, a thread resolve.
 *
 * Each post that a PR watcher could read back as new activity ends by calling a
 * {@link SelfPostSink} with the timestamp the watcher reads: the review's `submitted_at` for
 * {@link postReview}, the wrapper review's `submitted_at` for {@link reply}, the comment's
 * `created_at` for {@link comment}, so a caller can tell its own posts from others'. The command
 * line has none unless its caller passes one. {@link resolveThread} adds no entry a watcher reads,
 * so it calls no sink.
 *
 * Built on `@osdlc/typed-gh`. It has no reply or resolve verb and its `graphql` refuses
 * mutations, so those two go through `rawChecked`. Every call runs through the command seam, so
 * the module also bundles into a standalone script that runs under plain node.
 */
import type { Gh } from '@osdlc/typed-gh'

/** Receives the timestamp of a post the loop made itself. */
export interface SelfPostSink {
  stamp(pr: number, at: string): void
}

/** The sink for a caller with no cursor to keep. */
export const NO_SINK: SelfPostSink = { stamp: () => {} }

/** Why a post did not happen. `head-moved` is the head check: nothing was written.  *
 * @experimental
 */
export class PostError extends Error {
  readonly kind: 'head-moved' | 'invalid' | 'failed'

  constructor(kind: PostError['kind'], message: string) {
    super(message)
    this.kind = kind
  }
}

/** What a post reports: the thing's URL where GitHub gave one, and the timestamp stamped on the sink.  *
 * @experimental
 */
export interface Posted {
  url: string
  /** The timestamp handed to the sink; null when GitHub did not return it (the post still happened). */
  stampedAt: string | null
}

/** A review payload: the body, the commit it reviews and its inline comments.  *
 * @experimental
 */
export interface ReviewPayload {
  commit_id: string
  event?: 'COMMENT'
  body: string
  comments?: { path: string; line: number; side?: 'RIGHT'; body: string }[]
}

const isObj = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === 'object' && !Array.isArray(x)

function unknownKeys(o: Record<string, unknown>, allowed: readonly string[], at: string): string[] {
  return Object.keys(o)
    .filter((k) => !allowed.includes(k))
    .map((k) => `${at}: unknown key "${k}"`)
}

/** Check a review payload; throws {@link PostError} `invalid` listing every problem.  *
 * @experimental
 */
export function checkReviewPayload(input: unknown): ReviewPayload {
  if (!isObj(input)) throw new PostError('invalid', 'review payload must be a JSON object')
  const errors = unknownKeys(input, ['commit_id', 'event', 'body', 'comments'], 'payload')
  if (typeof input['commit_id'] !== 'string' || input['commit_id'] === '')
    errors.push('payload: commit_id must be a non-empty string')
  if (typeof input['body'] !== 'string') errors.push('payload: body must be a string')
  if (input['event'] !== undefined && input['event'] !== 'COMMENT')
    errors.push('payload: event must be COMMENT (the only event this client posts)')
  const comments = input['comments'] ?? []
  if (!Array.isArray(comments)) errors.push('payload: comments must be an array')
  else
    comments.forEach((c: unknown, i) => {
      const at = `comments[${i}]`
      if (!isObj(c)) return void errors.push(`${at}: must be an object`)
      errors.push(...unknownKeys(c, ['path', 'line', 'side', 'body'], at))
      if (typeof c['path'] !== 'string' || c['path'] === '')
        errors.push(`${at}: path must be a non-empty string`)
      if (!Number.isInteger(c['line']) || (c['line'] as number) < 1)
        errors.push(`${at}: line must be a positive integer`)
      if (c['side'] !== undefined && c['side'] !== 'RIGHT')
        errors.push(`${at}: side must be RIGHT (the only side this client posts)`)
      if (typeof c['body'] !== 'string' || c['body'] === '')
        errors.push(`${at}: body must be a non-empty string`)
    })
  if (errors.length > 0) throw new PostError('invalid', errors.join('; '))
  return input as unknown as ReviewPayload
}

/** `created_at` or `submitted_at` of one REST object, or null when it cannot be read. */
function timestampAt(gh: Gh, endpoint: string, field: string): string | null {
  const r = gh.api(endpoint)
  const v = isObj(r.body) ? r.body[field] : undefined
  return r.ok && typeof v === 'string' ? v : null
}

function stampAndReport(sink: SelfPostSink, pr: number, url: string, at: string | null): Posted {
  if (at !== null) sink.stamp(pr, at)
  return { url, stampedAt: at }
}

/**
 * Post one `COMMENT` review. Refuses, writing nothing, when the payload's `commit_id` is not the PR's
 * head: the line numbers in it refer to a diff that is no longer the PR's.
 *
 * @experimental
 */
export function postReview(
  gh: Gh,
  pr: number,
  payload: ReviewPayload,
  sink: SelfPostSink = NO_SINK,
): Posted {
  const view = gh.prView(pr, { fields: ['headRefOid'] })
  if (view === null) throw new PostError('failed', `pr ${pr}: not found`)
  const head = view.headRefOid
  if (head === null) throw new PostError('failed', `pr ${pr}: GitHub returned no head sha`)
  if (head.toLowerCase() !== payload.commit_id.toLowerCase()) {
    throw new PostError(
      'head-moved',
      `pr ${pr}: the payload is for ${payload.commit_id} but the PR head is ${head}; nothing posted`,
    )
  }
  const url = gh.createReview(pr, {
    commitId: payload.commit_id,
    body: payload.body,
    comments: (payload.comments ?? []).map((c) => ({ path: c.path, line: c.line, body: c.body })),
  })
  const id = /#pullrequestreview-(\d+)$/.exec(url)?.[1]
  const at =
    id === undefined
      ? null
      : timestampAt(gh, `repos/{owner}/{repo}/pulls/${pr}/reviews/${id}`, 'submitted_at')
  return stampAndReport(sink, pr, url, at)
}

const REPLY_MUTATION = `mutation($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) {
    comment { url createdAt pullRequestReview { submittedAt } }
  }
}`

const RESOLVE_MUTATION = `mutation($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) { thread { isResolved } }
}`

function checkThreadId(thread: string): void {
  if (thread === '' || thread.startsWith('-'))
    throw new PostError('invalid', 'thread must be a review thread id (PRRT_...)')
}

function mutation(gh: Gh, query: string, vars: Record<string, string>): Record<string, unknown> {
  const argv = ['api', 'graphql']
  for (const [k, v] of Object.entries(vars)) argv.push('-f', `${k}=${v}`)
  argv.push('-f', `query=${query}`)
  const out = gh.rawChecked(argv).stdout
  try {
    const data = (JSON.parse(out) as { data?: unknown }).data
    if (isObj(data)) return data
  } catch {
    // fall through
  }
  throw new PostError(
    'failed',
    `GitHub's reply to the mutation was not readable: ${out.slice(0, 200)}`,
  )
}

/**
 * Reply in a review thread. GitHub wraps a reply made outside a pending review in a review of its
 * own, and the classifier reads that review's `submitted_at`, so that is the timestamp stamped; the
 * reply's `createdAt` stands in when GitHub names no wrapper review.
 *
 * @experimental
 */
export function reply(
  gh: Gh,
  pr: number,
  thread: string,
  body: string,
  sink: SelfPostSink = NO_SINK,
): Posted {
  checkThreadId(thread)
  if (body.trim() === '') throw new PostError('invalid', 'reply body is empty')
  const data = mutation(gh, REPLY_MUTATION, { threadId: thread, body })
  const comment = (data['addPullRequestReviewThreadReply'] as { comment?: unknown } | null)?.comment
  if (!isObj(comment)) throw new PostError('failed', 'GitHub returned no comment for the reply')
  const review = comment['pullRequestReview']
  const submitted = isObj(review) ? review['submittedAt'] : undefined
  const created = comment['createdAt']
  const at =
    typeof submitted === 'string' ? submitted : typeof created === 'string' ? created : null
  return stampAndReport(sink, pr, typeof comment['url'] === 'string' ? comment['url'] : '', at)
}

/** Post a conversation comment on the PR.  *
 * @experimental
 */
export function comment(gh: Gh, pr: number, body: string, sink: SelfPostSink = NO_SINK): Posted {
  if (body.trim() === '') throw new PostError('invalid', 'comment body is empty')
  const url = gh.prComment(pr, body)
  const id = /#issuecomment-(\d+)$/.exec(url)?.[1]
  const at =
    id === undefined
      ? null
      : timestampAt(gh, `repos/{owner}/{repo}/issues/comments/${id}`, 'created_at')
  return stampAndReport(sink, pr, url, at)
}

/** Resolve a review thread: one `resolveReviewThread` mutation.  *
 * @experimental
 */
export function resolveThread(gh: Gh, thread: string): { resolved: boolean } {
  checkThreadId(thread)
  const data = mutation(gh, RESOLVE_MUTATION, { threadId: thread })
  const out = (data['resolveReviewThread'] as { thread?: { isResolved?: unknown } } | null)?.thread
  return { resolved: out?.isResolved === true }
}
