/**
 * The README's uses of the package, run through the package name. Every export appears here;
 * tests/exports.test.ts checks that.
 */
import { describe, expect, test } from 'vitest'

import {
  ANSWER_ACTIONS,
  PostError,
  SEVERITIES,
  checkReviewPayload,
  comment,
  diffFiles,
  main,
  parseItemIds,
  parseJsonArrays,
  parseReviewState,
  postReview,
  reply,
  resolveThread,
  usageFor,
  validateAnswers,
  validateFindings,
  type AnswerAction,
  type CliDeps,
  type Claim,
  type Finding,
  type FindingSeverity,
  type FindingStatus,
  type Posted,
  type RebuildInput,
  type RebuiltFinding,
  type RestReview,
  type RestReviewComment,
  type ReviewPayload,
  type ReviewState,
  type SelfPostSink,
  type TypedAnswer,
  type TypedFinding,
  type Validated,
} from '@osdlc/review-state'

const DIFF = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1 +1,2 @@
 keep
+added
`

describe('checking an agent reply before it is recorded', () => {
  test('findings must point into the diff', () => {
    const files = diffFiles(DIFF)
    const good: Validated<TypedFinding[]> = validateFindings(
      { findings: [{ severity: 'violation', file: 'src/a.ts', line: 2, claim: 'c', why: 'w' }] },
      files,
    )
    expect(good.ok).toBe(true)
    const bad = validateFindings({ findings: [{ severity: 'nit', file: 'src/b.ts' }] }, files)
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.errors).toContain('findings[0]: file "src/b.ts" is not in the diff')
    const severity: FindingSeverity = SEVERITIES[0]
    expect(severity).toBe('violation')
  })

  test('answers must cover each open item once', () => {
    const ids = parseItemIds(['r1-1', 'r1-2'])
    expect(ids.ok).toBe(true)
    const action: AnswerAction = ANSWER_ACTIONS[0]
    const answers: Validated<TypedAnswer[]> = validateAnswers(
      { answers: [{ id: 'r1-1', action, reply: 'fixed in abc1234' }] },
      ['r1-1', 'r1-2'],
    )
    expect(answers.ok).toBe(false)
    if (!answers.ok) expect(answers.errors).toEqual(['item "r1-2" has no answer'])
  })
})

describe('rebuilding the state from the pull request', () => {
  test('parseReviewState reads the markers a review left', () => {
    const reviews: RestReview[] = [
      {
        user: { login: 'bot' },
        body: 'Review\n<!-- pr-review: head=h1 base=b1 -->',
        submitted_at: '2026-10-01T10:00:00Z',
      },
    ]
    const comments: RestReviewComment[] = [
      {
        id: 1,
        user: { login: 'bot' },
        path: 'src/a.ts',
        line: 2,
        body: 'Off by one\n<!-- pr-review: finding=r1-1 -->',
      },
      { id: 2, user: { login: 'dev' }, in_reply_to_id: 1, body: 'fixed in abc1234' },
    ]
    const rebuilt: RebuildInput = parseReviewState({ reviews, comments, me: 'bot', author: 'dev' })
    const first: RebuiltFinding = rebuilt.findings[0]!
    expect(rebuilt).toMatchObject({ head: 'h1', base: 'b1', round: 1 })
    expect(first).toMatchObject({
      id: 'r1-1',
      path: 'src/a.ts',
      status: 'fixed',
      fixedIn: 'abc1234',
    })
  })

  test('parseJsonArrays flattens paginated gh output', () => {
    expect(parseJsonArrays('[{"id":1}][{"id":2}]')).toEqual([{ id: 1 }, { id: 2 }])
  })
})

describe('posting to a pull request', () => {
  const posts: string[] = []
  // A stand-in for the typed-gh `Gh` that answers the calls a post makes.
  const gh = {
    prView: () => ({ headRefOid: 'abc123' }),
    createReview: () => 'https://github.com/o/r/pull/7#pullrequestreview-9',
    prComment: () => 'https://github.com/o/r/pull/7#issuecomment-4',
    api: () => ({ ok: true, body: { submitted_at: '2026-10-01T10:00:00Z', created_at: 'c' } }),
    rawChecked: () => ({
      stdout: JSON.stringify({
        data: {
          addPullRequestReviewThreadReply: { comment: { url: 'u', createdAt: 'c' } },
          resolveReviewThread: { thread: { isResolved: true } },
        },
      }),
    }),
  } as never
  const sink: SelfPostSink = { stamp: (pr, at) => posts.push(`${pr} ${at}`) }

  test('a review is checked, then posted against the head it was written for', () => {
    const payload: ReviewPayload = checkReviewPayload({ commit_id: 'abc123', body: 'Review' })
    const posted: Posted = postReview(gh, 7, payload, sink)
    expect(posted.stampedAt).toBe('2026-10-01T10:00:00Z')
    expect(posts).toEqual(['7 2026-10-01T10:00:00Z'])
    const moved = (): unknown => postReview(gh, 7, { ...payload, commit_id: 'def456' })
    expect(moved).toThrow(PostError)
    expect(() => checkReviewPayload({ body: 1 })).toThrow(/commit_id must be a non-empty string/)
  })

  test('a comment, a thread reply and a resolve', () => {
    expect(comment(gh, 7, 'Thanks').url).toContain('#issuecomment-4')
    expect(reply(gh, 7, 'PRRT_x', 'Fixed').stampedAt).toBe('c')
    expect(resolveThread(gh, 'PRRT_x')).toEqual({ resolved: true })
    expect(() => reply(gh, 7, '-x', 'Fixed')).toThrow(PostError)
  })
})

describe('the command line', () => {
  test('main runs one invocation and returns its exit code', () => {
    let out = ''
    const sink: SelfPostSink = { stamp: () => {} }
    const deps: CliDeps = { stdout: (t) => (out += t), stderr: () => {}, cwd: '.', sink }
    expect(main(['--help'], deps)).toBe(0)
    expect(out).toContain('review-state.mjs claim <pr>')
    expect(usageFor({ name: 'review-state', only: ['read'] })).toContain('review-state read <pr>')
  })

  test('the state it keeps', () => {
    const claim: Claim = { owner: 'session-a', at: '2026-10-01T10:00:00Z' }
    const status: FindingStatus = 'open'
    const finding: Finding = {
      id: 'r1-1',
      round: 1,
      path: 'src/a.ts',
      line: 2,
      title: 'Off by one',
      comment: null,
      status,
      reason: null,
      fixedIn: null,
    }
    const state: ReviewState = {
      schema: 1,
      pr: 7,
      head: 'h1',
      base: 'b1',
      round: 1,
      claim,
      findings: [finding],
    }
    expect(state.findings).toHaveLength(1)
  })
})
