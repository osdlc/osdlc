/**
 * Methods and exports the other suites do not reach: `at`, `raw`,
 * `rawChecked`, `ownerRepo`, `prSetDraft`, `defaultRunnerFactory`,
 * `openPrsForBranch`, `PR_REF_FIELDS`, and the `AsyncGh` forms of the verbs
 * that only `Gh` had tests for.
 *
 * Offline: both clients run on fake runners that record each call.
 */

import { FailureError } from '@osdlc/result'
import { describe, expect, test } from 'vitest'

import {
  AsyncGh,
  type GhFailure,
  Gh,
  PR_REF_FIELDS,
  defaultRunnerFactory,
  issueCommentEdit,
  openPrsForBranch,
  parsePullRequest,
  prReviewThreads,
  type AsyncCommandRunner,
  type CommandResult,
  type CommandRunner,
} from '../src/index.ts'
import { labelRow, prRow, type FakeGitHubData } from '../src/testing.ts'
import { apiCalls, client, documentOf, operations } from './github.ts'

interface Call {
  argv: string[]
  cwd: string | undefined
  timeoutMs: number | undefined
}

/** A `Gh` and an `AsyncGh` on fake runners that replay `results` (the last one repeats). */
function clients(results: CommandResult[], repo?: string) {
  const ghCalls: Call[] = []
  const aghCalls: Call[] = []
  let ghNext = 0
  let aghNext = 0
  const pick = (i: number) => results[Math.min(i, results.length - 1)]!
  const syncRunner: CommandRunner = {
    run(argv, opts) {
      ghCalls.push({ argv: [...argv], cwd: opts?.cwd, timeoutMs: opts?.timeoutMs })
      return pick(ghNext++)
    },
  }
  const asyncRunner: AsyncCommandRunner = {
    async run(argv, opts) {
      aghCalls.push({ argv: [...argv], cwd: opts?.cwd, timeoutMs: opts?.timeoutMs })
      return pick(aghNext++)
    },
  }
  return {
    gh: new Gh('/repo', { runner: syncRunner, repo }),
    agh: new AsyncGh('/repo', { runner: asyncRunner, repo }),
    ghCalls,
    aghCalls,
  }
}

const ok = (stdout = ''): CommandResult => ({ exitCode: 0, stdout, stderr: '' })
const json = (body: unknown): CommandResult => ok(JSON.stringify(body))
/** What a client in a clone runs first to learn its repository, and gh's answer. */
const LOOKUP = ['repo', 'view', '--json', 'nameWithOwner,url']
const CLONE = json({ nameWithOwner: 'acme/widgets', url: 'https://github.com/acme/widgets' })
const FAIL: CommandResult = { exitCode: 1, stdout: '', stderr: 'boom' }

describe('at', () => {
  test('roots the same client at another directory and keeps the runner', async () => {
    const f = clients([ok()])
    expect(f.gh.at('/other')).toBeInstanceOf(Gh)
    expect(f.agh.at('/other')).toBeInstanceOf(AsyncGh)
    expect(f.gh.at('/other').cwd).toBe('/other')
    expect(f.agh.at('/other').cwd).toBe('/other')
    expect(f.gh.cwd).toBe('/repo')

    f.gh.at('/other').raw(['x'])
    await f.agh.at('/other').raw(['x'])
    expect(f.ghCalls[0]!.cwd).toBe('/other')
    expect(f.aghCalls[0]!.cwd).toBe('/other')
  })
})

describe('raw and rawChecked', () => {
  test('raw hands back a failed result and passes cwd and timeoutMs through', async () => {
    const f = clients([FAIL])
    expect(f.gh.raw(['api', 'x'], { timeoutMs: 50 })).toMatchObject({ exitCode: 1 })
    expect(await f.agh.raw(['api', 'x'], { timeoutMs: 50 })).toMatchObject({ exitCode: 1 })
    const expected = [{ argv: ['api', 'x'], cwd: '/repo', timeoutMs: 50 }]
    expect(f.ghCalls).toEqual(expected)
    expect(f.aghCalls).toEqual(expected)
  })

  test('rawChecked returns a success and throws the classified failure, with argv, on a failure', async () => {
    const good = clients([ok('fine')])
    expect(good.gh.rawChecked(['x']).stdout).toBe('fine')
    expect((await good.agh.rawChecked(['x'])).stdout).toBe('fine')

    const bad = clients([FAIL])
    expect(() => bad.gh.rawChecked(['x', 'y'])).toThrow(FailureError)
    const err = await bad.agh.rawChecked(['x', 'y']).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(FailureError)
    expect((err as FailureError<GhFailure>).failure.argv).toEqual(['x', 'y'])
  })
})

describe('ownerRepo', () => {
  test('parses the URL it is given, and never runs gh', () => {
    const f = clients([ok()])
    for (const c of [f.gh, f.agh]) {
      expect(c.ownerRepo('git@github.com:acme/widgets.git')).toEqual({
        owner: 'acme',
        repo: 'widgets',
      })
      expect(c.ownerRepo('not a url')).toBeNull()
      expect(c.ownerRepo(null)).toBeNull()
    }
    expect(f.ghCalls).toEqual([])
    expect(f.aghCalls).toEqual([])
  })
})

describe('prSetDraft', () => {
  test.each([
    ['to a draft', true, false, 'convertPullRequestToDraft'],
    ['to ready for review', false, true, 'markPullRequestReadyForReview'],
  ] as const)('%s sends its mutation, on both clients', async (_name, draft, from, mutation) => {
    for (const make of [
      (f: ReturnType<typeof client>) => f.gh.prSetDraft(7, draft),
      (f: ReturnType<typeof client>) => f.agh.prSetDraft(7, draft),
    ]) {
      const f = client({ prs: [prRow({ number: 7, isDraft: from })] })
      await make(f)
      expect(operations(f.github)).toEqual(['PullRequestForChange', 'PullRequestDraft'])
      expect(documentOf(f.github.writes()[0])).toContain(`{${mutation}(input:{pullRequestId:$id})`)
      expect(f.github.prs()[0]?.isDraft).toBe(draft)
    }
  })

  test('a PR already in that state is left as it is', async () => {
    const f = client({ prs: [prRow({ number: 7, isDraft: true })] })
    f.gh.prSetDraft(7, true)
    await f.agh.prSetDraft(7, true)
    expect(f.github.writes()).toEqual([])
  })

  test("a closed PR throws gh's message, and sends no mutation", async () => {
    const f = client({ prs: [prRow({ number: 7, state: 'CLOSED' })] })
    const message = /Pull request octo-org\/hello-world#7 is closed/
    expect(() => f.gh.prSetDraft(7, true)).toThrow(message)
    await expect(f.agh.prSetDraft(7, false)).rejects.toThrow(message)
    expect(f.github.writes()).toEqual([])
  })

  test('throws when gh fails', async () => {
    const f = clients([FAIL])
    expect(() => f.gh.prSetDraft(7, true)).toThrow(FailureError)
    await expect(f.agh.prSetDraft(7, true)).rejects.toBeInstanceOf(FailureError)
  })
})

describe('defaultRunnerFactory', () => {
  test('makes a real runner; a binary that does not exist is a result, not a throw', () => {
    const runner = defaultRunnerFactory('typed-gh-no-such-binary')
    const result = runner.run(['--version'], { cwd: process.cwd() })
    expect(result.exitCode).not.toBe(0)
  })

  test('its runner can drive a Gh client', () => {
    const runner = defaultRunnerFactory('typed-gh-no-such-binary')
    const gh = new Gh(process.cwd(), { runner })
    expect(gh.installed()).toBe(false)
    expect(gh.soft.prList()).toBeNull()
    expect(gh.try.prList()).toMatchObject({ ok: false, error: { kind: 'not-installed' } })
  })
})

describe('openPrsForBranch and PR_REF_FIELDS', () => {
  test('PR_REF_FIELDS is the cheap identity set', () => {
    expect([...PR_REF_FIELDS]).toEqual(['number', 'state', 'headRefName', 'url'])
  })

  test('openPrsForBranch filters on the exact head with the identity fields and a small limit', () => {
    const f = client({
      prs: [
        prRow({ number: 3, headRefName: 'feature/foo' }),
        prRow({ number: 4, headRefName: 'feature/foo', state: 'CLOSED' }),
      ],
    })
    expect(f.gh.openPrFor('feature/foo')?.number).toBe(3)
    f.gh.openPrFor('feature/foo', { limit: 20 })
    const [first, second] = apiCalls(f.github)
    expect(first?.variables).toMatchObject({ head: 'feature/foo', first: 6 })
    expect(second?.variables).toMatchObject({ first: 21 })
    expect(documentOf(first)).toContain('states:[OPEN]')
    expect(documentOf(first)).toContain(`nodes{${PR_REF_FIELDS.join(' ')}}`)
  })

  test('openPrsForBranch is a read, and throws when gh failed', () => {
    expect(openPrsForBranch('feature/foo').readOnly).toBe(true)
    expect(() => clients([FAIL]).gh.openPrFor('feature/foo')).toThrow(FailureError)
  })

  test('openPrFor asks for PR_REF_FIELDS unless told otherwise, on both clients', async () => {
    const f = client()
    f.gh.openPrFor('feature/foo')
    await f.agh.openPrFor('feature/foo', { fields: ['number', 'title'] })
    const [sync, async] = apiCalls(f.github)
    expect(documentOf(sync)).toContain(`nodes{${PR_REF_FIELDS.join(' ')}}`)
    expect(documentOf(async)).toContain('nodes{headRefName number title}')
  })
})

describe('AsyncGh forms agree with Gh', () => {
  const issue = { number: 7, title: 't', body: 'b', labels: [], state: 'OPEN' }
  const label = { name: 'bug', color: 'd73a4a', description: 'Something is wrong' }
  const threads = {
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            pageInfo: { hasNextPage: false },
            nodes: [
              { isResolved: false, isOutdated: false, comments: { nodes: [{ author: null }] } },
            ],
          },
        },
      },
    },
  }

  // Each row: method, how to call it, the replies gh gives, the argv of each
  // gh call, and the value both clients return.
  const TABLE: [string, (c: Gh | AsyncGh) => unknown, CommandResult[], string[][], unknown][] = [
    [
      'issueView',
      (c) => c.issueView(7),
      [json(issue)],
      [['issue', 'view', '7', '--json', 'number,title,body,labels,state']],
      issue,
    ],
    ['installed', (c) => c.installed(), [ok()], [['--version']], true],
    ['authenticated', (c) => c.authenticated(), [ok()], [['auth', 'status']], true],
    [
      'authStatus',
      (c) => c.authStatus(),
      [ok('Logged in\n')],
      [['auth', 'status']],
      { ok: true, detail: 'Logged in' },
    ],
    ['ready', (c) => c.ready(), [ok()], [['--version'], ['auth', 'status']], true],
    [
      'prReviewThreads',
      (c) => c.prReviewThreads(5),
      [CLONE, json(threads)],
      [LOOKUP, prReviewThreads(5, { repo: 'acme/widgets' }).argv],
      [{ isResolved: false, isOutdated: false, lastCommentAuthor: null }],
    ],
    [
      'issueList',
      (c) => c.issueList({ label: 'bug' }),
      [json([issue])],
      [
        [
          'issue',
          'list',
          '--label',
          'bug',
          '--json',
          'number,title,body,labels,state',
          '--limit',
          '201',
        ],
      ],
      { rows: [issue], truncated: false },
    ],
    [
      'issueList with a limit',
      (c) => c.issueList({ limit: 20 }),
      [json([])],
      [['issue', 'list', '--json', 'number,title,body,labels,state', '--limit', '21']],
      { rows: [], truncated: false },
    ],
    [
      'issueCommentEdit',
      (c) => c.issueCommentEdit('4204154439', 'new text'),
      [CLONE, ok()],
      [
        LOOKUP,
        [
          'api',
          '-X',
          'PATCH',
          'repos/acme/widgets/issues/comments/4204154439',
          '-f',
          'body=new text',
        ],
      ],
      undefined,
    ],
    [
      'setIssueLabel',
      (c) => c.setIssueLabel(7, 'status:triage', 'status:define'),
      [ok()],
      [['issue', 'edit', '7', '--remove-label', 'status:triage', '--add-label', 'status:define']],
      undefined,
    ],
  ]

  test.each(TABLE)('%s', async (_name, call, replies, argvs, expected) => {
    const f = clients(replies)
    const fromSync = await call(f.gh)
    const fromAsync = await call(f.agh)
    expect(f.ghCalls.map((c) => c.argv)).toEqual(argvs)
    expect(f.aghCalls.map((c) => c.argv)).toEqual(argvs)
    expect(fromAsync).toEqual(expected)
    expect(fromSync).toEqual(expected)
  })

  // The calls through the API: each client on its own fake GitHub, which
  // must see the same calls and give the same answer.
  const API: [string, (c: Gh | AsyncGh) => unknown, FakeGitHubData, string[], unknown][] = [
    [
      'createPr',
      (c) => c.createPr({ head: 'h', base: 'main', title: 't', body: 'b', draft: true }),
      {},
      ['RepositoryId', 'PullRequestCreate'],
      'https://github.com/octo-org/hello-world/pull/1',
    ],
    [
      'prMerge',
      (c) => c.prMerge(7, { method: 'rebase', headSha: 'abc1234' }),
      { prs: [prRow({ number: 7, headRefOid: 'abc1234' })] },
      ['PullRequestForChange', 'PullRequestForChange', 'PullRequestMerge'],
      undefined,
    ],
    [
      'openPrFor',
      (c) => c.openPrFor('feature/foo', { limit: 2, fields: ['number', 'headRefName'] }),
      {
        prs: [
          prRow({ number: 4, headRefName: 'feature/foo-2' }),
          prRow({ number: 3, headRefName: 'feature/foo' }),
        ],
      },
      ['PullRequestList'],
      parsePullRequest({ number: 3, headRefName: 'feature/foo' }),
    ],
    [
      'openPrFor with undefined options',
      (c) => c.openPrFor('feature/foo', { limit: undefined, fields: undefined }),
      {},
      ['PullRequestList'],
      null,
    ],
    [
      'labelList',
      (c) => c.labelList(),
      { labels: [label] },
      ['LabelList'],
      { rows: [label], truncated: false },
    ],
    [
      'labelList with a limit',
      (c) => c.labelList({ limit: 50 }),
      {},
      ['LabelList'],
      { rows: [], truncated: false },
    ],
    [
      'createLabel',
      (c) => c.createLabel(label),
      {},
      ['POST repos/octo-org/hello-world/labels'],
      undefined,
    ],
    [
      'editLabel',
      (c) => c.editLabel('bug', { color: 'ffffff' }),
      { labels: [labelRow()] },
      ['PATCH repos/octo-org/hello-world/labels/bug'],
      undefined,
    ],
  ]

  test.each(API)('%s', async (_name, call, data, expectedOperations, expected) => {
    const sync = client(data)
    const async = client(data)
    const fromSync = await call(sync.gh)
    const fromAsync = await call(async.agh)
    expect(sync.github.calls).toEqual(async.github.calls)
    expect(operations(sync.github)).toEqual(expectedOperations)
    expect(fromAsync).toEqual(expected)
    expect(fromSync).toEqual(expected)
  })

  test('the same methods reject, or answer false/ok:false for a probe, when gh fails', async () => {
    const f = clients([FAIL])
    await expect(f.agh.issueView(7)).rejects.toBeInstanceOf(FailureError)
    expect(await f.agh.soft.issueView(7)).toBeNull()
    expect(await f.agh.installed()).toBe(false)
    expect(await f.agh.authenticated()).toBe(false)
    expect(await f.agh.authStatus()).toEqual({ ok: false, detail: 'boom' })
    expect(await f.agh.ready()).toBe(false)
    await expect(f.agh.prReviewThreads(5)).rejects.toBeInstanceOf(FailureError)
    expect(await f.agh.soft.prReviewThreads(5)).toBeNull()
    await expect(
      f.agh.createPr({ head: 'h', base: 'main', title: 't', body: 'b' }),
    ).rejects.toBeInstanceOf(FailureError)
    await expect(f.agh.prMerge(7, { method: 'squash', headSha: 'abc' })).rejects.toBeInstanceOf(
      FailureError,
    )
    await expect(f.agh.setIssueLabel(7, null, 'x')).rejects.toBeInstanceOf(FailureError)
  })
})

describe('issueCommentEdit takes only a numeric REST id', () => {
  const BAD = ['abc', '', 'IC_kwDOR8X4fM76lk5H', '12/../../pulls/1', '12?x=1', ' 12', '-1', '1.5']

  test.each(BAD)('the verb rejects %p', (id) => {
    expect(() => issueCommentEdit(id, 'b')).toThrow(RangeError)
  })

  test('Gh throws a RangeError before any gh call', () => {
    const f = clients([ok()])
    for (const id of BAD) expect(() => f.gh.issueCommentEdit(id, 'b')).toThrow(RangeError)
    expect(f.ghCalls).toEqual([])
  })

  test('AsyncGh returns a rejected Promise with the same RangeError, and does not throw', async () => {
    const f = clients([ok()])
    for (const id of BAD) {
      let result: Promise<void> | undefined
      expect(() => {
        result = f.agh.issueCommentEdit(id, 'b')
      }).not.toThrow()
      await expect(result!).rejects.toBeInstanceOf(RangeError)
    }
    expect(f.aghCalls).toEqual([])
  })

  test('a numeric id still builds the REST path, on both clients', async () => {
    const f = clients([ok()], 'acme/widgets')
    f.gh.issueCommentEdit('0042', 'b')
    await f.agh.issueCommentEdit('0042', 'b')
    const path = 'repos/acme/widgets/issues/comments/0042'
    expect(f.ghCalls[0]!.argv).toContain(path)
    expect(f.aghCalls[0]!.argv).toContain(path)
  })
})

describe('an error whose properties cannot be read', () => {
  const revoked = (): object => {
    const { proxy, revoke } = Proxy.revocable({}, {})
    revoke()
    return proxy
  }
  const getter = (): object => ({
    get failure() {
      throw new Error('cannot be read')
    },
  })

  /** What `run` throws, or rejects with, in a box: a revoked proxy cannot be awaited. */
  const thrown = async (run: () => unknown): Promise<unknown[]> => {
    try {
      await run()
    } catch (error) {
      return [error]
    }
    return []
  }

  test.each([
    ['a revoked proxy', revoked],
    ['a getter that throws', getter],
  ])('%s is rethrown as it is, in every call style', async (_name, make) => {
    const error = make()
    const run = () => {
      throw error
    }
    const gh = new Gh('/repo', { repo: 'o/r', runner: { run } })
    const agh = new AsyncGh('/repo', { repo: 'o/r', runner: { run: async () => run() } })
    for (const c of [gh, agh]) {
      for (const call of [
        () => c.prList(),
        () => c.try.prList(),
        () => c.soft.prList(),
        () => c.prDiff(1),
        () => c.try.prDiff(1),
      ]) {
        const [got] = await thrown(call)
        // Not `toBe`, which reads the error to print it.
        expect(got === error).toBe(true)
      }
    }
  })
})
