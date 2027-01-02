/**
 * Tests for `GithubCodeHost` (`../src/github.ts`): the mapping from `@osdlc/typed-gh`'s
 * `PullRequest` shape to `CodeHostPr` and `PrFacts`, and the calls the adapter makes
 * through `gh api`. All calls go through a fake `CommandRunner` (most through typed-gh's
 * `fakeGitHub`), so nothing touches the network.
 */

import { describe, expect, test } from 'vitest'

import { actionsJobId, detectBlockedChecks, codeHostPrFrom, GithubCodeHost } from '../src/github.ts'
import { CommentNotFoundError } from '../src/types.ts'
import { Gh } from '@osdlc/typed-gh'
import {
  checkRunRow,
  fakeGitHub,
  labelRow,
  prRow,
  repoRow,
  reviewRow,
  type FakeGitHub,
  type FakeGitHubCall,
  type GhPrJson,
  type GhRepoJson,
} from '@osdlc/typed-gh/testing'
import { FailureError, unwrap } from '@osdlc/result'
import type { CommandResult, CommandRunner } from '@osdlc/command-seam'
import type { PullRequest } from '@osdlc/typed-gh'

function ok(stdout: string): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

function fail(stderr = 'gh failed'): CommandResult {
  return { exitCode: 1, stdout: '', stderr }
}

/** One `prActivity` page with these timeline nodes and review threads. */
function activityPage(nodes: unknown[], threads: unknown[] = []) {
  return {
    data: {
      repository: {
        pullRequest: {
          timelineItems: { nodes },
          reviewThreads: { totalCount: threads.length, nodes: threads },
        },
      },
    },
  }
}

/**
 * A `gh` in a clone of a fake GitHub (typed-gh's `fakeGitHub`) holding `prs`, in `repo`
 * (`octo-org/hello-world` by default). The fake answers the PR reads and writes. The calls it
 * does not answer go on here: `prActivity`'s and `prReviewThreads`' GraphQL reads `activity`
 * (no activity by default), and any other `api` call (a check run's annotations, a comment
 * write) reads `restResponses`, shifted in call order. `instead` maps an operation the fake
 * answers (`PullRequestByNumber`, …) to what gh gives instead.
 */
function fakeGh(opts: {
  prs?: GhPrJson[]
  repo?: GhRepoJson
  activity?: CommandResult
  restResponses?: CommandResult[]
  instead?: Record<string, CommandResult>
}): { runner: CommandRunner; calls: string[][]; github: FakeGitHub } {
  const calls: string[][] = []
  let restIdx = 0
  const restResponses = opts.restResponses ?? [ok('[]')]
  const activity = opts.activity ?? ok(JSON.stringify(activityPage([])))
  const github = fakeGitHub({ prs: opts.prs, repo: opts.repo }, (argv) => {
    if (argv[0] !== 'api') return undefined
    if (argv[1] === 'graphql') return activity
    const r = restResponses[Math.min(restIdx, restResponses.length - 1)]!
    restIdx += 1
    return r
  })
  return {
    calls,
    github,
    runner: {
      run(argv, runOpts) {
        calls.push([...argv])
        const result = github.runner.run(argv, runOpts)
        const operation = github.calls.at(-1)?.operation
        return (operation === undefined ? undefined : opts.instead?.[operation]) ?? result
      },
    },
  }
}

/** The call `github` was given for `operation`. */
function callFor(github: FakeGitHub, operation: string): FakeGitHubCall {
  const call = github.calls.find((c) => c.operation === operation)
  if (call === undefined) throw new Error(`no ${operation} call`)
  return call
}

/** The GraphQL document a call sent. */
function documentOf(call: FakeGitHubCall): string {
  return call.argv.find((a) => a.startsWith('query='))?.slice('query='.length) ?? ''
}

/** Whether a GraphQL document selects `field`. */
function selects(document: string, field: string): boolean {
  return new RegExp(`[{ ]${field}[ {(}]`).test(document)
}

const BASE_PR = prRow({
  number: 42,
  title: 't',
  headRefName: 'task/x',
  headRefOid: 'sha1',
  author: { login: 'author-one' },
})

describe('GithubCodeHost.getPr', () => {
  test('maps a settled PR and its activity to CodeHostPr', () => {
    const { runner, github } = fakeGh({ prs: [BASE_PR] })
    const pr = unwrap(new GithubCodeHost('/repo', { runner }).getPr(42, { since: null }))

    expect(pr).not.toBeNull()
    expect(pr!.number).toBe(42)
    expect(pr!.state).toBe('open')
    expect(pr!.mergeable).toBe('mergeable')
    expect(pr!.reviewDecision).toBeNull()
    expect(pr!.headRef).toBe('task/x')
    expect(pr!.headSha).toBe('sha1')
    expect(pr!.activity).toEqual([])
    // Comments and reviews come from `prActivity`, not the PR read.
    const read = documentOf(callFor(github, 'PullRequestByNumber'))
    expect(selects(read, 'headRefOid')).toBe(true)
    expect(selects(read, 'comments')).toBe(false)
    expect(selects(read, 'reviews')).toBe(false)
    expect(github.calls.at(-1)!.argv.slice(0, 2)).toEqual(['api', 'graphql'])
    expect(github.calls.at(-1)!.operation).toBeUndefined()
  })

  test('a PR that does not exist is absent', () => {
    const { runner } = fakeGh({})
    expect(new GithubCodeHost('/repo', { runner }).getPr(42, { since: null })).toEqual({
      ok: true,
      value: null,
    })
  })

  test('activity: comments and reviews keep node ids; an inline comment takes REST ids', () => {
    const user = (login: string) => ({ __typename: 'User', login })
    const text = (restId: string, body: string) => ({
      fullDatabaseId: restId,
      body,
      lastEditedAt: null,
      url: `https://github.com/o/r/pull/42#${restId}`,
    })
    const inline = {
      id: 'PRRC_1',
      author: user('reviewer'),
      createdAt: '2026-01-01T00:00:00Z',
      ...text('9', 'nit'),
      lastEditedAt: '2026-01-01T00:05:00Z',
      path: 'a.ts',
      line: null,
      originalLine: 3,
      outdated: true,
      replyTo: null,
    }
    const review = {
      __typename: 'PullRequestReview',
      id: 'PRR_1',
      author: user('reviewer'),
      state: 'COMMENTED',
      submittedAt: '2026-01-01T00:01:00Z',
      ...text('55', ''),
      comments: { totalCount: 1, nodes: [inline] },
    }
    // A reply-only review: GitHub's timeline leaves it out, the review threads hold it.
    const reply = {
      ...inline,
      id: 'PRRC_2',
      author: { __typename: 'Bot', login: 'github-actions' },
      createdAt: '2026-01-01T00:10:00Z',
      ...text('10', 'fixed'),
      replyTo: { id: 'PRRC_1', fullDatabaseId: '9' },
      pullRequestReview: {
        ...review,
        id: 'PRR_2',
        submittedAt: '2026-01-01T00:10:00Z',
        ...text('56', ''),
      },
    }
    const comment = {
      __typename: 'IssueComment',
      id: 'IC_1',
      author: user('author-one'),
      createdAt: '2026-01-01T00:20:00Z',
      ...text('4204154439', 'thanks'),
      lastEditedAt: '2026-01-01T00:21:00Z',
    }
    const commit = {
      __typename: 'PullRequestCommit',
      id: 'PURC_1',
      commit: { oid: 'abc', committedDate: '2026-01-01T00:15:00Z', messageHeadline: 'fix' },
    }
    const thread = {
      comments: { totalCount: 2, nodes: [{ ...inline, pullRequestReview: review }, reply] },
    }
    const { runner } = fakeGh({
      prs: [BASE_PR],
      activity: ok(JSON.stringify(activityPage([review, commit, comment], [thread]))),
    })
    const pr = unwrap(new GithubCodeHost('/repo', { runner }).getPr(42, { since: null }))!
    expect(pr.activity.map((a) => [a.kind, a.id])).toEqual([
      ['review', 'PRR_1'],
      ['review-comment', '9'],
      ['review', 'PRR_2'],
      ['review-comment', '10'],
      ['comment', 'IC_1'],
    ])
    expect(pr.activity[1]).toEqual({
      id: '9',
      kind: 'review-comment',
      author: { login: 'reviewer', isBot: false },
      at: '2026-01-01T00:00:00Z',
      editedAt: '2026-01-01T00:05:00Z',
      body: 'nit',
      reviewState: null,
      location: { file: 'a.ts', line: 3, threadId: '9', url: 'https://github.com/o/r/pull/42#9' },
    })
    expect(pr.activity[3]).toMatchObject({
      author: { login: 'github-actions', isBot: true },
      location: { threadId: '9' },
    })
    expect(pr.activity[0]).toMatchObject({ reviewState: 'COMMENTED', location: null })
    expect(pr.activity[4]).toMatchObject({ editedAt: '2026-01-01T00:21:00Z', body: 'thanks' })
  })

  test('activity that cannot be read is a failure, never less activity', () => {
    const { runner } = fakeGh({ prs: [BASE_PR], activity: ok(JSON.stringify({ data: {} })) })
    expect(new GithubCodeHost('/repo', { runner }).getPr(42, { since: null })).toMatchObject({
      ok: false,
      error: { kind: 'unreadable', host: 'github' },
    })
  })

  test('a failed activity call is a failure', () => {
    const { runner } = fakeGh({ prs: [BASE_PR], activity: fail('HTTP 502') })
    expect(new GithubCodeHost('/repo', { runner }).getPr(42, { since: null })).toMatchObject({
      ok: false,
      error: { host: 'github' },
    })
  })

  test('a PR gone by the time its activity is read is absent', () => {
    const { runner } = fakeGh({
      prs: [BASE_PR],
      activity: fail('gh: Could not resolve to a PullRequest with the number of 42.'),
    })
    expect(new GithubCodeHost('/repo', { runner }).getPr(42, { since: null })).toEqual({
      ok: true,
      value: null,
    })
  })

  test('mergeStateStatus DIRTY maps to conflicting even when mergeable alone would not', () => {
    const { runner } = fakeGh({
      prs: [{ ...BASE_PR, mergeable: 'UNKNOWN', mergeStateStatus: 'DIRTY' }],
    })
    const codeHost = new GithubCodeHost('/repo', { runner })
    expect(unwrap(codeHost.getPr(42, { since: null }))!.mergeable).toBe('conflicting')
  })

  test('a failed gh is a failure, not an absent PR', () => {
    const { runner } = fakeGh({
      prs: [BASE_PR],
      instead: { PullRequestByNumber: fail('something odd happened') },
    })
    const codeHost = new GithubCodeHost('/repo', { runner })
    expect(codeHost.getPr(42, { since: null })).toMatchObject({
      ok: false,
      error: { kind: 'exit', host: 'github' },
    })
  })

  test('checks rollup: any failure wins, else any pending, else none/success', () => {
    const failing = fakeGh({
      prs: [
        {
          ...BASE_PR,
          statusCheckRollup: [
            checkRunRow({ name: 'a' }),
            checkRunRow({ name: 'b', conclusion: 'FAILURE' }),
          ],
        },
      ],
    }).runner
    const pr1 = unwrap(new GithubCodeHost('/repo', { runner: failing }).getPr(42, { since: null }))!
    expect(pr1.checks.rollup).toBe('failure')
    expect(pr1.checks.failing).toEqual(['b'])

    const pending = fakeGh({
      prs: [
        {
          ...BASE_PR,
          statusCheckRollup: [checkRunRow({ name: 'a', status: 'IN_PROGRESS', conclusion: '' })],
        },
      ],
    }).runner
    const pr2 = unwrap(new GithubCodeHost('/repo', { runner: pending }).getPr(42, { since: null }))!
    expect(pr2.checks.rollup).toBe('pending')

    const none = fakeGh({ prs: [{ ...BASE_PR, statusCheckRollup: [] }] }).runner
    const pr3 = unwrap(new GithubCodeHost('/repo', { runner: none }).getPr(42, { since: null }))!
    expect(pr3.checks.rollup).toBe('none')
  })

  test('a failing check with a detailsUrl surfaces in failingUrls', () => {
    const { runner, calls } = fakeGh({
      prs: [
        {
          ...BASE_PR,
          statusCheckRollup: [
            checkRunRow({ name: 'build', conclusion: 'FAILURE', detailsUrl: 'https://x/build' }),
          ],
        },
      ],
    })
    const pr = unwrap(new GithubCodeHost('/repo', { runner }).getPr(42, { since: null }))!
    // The URL is not an Actions job link, so there is no id and no
    // annotations call is made. `blocked` stays empty.
    expect(pr.checks.failingUrls).toEqual([{ name: 'build', url: 'https://x/build' }])
    expect(pr.checks.blocked).toEqual([])
    expect(calls.filter((c) => c.some((a) => a.includes('check-runs')))).toEqual([])
  })

  test('no failing checks: never fetches annotations (no REST call runs)', () => {
    const { runner, calls } = fakeGh({ prs: [BASE_PR] })
    const pr = unwrap(new GithubCodeHost('/repo', { runner }).getPr(42, { since: null }))!
    expect(pr.checks.blocked).toEqual([])
    // The PR read and the activity fetch only.
    expect(calls.filter((c) => c[0] === 'api' && c[1] !== 'graphql')).toEqual([])
  })

  test('a billing/spending-limit-blocked check is classified into `checks.blocked`, not silently dropped', () => {
    const jobUrl = 'https://github.com/o/r/actions/runs/999/job/12345'
    const { runner, calls, github } = fakeGh({
      prs: [
        {
          ...BASE_PR,
          statusCheckRollup: [
            checkRunRow({ name: 'ci', conclusion: 'FAILURE', detailsUrl: jobUrl }),
          ],
        },
      ],
      restResponses: [
        // The shape GitHub sends for this system annotation, copied from a
        // real blocked check run (`gh api repos/<owner>/<repo>/check-runs/<id>/annotations`).
        ok(
          JSON.stringify([
            {
              message:
                "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings",
              annotation_level: 'failure',
              path: '.github',
            },
          ]),
        ), // check-run annotations
      ],
    })
    const pr = unwrap(new GithubCodeHost('/repo', { runner }).getPr(42, { since: null }))!
    expect(pr.checks.blocked).toEqual(['ci'])
    const annotationsCall = calls.find(
      (c) => c[1] === 'repos/octo-org/hello-world/check-runs/12345/annotations',
    )
    expect(annotationsCall).toBeDefined()
    // The later calls name the repository and host the PR was read from.
    expect(calls.filter((c) => c[0] === 'repo')).toHaveLength(1)
    expect(github.calls.slice(-2).map((c) => c.env?.['GH_HOST'])).toEqual([
      'github.com',
      'github.com',
    ])
  })

  test('a repository name typed-gh does not take is still read', () => {
    const url = 'https://github.com/o/-tools/pull/42'
    const { runner } = fakeGh({ prs: [{ ...BASE_PR, url }] })
    expect(
      unwrap(new GithubCodeHost('/repo', { runner }).getPr(42, { since: null })),
    ).not.toBeNull()
  })

  test('a user-step annotation that merely mentions "was not started" is NOT blocked', () => {
    // A test step's own `::error::` output becomes an annotation too. A
    // pattern that matched "was not started" anywhere in the message would
    // read this real failure as blocked. The anchored prefix and the
    // `annotation_level` and `path` checks each reject it.
    const jobUrl = 'https://github.com/o/r/actions/runs/999/job/12345'
    const { runner } = fakeGh({
      prs: [
        {
          ...BASE_PR,
          statusCheckRollup: [
            checkRunRow({ name: 'e2e', conclusion: 'FAILURE', detailsUrl: jobUrl }),
          ],
        },
      ],
      restResponses: [
        ok(
          JSON.stringify([
            {
              message: 'Error: dev server was not started within 30s',
              annotation_level: 'failure',
              path: 'test/e2e.spec.ts',
            },
          ]),
        ),
      ],
    })
    const pr = unwrap(new GithubCodeHost('/repo', { runner }).getPr(42, { since: null }))!
    expect(pr.checks.blocked).toEqual([])
  })

  test('a genuinely failing check (no "was not started" annotation) is NOT blocked', () => {
    const jobUrl = 'https://github.com/o/r/actions/runs/999/job/12345'
    const { runner } = fakeGh({
      prs: [
        {
          ...BASE_PR,
          statusCheckRollup: [
            checkRunRow({ name: 'ci', conclusion: 'FAILURE', detailsUrl: jobUrl }),
          ],
        },
      ],
      restResponses: [ok(JSON.stringify([{ message: 'Process completed with exit code 1.' }]))],
    })
    const pr = unwrap(new GithubCodeHost('/repo', { runner }).getPr(42, { since: null }))!
    expect(pr.checks.blocked).toEqual([])
  })

  test('a failed annotations fetch degrades to not-blocked, not a throw', () => {
    const jobUrl = 'https://github.com/o/r/actions/runs/999/job/12345'
    const { runner } = fakeGh({
      prs: [
        {
          ...BASE_PR,
          statusCheckRollup: [
            checkRunRow({ name: 'ci', conclusion: 'FAILURE', detailsUrl: jobUrl }),
          ],
        },
      ],
      restResponses: [fail('rate limited')],
    })
    const pr = unwrap(new GithubCodeHost('/repo', { runner }).getPr(42, { since: null }))!
    expect(pr.checks.blocked).toEqual([])
  })
})

describe('actionsJobId', () => {
  test('extracts the job id from an Actions job details URL', () => {
    expect(actionsJobId('https://github.com/o/r/actions/runs/1/job/2')).toBe('2')
    expect(actionsJobId('https://github.com/o/r/actions/runs/1/job/2?pr=3')).toBe('2')
  })

  test('null for a URL not shaped like an Actions job link', () => {
    expect(actionsJobId('https://x/build')).toBeNull()
    expect(actionsJobId('https://circleci.com/gh/o/r/123')).toBeNull()
  })
})

describe('detectBlockedChecks', () => {
  test('only calls the annotations endpoint for checks with a resolvable Actions job id', () => {
    const calls: string[][] = []
    const runner = {
      run(argv: string[]) {
        calls.push([...argv])
        return { exitCode: 0, stdout: '[]', stderr: '' }
      },
    }
    const gh = new Gh({ repo: 'o/r', runner })
    detectBlockedChecks(gh, [
      { name: 'no-url-shape', url: 'https://third-party.example/build/1' },
      { name: 'actions', url: 'https://github.com/o/r/actions/runs/1/job/9' },
    ])
    expect(calls).toEqual([['api', 'repos/o/r/check-runs/9/annotations']])
  })
})

describe('GithubCodeHost.listPrs', () => {
  test('maps the cheap listing fields, including isDraft and updatedAt', () => {
    const { runner, github } = fakeGh({
      prs: [
        prRow({
          number: 1,
          headRefName: 'a',
          author: { login: 'x' },
          labels: [labelRow({ name: 'l1' })],
          isDraft: true,
          updatedAt: '2026-01-02T03:04:05Z',
        }),
        prRow({
          number: 2,
          headRefName: 'b',
          author: null,
          labels: [],
          isDraft: false,
          updatedAt: '2026-01-01T00:00:00Z',
        }),
      ],
    })
    const rows = new GithubCodeHost('/repo', { runner }).listPrs({ state: 'open' })
    expect(unwrap(rows)).toEqual([
      {
        number: 1,
        headRef: 'a',
        author: { login: 'x', isBot: false },
        labels: ['l1'],
        isDraft: true,
        updatedAt: '2026-01-02T03:04:05Z',
      },
      {
        number: 2,
        headRef: 'b',
        author: null,
        labels: [],
        isDraft: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ])
    // The fake answers every field, but GitHub answers only the fields the
    // query selects. So the answer alone cannot catch a missing field: check
    // the query. It leaves out the fields that make a listing expensive.
    const query = documentOf(callFor(github, 'PullRequestList'))
    for (const field of ['author', 'labels', 'updatedAt', 'isDraft']) {
      expect(selects(query, field)).toBe(true)
    }
    expect(selects(query, 'mergeable')).toBe(false)
    expect(selects(query, 'mergeStateStatus')).toBe(false)
  })

  test('null when gh fails', () => {
    const { runner } = fakeGh({ instead: { PullRequestList: fail() } })
    expect(new GithubCodeHost('/repo', { runner }).listPrs({}).ok).toBe(false)
  })
})

describe('GithubCodeHost.listPrDetails', () => {
  test('maps the survey fields and asks GitHub for reviews, in the repository named', () => {
    const { runner, github } = fakeGh({
      repo: repoRow({ nameWithOwner: 'other/repo', url: 'https://github.com/other/repo' }),
      prs: [
        prRow({
          number: 5,
          title: 'T',
          url: 'https://github.com/other/repo/pull/5',
          baseRefName: 'main',
          headRefName: 'feat',
          headRefOid: 'abc123',
          isDraft: true,
          isCrossRepository: true,
          labels: [labelRow({ name: 'keep' })],
          reviews: [reviewRow({ state: 'APPROVED' })],
        }),
      ],
    })
    const rows = new GithubCodeHost('/repo', { runner }).listPrDetails({
      limit: 7,
      repo: 'other/repo',
    })
    expect(unwrap(rows)).toEqual([
      {
        number: 5,
        title: 'T',
        url: 'https://github.com/other/repo/pull/5',
        baseRef: 'main',
        headRef: 'feat',
        headSha: 'abc123',
        isDraft: true,
        labels: ['keep'],
        reviewCount: 1,
        isCrossRepository: true,
      },
    ])
    const call = callFor(github, 'PullRequestList')
    expect(call.variables).toMatchObject({ owner: 'other', name: 'repo' })
    expect(selects(documentOf(call), 'reviews')).toBe(true)
    // A named repository needs no clone, so gh is never asked which one this is.
    expect(github.calls.filter((c) => c.argv[0] === 'repo')).toEqual([])
  })

  test("reviewCount leaves out the viewer's own pending review", () => {
    const pr = prRow({
      number: 7,
      reviews: [reviewRow({ state: 'COMMENTED' }), reviewRow({ state: 'PENDING' })],
    })
    const { runner } = fakeGh({ prs: [pr] })
    const rows = unwrap(new GithubCodeHost('/repo', { runner }).listPrDetails({}))
    expect(rows[0]!.reviewCount).toBe(1)
  })

  test('null when gh fails', () => {
    const { runner } = fakeGh({ instead: { PullRequestList: fail() } })
    expect(new GithubCodeHost('/repo', { runner }).listPrDetails({}).ok).toBe(false)
  })
})

describe('GithubCodeHost.parsePrUrl / prForBranch', () => {
  test('parsePrUrl delegates to typed-gh, tagging the code host name', () => {
    const { runner } = fakeGh({})
    const codeHost = new GithubCodeHost('/repo', { runner })
    expect(codeHost.parsePrUrl('https://github.com/o/r/pull/9')).toEqual({
      codeHost: 'github',
      host: 'github.com',
      owner: 'o',
      repo: 'r',
      number: 9,
    })
    expect(codeHost.parsePrUrl('https://GitHub.Acme.com/o/r/pull/9')?.host).toBe('github.acme.com')
    expect(codeHost.parsePrUrl('not a url')).toBeNull()
  })

  test("prForBranch takes this repository's PR over a fork's with the same branch name", () => {
    const fork = prRow({ number: 50, headRefName: 'task/x', isCrossRepository: true })
    const find = (prs: GhPrJson[]) =>
      unwrap(new GithubCodeHost('/repo', { runner: fakeGh({ prs }).runner }).prForBranch('task/x'))
    expect(find([fork, BASE_PR])).toBe(42)
    expect(find([BASE_PR, fork])).toBe(42)
    expect(find([fork])).toBe(50)
  })

  test('prForBranch resolves the exact-match open PR for a branch', () => {
    const { runner } = fakeGh({ prs: [BASE_PR] })
    const codeHost = new GithubCodeHost('/repo', { runner })
    expect(unwrap(codeHost.prForBranch('task/x'))).toBe(42)
  })
})

describe('GithubCodeHost with a repo', () => {
  const target = { repo: 'acme/widgets', hostname: 'ghe.acme.com:8443' }

  /** Every call the port makes to GitHub, on PR 42. */
  const CALLS: [string, (host: GithubCodeHost) => unknown][] = [
    ['listPrs', (host) => unwrap(host.listPrs({}))],
    ['listPrDetails', (host) => unwrap(host.listPrDetails({}))],
    ['getPr', (host) => unwrap(host.getPr(42, { since: null }))],
    ['prForBranch', (host) => unwrap(host.prForBranch('task/x'))],
    ['listComments', (host) => unwrap(host.listComments(42))],
    ['postComment', (host) => host.postComment(42, 'hello')],
    ['updateComment', (host) => host.updateComment(42, '777', 'hello')],
    ['reviewThreads', (host) => unwrap(host.reviewThreads(42))],
    ['setDraft', (host) => host.setDraft(42, true)],
    ['updateBranch', (host) => host.updateBranch(42, 'merge')],
    ['mergePr', (host) => host.mergePr(42, { headSha: 'sha1', method: 'squash' })],
    ['createPr', (host) => host.createPr({ head: 'a', base: 'main', title: 't', body: '' })],
  ]

  test.each(CALLS)('%s goes to it, and never asks gh which repository the clone is', (_n, call) => {
    const url = 'https://ghe.acme.com:8443/acme/widgets'
    const { runner, calls, github } = fakeGh({
      repo: repoRow({ nameWithOwner: target.repo, url }),
      prs: [{ ...BASE_PR, url: `${url}/pull/42` }],
    })
    call(new GithubCodeHost('/repo', { runner, ...target }))
    expect(calls.length).toBeGreaterThan(0)
    for (const { argv, variables, env } of github.calls) {
      expect(argv[0]).toBe('api')
      expect(env?.['GH_HOST']).toBe(target.hostname)
      if (argv[1] !== 'graphql') expect(argv.join(' ')).toContain('repos/acme/widgets/')
      else if ('name' in variables)
        expect(variables).toMatchObject({ owner: 'acme', name: 'widgets' })
    }
  })

  test('with no hostname, the host is left to gh', () => {
    const { runner, github } = fakeGh({ repo: repoRow({ nameWithOwner: target.repo }) })
    unwrap(new GithubCodeHost('/repo', { runner, repo: target.repo }).listPrs({}))
    expect(github.calls.map((c) => c.env?.['GH_HOST'])).toEqual([undefined])
  })

  test('after a rename, a search and a comment use the new name, looked up once', () => {
    const renamed = { nameWithOwner: 'acme/new', url: 'https://github.com/acme/new' }
    const { runner, calls, github } = fakeGh({
      repo: repoRow(renamed),
      prs: [BASE_PR],
      instead: { RepositoryInfo: ok(JSON.stringify({ data: { repository: renamed } })) },
    })
    const host = new GithubCodeHost('/repo', { runner, repo: 'acme/old', hostname: 'github.com' })
    expect(unwrap(host.listPrDetails({ author: 'author-one' })).map((p) => p.number)).toEqual([42])
    expect(unwrap(host.listPrs({ author: 'author-one' })).map((p) => p.number)).toEqual([42])
    host.postComment(42, 'hello')
    expect(github.calls.filter((c) => c.operation === 'RepositoryInfo')).toHaveLength(1)
    expect(calls.at(-1)).toContain('repos/acme/new/issues/42/comments')
    expect(calls.every((c) => c[0] === 'api')).toBe(true)
  })

  test('a repo GitHub does not show is a failure of an author listing, not an empty list', () => {
    const { runner } = fakeGh({})
    const host = new GithubCodeHost('/repo', { runner, repo: 'acme/gone' })
    expect(host.listPrs({ author: 'x' })).toMatchObject({ ok: false, error: { kind: 'not-found' } })
  })

  test('a repo that is not owner/name is refused', () => {
    const { runner } = fakeGh({})
    expect(() => new GithubCodeHost('/repo', { runner, repo: 'widgets' })).toThrow(RangeError)
  })
})

/** A minimal parsed `PullRequest`, the `@osdlc/typed-gh` shape `codeHostPrFrom` takes. `BASE_PR` above is a row the `fakeGh` tests' fake GitHub answers from instead. */
const PARSED_PR: PullRequest = {
  number: 42,
  state: 'OPEN',
  title: 't',
  body: '',
  url: 'https://github.com/o/r/pull/42',
  isDraft: false,
  baseRefName: 'main',
  headRefName: 'task/x',
  headRefOid: 'sha1',
  baseRefOid: null,
  isCrossRepository: false,
  headRepositoryOwner: null,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  reviewDecision: null,
  author: { login: 'author-one', isBot: false },
  labels: [],
  checks: [],
  comments: [],
  reviews: [],
  mergedAt: null,
  closedAt: null,
  createdAt: null,
  updatedAt: null,
}

describe('codeHostPrFrom', () => {
  test('commits and changes of state are not activity', () => {
    const pr = codeHostPrFrom(PARSED_PR, [
      { kind: 'commit', id: 'PURC_1', at: null, actor: null, sha: 'a', headline: 'h' },
      { kind: 'closed', id: 'CE_1', at: null, actor: null },
    ])
    expect(pr.activity).toEqual([])
  })

  test('an inline comment GitHub sent no REST id for keeps its node id', () => {
    const pr = codeHostPrFrom(PARSED_PR, [
      {
        kind: 'review-comment',
        id: 'PRRC_1',
        at: null,
        actor: null,
        body: '',
        editedAt: null,
        url: '',
        restId: null,
        reviewId: 'PRR_1',
        path: 'a.ts',
        line: null,
        originalLine: null,
        outdated: false,
        replyToId: null,
        replyToRestId: null,
      },
    ])
    expect(pr.activity[0]).toMatchObject({
      id: 'PRRC_1',
      location: { file: 'a.ts', threadId: 'PRRC_1' },
    })
  })

  test('headIsFork follows isCrossRepository', () => {
    expect(codeHostPrFrom({ ...PARSED_PR, isCrossRepository: true }, []).headIsFork).toBe(true)
    expect(codeHostPrFrom({ ...PARSED_PR, isCrossRepository: false }, []).headIsFork).toBe(false)
  })
})

describe('GithubCodeHost.mergePr / reviewThreads', () => {
  test('mergePr pins the judged head sha', () => {
    const { runner, github } = fakeGh({ prs: [{ ...BASE_PR, headRefOid: 'abc1234' }] })
    new GithubCodeHost('/repo', { runner }).mergePr(42, { headSha: 'abc1234', method: 'squash' })
    expect(github.writes().map((c) => [c.operation, c.variables])).toEqual([
      ['PullRequestMerge', expect.objectContaining({ method: 'SQUASH', head: 'abc1234' })],
    ])
    expect(github.prs()[0]!.state).toBe('MERGED')
  })

  test('mergePr refuses a PR whose head moved since it was judged', () => {
    const { runner, github } = fakeGh({ prs: [{ ...BASE_PR, headRefOid: 'pushed-since' }] })
    expect(() =>
      new GithubCodeHost('/repo', { runner }).mergePr(42, { headSha: 'abc1234', method: 'merge' }),
    ).toThrow(FailureError)
    expect(github.prs()[0]!.state).toBe('OPEN')
  })

  test('setDraft(false) marks ready; setDraft(true) converts back to a draft', () => {
    const { runner, github } = fakeGh({ prs: [{ ...BASE_PR, isDraft: true }] })
    const host = new GithubCodeHost('/repo', { runner })
    host.setDraft(42, false)
    expect(github.prs()[0]!.isDraft).toBe(false)
    host.setDraft(42, true)
    expect(github.prs()[0]!.isDraft).toBe(true)
    const [ready, draft] = github.writes().map(documentOf)
    expect(ready).toContain('markPullRequestReadyForReview')
    expect(draft).toContain('convertPullRequestToDraft')
  })

  test('updateComment PATCHes the issue comment by id', () => {
    const { runner, calls } = fakeGh({})
    new GithubCodeHost('/repo', { runner }).updateComment(42, '777', 'new body')
    expect(calls.at(-1)).toEqual([
      'api',
      '-X',
      'PATCH',
      'repos/octo-org/hello-world/issues/comments/777',
      '-f',
      'body=new body',
    ])
  })

  test('updateComment throws CommentNotFoundError on HTTP 404 in stderr, not on the body text', () => {
    const gone = fakeGh({ restResponses: [fail('gh: Not Found (HTTP 404)')] })
    expect(() =>
      new GithubCodeHost('/repo', { runner: gone.runner }).updateComment(42, '777', 'x'),
    ).toThrow(CommentNotFoundError)
    // The argv holds the body; "404 not found" in it must not read as a deleted comment.
    const transient = fakeGh({ restResponses: [fail('gh: Bad Gateway (HTTP 502)')] })
    let err: unknown
    try {
      new GithubCodeHost('/repo', { runner: transient.runner }).updateComment(
        42,
        '777',
        'output: 404 not found',
      )
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(FailureError)
    expect(err).not.toBeInstanceOf(CommentNotFoundError)
  })

  test("updateComment keeps typed-gh's kind for a failure that is not a 404", () => {
    const limited = fakeGh({
      restResponses: [fail('gh: API rate limit exceeded for user ID 1. (HTTP 403)')],
    })
    let err: unknown
    try {
      new GithubCodeHost('/repo', { runner: limited.runner }).updateComment(42, '777', 'x')
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(FailureError)
    expect((err as FailureError).failure.kind).toBe('rate-limited')
  })

  test('postComment takes id and created_at from the POST response, with no re-listing', () => {
    const { runner, calls } = fakeGh({
      restResponses: [ok(JSON.stringify({ id: 9001, created_at: '2026-01-02T03:04:05Z' }))],
    })
    const posted = new GithubCodeHost('/repo', { runner }).postComment(42, 'hello')
    expect(posted).toEqual({ id: '9001', createdAt: '2026-01-02T03:04:05Z' })
    expect(calls.slice(2)).toEqual([
      ['api', '-X', 'POST', 'repos/octo-org/hello-world/issues/42/comments', '-f', 'body=hello'],
    ])
  })

  describe('in a clone of a GitHub Enterprise repository', () => {
    const ENTERPRISE = repoRow({
      nameWithOwner: 'acme/widgets',
      url: 'https://ghe.acme.com:8443/acme/widgets',
    })
    const CALLS: [string, (host: GithubCodeHost) => unknown][] = [
      ['postComment', (host) => host.postComment(42, 'secret text')],
      ['updateComment', (host) => host.updateComment(42, '777', 'secret text')],
      ['listComments', (host) => unwrap(host.listComments(42))],
    ]

    test.each(CALLS)("%s goes to the clone's repository on its host", (_name, call) => {
      const { runner, github } = fakeGh({ repo: ENTERPRISE })
      call(new GithubCodeHost('/repo', { runner }))
      const sent = github.calls.at(-1)!
      expect(sent.env?.['GH_HOST']).toBe('ghe.acme.com:8443')
      expect(sent.argv.some((a) => a.startsWith('repos/acme/widgets/issues/'))).toBe(true)
    })

    test('the clone is looked up once', () => {
      const { runner, calls } = fakeGh({ repo: ENTERPRISE })
      const host = new GithubCodeHost('/repo', { runner })
      for (const [, call] of CALLS) call(host)
      expect(calls.filter((c) => c[0] === 'repo')).toHaveLength(1)
      expect(calls).toHaveLength(2 + CALLS.length)
    })

    test.each(CALLS)('%s sends nothing when the clone cannot be read', (_name, call) => {
      const calls: string[][] = []
      const runner: CommandRunner = {
        run(argv) {
          calls.push([...argv])
          return fail('gh: Not Found (HTTP 404)')
        },
      }
      let error: unknown
      try {
        call(new GithubCodeHost('/repo', { runner }))
      } catch (e) {
        error = e
      }
      expect(error).toBeInstanceOf(FailureError)
      // The repository is what was not found, not the comment.
      expect(error).not.toBeInstanceOf(CommentNotFoundError)
      expect((error as FailureError).failure).toMatchObject({ kind: 'not-found', host: 'github' })
      expect(calls.map((c) => c[0])).toEqual(['repo'])
    })

    test.each([
      ['a repository GitHub does not show', null, 'not-found'],
      ['a URL that does not parse', { nameWithOwner: 'acme/widgets', url: '' }, 'unreadable'],
    ])('nothing is posted for %s', (_name, repository, kind) => {
      const calls: string[][] = []
      const runner: CommandRunner = {
        run(argv) {
          calls.push([...argv])
          if (argv[0] === 'repo') {
            const url = 'https://ghe.acme.com/acme/widgets'
            return ok(JSON.stringify({ nameWithOwner: 'acme/widgets', url }))
          }
          const answer = JSON.stringify({ data: { repository } })
          if (repository !== null) return ok(answer)
          const stderr = "gh: Could not resolve to a Repository with the name 'acme/widgets'."
          return { ...fail(stderr), stdout: answer }
        },
      }
      let error: unknown
      try {
        new GithubCodeHost('/repo', { runner }).postComment(42, 'hello')
      } catch (e) {
        error = e
      }
      expect((error as FailureError).failure).toMatchObject({ kind, host: 'github' })
      expect(calls.map((c) => c[1])).toEqual(['view', 'graphql'])
    })

    test('a failed write does not carry the comment', () => {
      const { runner } = fakeGh({ restResponses: [fail('gh: Bad Gateway (HTTP 502)')] })
      for (const call of [CALLS[0]![1], CALLS[1]![1]]) {
        try {
          call(new GithubCodeHost('/repo', { runner }))
          expect.unreachable()
        } catch (e) {
          expect(JSON.stringify((e as FailureError).failure)).not.toContain('secret text')
        }
      }
    })
  })

  test('postComment throws when the POST fails', () => {
    const { runner } = fakeGh({ restResponses: [fail('gh: Forbidden (HTTP 403)')] })
    expect(() => new GithubCodeHost('/repo', { runner }).postComment(42, 'x')).toThrow(FailureError)
  })

  test('a mutation throws the classified failure, so a signed-out gh reads as not-authenticated', () => {
    const { runner } = fakeGh({ restResponses: [fail('HTTP 401: Bad credentials')] })
    try {
      new GithubCodeHost('/repo', { runner }).postComment(42, 'x')
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(FailureError)
      expect((e as FailureError).failure).toMatchObject({
        kind: 'not-authenticated',
        message: 'gh is not signed in to GitHub.',
      })
    }
  })

  test("setDraft, updateBranch, mergePr and createPr throw typed-gh's failure, with no host", () => {
    const host = new GithubCodeHost('/repo', { runner: { run: () => fail('HTTP 401') } })
    const input = { head: 'a', base: 'b', title: 't', body: '' }
    for (const mutate of [
      () => host.setDraft(1, true),
      () => host.updateBranch(1, 'merge'),
      () => host.mergePr(1, { headSha: 'sha1', method: 'merge' }),
      () => host.createPr(input),
    ]) {
      let error: unknown
      try {
        mutate()
      } catch (e) {
        error = e
      }
      expect(error).toBeInstanceOf(FailureError)
      const { failure } = error as FailureError
      expect(failure.kind).toBe('not-authenticated')
      expect(failure).not.toHaveProperty('host')
    }
  })

  test('updateBranch passes the style through as the update method', () => {
    for (const [style, method] of [
      ['rebase', 'REBASE'],
      ['merge', 'MERGE'],
    ] as const) {
      const { runner, github } = fakeGh({
        prs: [{ ...BASE_PR, number: 7, mergeStateStatus: 'BEHIND' }],
      })
      new GithubCodeHost('/repo', { runner }).updateBranch(7, style)
      expect(github.writes().map((c) => [c.operation, c.variables])).toEqual([
        ['PullRequestUpdateBranch', expect.objectContaining({ method })],
      ])
      expect(github.prs()[0]!.mergeStateStatus).toBe('CLEAN')
    }
  })

  test('reviewThreads goes through the graphql client and is a failure when it fails', () => {
    const { runner } = fakeGh({ activity: fail() })
    expect(new GithubCodeHost('/repo', { runner }).reviewThreads(42).ok).toBe(false)
  })
})

describe('GithubCodeHost.listComments', () => {
  const read = (stdout: string) => {
    const { runner } = fakeGh({ restResponses: [ok(stdout)] })
    return new GithubCodeHost('/repo', { runner }).listComments(42)
  }

  test('output cut short is unreadable, though what came of it parses', () => {
    // Cut between two pages: the first reads as a whole list.
    const cut = { ...ok('[{"id":1,"body":"a","created_at":"t"}]'), outputIncomplete: true }
    const { runner } = fakeGh({ restResponses: [cut] })
    const read = new GithubCodeHost('/repo', { runner }).listComments(42)
    expect(read.ok ? null : read.error.kind).toBe('unreadable')
  })

  test('maps every page, coercing ids to strings and dropping rows with no id', () => {
    // As gh before the pages were spliced prints them: one array after another.
    const pages = [
      [{ id: 1, body: 'a][', created_at: 't1' }, { id: 'x2' }, { body: 'no id' }],
      [{ id: 3, body: 'past }{ the first page', created_at: 't3' }],
    ]
    const { runner, calls } = fakeGh({
      restResponses: [ok(pages.map((page) => JSON.stringify(page)).join(''))],
    })
    const rows = [
      { id: '1', createdAt: 't1', body: 'a][' },
      { id: 'x2', createdAt: '', body: '' },
      { id: '3', createdAt: 't3', body: 'past }{ the first page' },
    ]
    expect(unwrap(new GithubCodeHost('/repo', { runner }).listComments(42))).toEqual(rows)
    expect(calls.at(-1)).toEqual([
      'api',
      '--paginate',
      'repos/octo-org/hello-world/issues/42/comments?per_page=100',
    ])
    // As newer gh prints the same pages: spliced into one array.
    expect(unwrap(read(JSON.stringify(pages.flat())))).toEqual(rows)
    // Newer gh with an empty first page.
    expect(unwrap(read('[,{"id":9}]'))).toEqual([{ id: '9', createdAt: '', body: '' }])
  })

  test.each(['{"message":"x"}', '[{"id":1}]{"message":"x"}', '[{"id":1}][', ''])(
    'an answer that is not pages of arrays is unreadable: %j',
    (stdout) => {
      expect(read(stdout)).toMatchObject({
        ok: false,
        error: { kind: 'unreadable', host: 'github' },
      })
    },
  )
})

describe('GithubCodeHost.createPr', () => {
  test('opens the PR and returns the number taken from its URL', () => {
    const { runner, github } = fakeGh({})
    const out = new GithubCodeHost('/repo', { runner }).createPr({
      head: 'task/T-1',
      base: 'main',
      title: 't',
      body: 'b',
      draft: true,
    })
    const [created] = github.prs()
    expect(out).toEqual({ number: created!.number, url: created!.url })
    expect(callFor(github, 'PullRequestCreate').variables).toMatchObject({
      head: 'task/T-1',
      base: 'main',
      title: 't',
      body: 'b',
      draft: true,
    })
  })

  test('throws when GitHub answers a URL that names no PR', () => {
    const { runner } = fakeGh({
      instead: {
        PullRequestCreate: ok(
          JSON.stringify({
            data: { createPullRequest: { pullRequest: { url: 'https://github.com/o/r' } } },
          }),
        ),
      },
    })
    expect(() =>
      new GithubCodeHost('/repo', { runner }).createPr({
        head: 'task/T-1',
        base: 'main',
        title: 't',
        body: 'b',
      }),
    ).toThrow(/naming no PR/)
  })

  test('throws when gh fails', () => {
    const runner: CommandRunner = { run: () => fail('no commits between main and task/T-1') }
    expect(() =>
      new GithubCodeHost('/repo', { runner }).createPr({
        head: 'task/T-1',
        base: 'main',
        title: 't',
        body: 'b',
      }),
    ).toThrow()
  })
})
