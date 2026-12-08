/**
 * A verb is plain data: the argv to run, whether a failure should throw, and
 * a parser for the result. Nothing runs until you hand it to a runner, so you
 * can drive the same verbs with your own runner, sync or async.
 *
 * A call that runs gh more than once, to page through a list or to read a
 * pull request before changing it, is a `GhSteps`: a generator that yields
 * each verb and takes back its parsed answer. `isSteps` tells one from a
 * verb; `GhCall` is either. `runVerb` and `runVerbAsync` run both.
 */

import { expect, test } from 'vitest'

import {
  PR_FIELDS,
  PR_REF_FIELDS,
  api,
  authStatus,
  createLabel,
  createPr,
  createReview,
  editLabel,
  editPr,
  editPrBody,
  installed,
  isSteps,
  issueCommentEdit,
  issueList,
  issueView,
  labelList,
  openPrsForBranch,
  prBody,
  prComment,
  prDiff,
  prList,
  prMerge,
  prReviewThreads,
  prSetDraft,
  prUpdateBranch,
  prView,
  repoList,
  repoView,
  runVerbAsync,
  searchPrs,
  setIssueLabel,
  type AsyncCommandRunner,
  type CommandRunOptions,
  type GhCall,
  type GhSteps,
  type GhVerb,
  type IssueRow,
  type ListResult,
  type PullRequest,
} from '@osdlc/typed-gh'
import { fakeGitHub, prRow } from '@osdlc/typed-gh/testing'

const options: CommandRunOptions = { cwd: '/repo', timeoutMs: 5_000 }

test('run a verb on your own async runner', async () => {
  const runner: AsyncCommandRunner = {
    run: async () => ({ exitCode: 0, stdout: '[{"number":7}]', stderr: '' }),
  }
  const verb: GhVerb<ListResult<IssueRow> | null> = issueList({ limit: 10 })

  const result = await runner.run(verb.argv, options)

  expect(verb.argv).toEqual([
    'issue',
    'list',
    '--json',
    'number,title,body,labels,state',
    '--limit',
    '11',
  ])
  expect(verb.parse(result)?.rows.map((issue) => issue.number)).toEqual([7])
})

test('drive a call of several runs yourself, or let runVerbAsync do it', async () => {
  const github = fakeGitHub({ prs: [prRow({ number: 7 })] })
  const call: GhSteps<ListResult<PullRequest>> = prList({ state: 'open', limit: 10 })
  expect(isSteps(call)).toBe(true)

  // Each step is a verb: run it, parse its result, and hand the value back.
  // This drops the verb's env, as calling `verb.parse` yourself always does.
  const steps = call.steps()
  let next = steps.next()
  while (next.done !== true) {
    const verb = next.value
    next = steps.next(verb.parse(github.answer(verb.argv, verb.input)!))
  }
  expect(next.value.rows.map((pr) => pr.number)).toEqual([7])

  // runVerbAsync runs a verb or a GhSteps alike, with env, input and checks.
  const either: GhCall<ListResult<PullRequest>> = call
  const listed = await runVerbAsync(either, github.asyncRunner, options)
  expect(listed.rows.map((pr) => pr.number)).toEqual([7])
})

test('queries are unchecked and mutations are checked', () => {
  // For a checked verb, your runner should treat a non-zero exit as a failure.
  const queries = [
    prBody(7),
    issueView(7),
    issueList({ label: 'bug', limit: 20 }),
    api('repos/{owner}/{repo}'),
    installed(),
    authStatus(),
    prReviewThreads(7),
  ]
  const mutations = [
    editPr(7, { title: 't' }),
    editPrBody(7, 'b'),
    prComment(7, 'c'),
    setIssueLabel(7, null, 'status:triage'),
    issueCommentEdit('4204154439', 'new text'),
    createReview(7, { commitId: 'abc1234', body: 'Looks fine.', comments: [] }),
    // A read, but checked. An empty diff is a value, and a failed call throws.
    prDiff(7),
  ]

  expect(queries.every((verb) => !verb.checked)).toBe(true)
  expect(mutations.every((verb) => verb.checked)).toBe(true)
})

test('a call of several runs says whether it only reads', () => {
  const reads: GhCall<unknown>[] = [
    prList(),
    prView(7),
    labelList({ limit: 50 }),
    openPrsForBranch('feature/foo'),
    repoView('acme/widgets'),
    repoList('acme'),
    searchPrs('is:open', { owner: 'acme' }),
  ]
  const writes: GhCall<unknown>[] = [
    createPr({ head: 'h', base: 'main', title: 't', body: 'b' }),
    prUpdateBranch(7),
    prSetDraft(7, false),
    prMerge(7, { method: 'squash', headSha: 'abc1234' }),
    createLabel({ name: 'bug', color: 'd73a4a', description: 'Something is wrong' }),
    editLabel('bug', { color: 'ffffff' }),
  ]

  expect(reads.every((call) => isSteps(call) && call.readOnly)).toBe(true)
  expect(writes.every((call) => isSteps(call) && !call.readOnly)).toBe(true)
})

test('the cheap field set identifies a pull request and nothing more', async () => {
  const github = fakeGitHub({ prs: [prRow({ number: 7, headRefName: 'feature/foo' })] })

  const found = await runVerbAsync(openPrsForBranch('feature/foo'), github.asyncRunner, options)

  expect(PR_REF_FIELDS.every((f) => PR_FIELDS.includes(f))).toBe(true)
  expect(found.rows[0]).toMatchObject({ number: 7, headRefName: 'feature/foo', title: '' })
})
