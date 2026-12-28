/**
 * Merge a pull request only if its head is still the commit you checked, and
 * check its review threads first. The branch is not deleted. That is up to
 * you. `prMerge` does what `gh pr merge --match-head-commit` does in gh's
 * current release, on every gh from 2.4.0.
 */

import { FailureError } from '@osdlc/result'
import { expect, test } from 'vitest'

import {
  Gh,
  type CommandResult,
  type CommandRunner,
  type PrMergeMethod,
  type ReviewThread,
} from '@osdlc/typed-gh'
import { fakeGitHub, prRow } from '@osdlc/typed-gh/testing'

/** A runner that records each call's argv and answers every call with `result`. */
function answering(result: CommandResult) {
  const calls: string[][] = []
  const runner: CommandRunner = {
    run(argv) {
      calls.push(argv)
      return result
    },
  }
  return { runner, calls }
}

test('merge, pinned to the head commit that was judged', () => {
  const github = fakeGitHub({ prs: [prRow({ number: 9, headRefOid: 'abc1234' })] })
  const method: PrMergeMethod = 'squash'

  new Gh('/repo', { runner: github.runner }).prMerge(9, { method, headSha: 'abc1234' })

  // GitHub merges only while the head is still the commit given.
  expect(github.writes().map((c) => [c.operation, c.variables])).toEqual([
    ['PullRequestMerge', { id: 'PR_9', method: 'SQUASH', head: 'abc1234' }],
  ])
  expect(github.prs()[0]?.state).toBe('MERGED')
})

test('GitHub refuses the merge when the head moved, and that throws', () => {
  const github = fakeGitHub({ prs: [prRow({ number: 9, headRefOid: 'def5678' })] })

  expect(() =>
    new Gh('/repo', { runner: github.runner }).prMerge(9, { method: 'merge', headSha: 'abc' }),
  ).toThrow(FailureError)
})

test("a PR the base branch's rules block is not sent to GitHub, as gh does", () => {
  const github = fakeGitHub({ prs: [prRow({ number: 9, mergeStateStatus: 'BLOCKED' })] })
  const gh = new Gh('/repo', { runner: github.runner })

  expect(() => gh.prMerge(9, { method: 'squash', headSha: 'abc' })).toThrow(
    'Pull request octo-org/hello-world#9 is not mergeable: the base branch policy prohibits the merge.',
  )
  expect(github.writes()).toEqual([])
})

test('a merge-queue repository gets the PR queued instead', () => {
  const github = fakeGitHub({
    prs: [prRow({ number: 9, headRefOid: 'abc1234', mergeStateStatus: 'BLOCKED' })],
    mergeQueue: ['octo-org/hello-world'],
  })

  new Gh('/repo', { runner: github.runner }).prMerge(9, { method: 'squash', headSha: 'abc1234' })

  expect(github.writes()[0]?.argv.at(-1)).toContain('enablePullRequestAutoMerge')
})

const threadsReply = JSON.stringify({
  data: {
    repository: {
      pullRequest: {
        reviewThreads: {
          pageInfo: { hasNextPage: false },
          nodes: [
            {
              isResolved: true,
              isOutdated: false,
              comments: { nodes: [{ author: { login: 'a' } }] },
            },
            {
              isResolved: false,
              isOutdated: false,
              comments: { nodes: [{ author: { login: 'b' } }] },
            },
          ],
        },
      },
    },
  },
})

test('read the review threads, and see which are still open', () => {
  const { runner } = answering({ exitCode: 0, stdout: threadsReply, stderr: '' })

  const threads: ReviewThread[] | null = new Gh({ runner, repo: 'acme/widgets' }).prReviewThreads(9)

  expect(threads?.filter((t) => !t.isResolved).map((t) => t.lastCommentAuthor)).toEqual(['b'])
})

test('threads that could not be read in full throw, which is not "no threads"', () => {
  const { runner } = answering({ exitCode: 1, stdout: '', stderr: 'boom' })

  const gh = new Gh({ runner, repo: 'acme/widgets' })

  expect(() => gh.prReviewThreads(9)).toThrow()
  expect(gh.soft.prReviewThreads(9)).toBeNull()
})
