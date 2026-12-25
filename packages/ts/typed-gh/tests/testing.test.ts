/**
 * `@osdlc/typed-gh/testing`: each builder's rows, default and overridden,
 * survive the real parser and read back as the expected value, and
 * `fakeGitHub` drives a `Gh` client end to end through a fake runner.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import {
  AsyncGh,
  Gh,
  issueList,
  issueView,
  openPrsForBranch,
  PR_FIELDS,
  parsePullRequest,
  runVerb,
} from '../src/index.ts'
import { parseCheckRun, parseLabels, parsePrSearchHit, parseRepository } from '../src/parse.ts'
import * as testing from '../src/testing.ts'
import {
  checkRunRow,
  commentRow,
  fakeGitHub,
  ghResult,
  issueRow,
  labelRow,
  prRow,
  repoRow,
  reviewRow,
  searchPrRow,
  statusContextRow,
} from '../src/testing.ts'

const SRC = join(import.meta.dirname, '..', 'src')

/** A `Gh` client on a fake GitHub holding `data`, for `octo-org/hello-world`. */
function fake(
  data: Parameters<typeof fakeGitHub>[0] = {},
  fallback?: Parameters<typeof fakeGitHub>[1],
) {
  const github = fakeGitHub(data, fallback)
  return { gh: new Gh('/repo', { runner: github.runner }), github }
}

describe('the testing entry point', () => {
  test('exports exactly the builders, ghResult and fakeGitHub', () => {
    expect(Object.keys(testing).sort()).toEqual(
      [
        'checkRunRow',
        'commentRow',
        'fakeGitHub',
        'ghResult',
        'issueRow',
        'labelRow',
        'prRow',
        'repoRow',
        'reviewRow',
        'searchPrRow',
        'statusContextRow',
      ].sort(),
    )
  })

  test('no other source file imports it, but the fake it exports', () => {
    const importers = (name: string) =>
      readdirSync(SRC)
        .filter((f) => f.endsWith('.ts') && f !== `${name}.ts`)
        .filter((f) =>
          new RegExp(`from '\\./${name}(\\.ts)?'`).test(readFileSync(join(SRC, f), 'utf8')),
        )
    // The fake reads only the row types.
    expect(importers('testing')).toEqual(['fake-github.ts'])
    expect(importers('fake-github')).toEqual(['testing.ts'])
  })
})

describe('ghResult', () => {
  test('is a successful run that printed the payload as JSON', () => {
    const result = ghResult([{ number: 1 }])
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toEqual([{ number: 1 }])
  })
})

describe('overrides', () => {
  test('replace a field whole, shallowly', () => {
    const row = prRow({ author: { login: 'hubot' } })
    expect(row.author).toEqual({ login: 'hubot' })
  })

  test('undefined leaves the field out, and the parser then drops the row', () => {
    const row = prRow({ number: undefined })
    expect('number' in row).toBe(false)
    expect(parsePullRequest(row)).toBeNull()
    expect(
      issueList().parse(ghResult([issueRow({ number: undefined }), issueRow({ number: 2 })])),
    ).toMatchObject({ rows: [{ number: 2 }] })
  })

  test('do not leak between calls', () => {
    prRow({ title: 'changed' })
    expect(prRow().title).not.toBe('changed')
  })

  test('a default nested object is new each call, so editing one row edits only it', () => {
    const row = prRow()
    row.author!.login = 'mutated'
    row.labels.push(labelRow())
    expect(prRow().author?.login).toBe('octocat')
    expect(prRow().labels).toEqual([])
    expect(searchPrRow().author?.login).toBe('octocat')
  })
})

describe('prRow', () => {
  test('the default parses as an open, mergeable PR with every field known', () => {
    const pr = parsePullRequest(prRow())
    expect(pr).toEqual({
      number: 1,
      state: 'OPEN',
      title: 'Add retries to the fetch loop',
      body: 'Retries a failed fetch three times before giving up.',
      url: 'https://github.com/octo-org/hello-world/pull/1',
      isDraft: false,
      baseRefName: 'main',
      headRefName: 'feature/add-retries',
      headRefOid: '6dcb09b5b57875f334f61aebed695e2e4193db5e',
      baseRefOid: '0f4ff658a1c3e5d7b9a2c4e6f8091a2b3c4d5e6f',
      isCrossRepository: false,
      headRepositoryOwner: null,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      reviewDecision: null,
      author: { login: 'octocat', isBot: false },
      labels: [],
      checks: [],
      comments: [],
      reviews: [],
      mergedAt: null,
      closedAt: null,
      createdAt: '2024-01-15T09:30:00Z',
      updatedAt: '2024-01-16T14:05:00Z',
    })
  })
  test('a fork PR names its head repository owner', () => {
    const pr = parsePullRequest(
      prRow({ isCrossRepository: true, headRepositoryOwner: { id: 'U_1', login: 'me' } }),
    )
    expect(pr?.headRepositoryOwner).toBe('me')
  })

  test('overrides parse through, nested rows included, and the url follows the number', () => {
    const pr = parsePullRequest(
      prRow({
        number: 42,
        title: 'Fix it',
        headRefName: 'fix/it',
        isDraft: true,
        mergeable: 'CONFLICTING',
        reviewDecision: 'CHANGES_REQUESTED',
        // gh prints a bot author this way.
        author: { is_bot: true, login: 'app/dependabot' },
        labels: [labelRow({ name: 'p1' })],
        comments: [commentRow({ body: 'why?' })],
        reviews: [reviewRow({ state: 'CHANGES_REQUESTED' })],
        statusCheckRollup: [checkRunRow({ conclusion: 'FAILURE' }), statusContextRow()],
      }),
    )
    expect(pr).toMatchObject({
      number: 42,
      title: 'Fix it',
      url: 'https://github.com/octo-org/hello-world/pull/42',
      headRefName: 'fix/it',
      isDraft: true,
      mergeable: 'CONFLICTING',
      reviewDecision: 'CHANGES_REQUESTED',
      // Only isBot: whether the login keeps `app/` is the parser's business (#484).
      author: { isBot: true },
      labels: [{ name: 'p1', color: 'd73a4a' }],
      comments: [{ id: 'IC_kwDOAbCdEf5xYz12', author: { login: 'octocat' }, body: 'why?' }],
      reviews: [{ id: 'PRR_kwDOAbCdEf5xYz34', state: 'CHANGES_REQUESTED' }],
    })
    expect(pr?.checks.map((c) => [c.name, c.verdict])).toEqual([
      ['test', 'failure'],
      ['ci/build', 'success'],
    ])
  })

  test('survives prList and prView through the fake, every field intact', () => {
    const row = prRow({
      number: 7,
      author: { is_bot: true, login: 'app/dependabot' },
      labels: [labelRow()],
      comments: [commentRow({ author: { login: 'renovate[bot]' } })],
      reviews: [reviewRow()],
      statusCheckRollup: [checkRunRow(), statusContextRow()],
      reviewDecision: 'APPROVED',
    })
    const { gh } = fake({ prs: [row, prRow({ number: 2 })] })
    expect(gh.prList({ state: 'all' }).rows).toHaveLength(2)
    const direct = parsePullRequest(row)
    const read = gh.prView(7)
    // A comment's author is a bot by its type, where gh's own export left
    // a bot comment author unmarked unless its login said so.
    expect(read).toEqual(direct)
    expect(read?.comments[0]?.author).toEqual({ login: 'renovate', isBot: true })
  })
})

describe('checkRunRow and statusContextRow', () => {
  test('defaults read as green checks', () => {
    expect(parseCheckRun(checkRunRow())).toEqual({
      name: 'test',
      status: 'COMPLETED',
      conclusion: 'SUCCESS',
      verdict: 'success',
      url: 'https://github.com/octo-org/hello-world/actions/runs/1/job/1',
    })
    expect(parseCheckRun(statusContextRow())).toEqual({
      name: 'ci/build',
      status: null,
      conclusion: null,
      verdict: 'success',
      url: 'https://ci.example.com/builds/1',
    })
  })

  test('overrides set the verdict', () => {
    expect(parseCheckRun(checkRunRow({ status: 'IN_PROGRESS', conclusion: '' }))?.verdict).toBe(
      'pending',
    )
    expect(parseCheckRun(statusContextRow({ context: 'lint', state: 'ERROR' }))).toMatchObject({
      name: 'lint',
      verdict: 'failure',
    })
  })
})

describe('issueRow', () => {
  test('the default parses through issueView and issueList', () => {
    const expected = {
      number: 1,
      title: 'Fetch gives up after one failure',
      body: 'A single network error ends the whole sync.',
      labels: [],
      state: 'OPEN',
    }
    expect(issueView(1).parse(ghResult(issueRow()))).toEqual(expected)
    expect(issueList().parse(ghResult([issueRow()]))).toEqual({
      rows: [expected],
      truncated: false,
    })
  })

  test('overrides parse through', () => {
    const issue = issueView(9).parse(
      ghResult(issueRow({ number: 9, state: 'CLOSED', labels: [labelRow({ name: 'wontfix' })] })),
    )
    expect(issue).toMatchObject({ number: 9, state: 'CLOSED', labels: [{ name: 'wontfix' }] })
  })
})

describe('labelRow', () => {
  test('the default is GitHub’s bug label', () => {
    expect(parseLabels([labelRow()])).toEqual([
      { name: 'bug', color: 'd73a4a', description: "Something isn't working" },
    ])
  })

  test('overrides parse through labelList', () => {
    const { gh } = fake({ labels: [labelRow(), labelRow({ name: 'p2', color: '0e8a16' })] })
    expect(gh.labelList().rows.map((l) => [l.name, l.color])).toEqual([
      ['bug', 'd73a4a'],
      ['p2', '0e8a16'],
    ])
  })
})

describe('repoRow', () => {
  test('the default parses as a public repository on main', () => {
    expect(parseRepository(repoRow())).toEqual({
      nameWithOwner: 'octo-org/hello-world',
      owner: 'octo-org',
      name: 'hello-world',
      description: 'My first repository on GitHub.',
      defaultBranch: 'main',
      visibility: 'PUBLIC',
      isArchived: false,
      url: 'https://github.com/octo-org/hello-world',
    })
  })

  test('overrides parse through repoView, and the url follows nameWithOwner', () => {
    const { gh } = fake({
      repos: [
        repoRow({
          nameWithOwner: 'acme/widgets',
          defaultBranchRef: null,
          visibility: 'PRIVATE',
          isArchived: true,
        }),
      ],
    })
    expect(gh.repoView('acme/widgets')).toMatchObject({
      owner: 'acme',
      name: 'widgets',
      defaultBranch: null,
      visibility: 'PRIVATE',
      isArchived: true,
      url: 'https://github.com/acme/widgets',
    })
  })
})

describe('searchPrRow', () => {
  test('the default parses as an open hit in octo-org/hello-world', () => {
    expect(parsePrSearchHit(searchPrRow())).toEqual({
      number: 1,
      title: 'Add retries to the fetch loop',
      state: 'OPEN',
      url: 'https://github.com/octo-org/hello-world/pull/1',
      isDraft: false,
      repository: { owner: 'octo-org', repo: 'hello-world' },
      author: { login: 'octocat', isBot: false },
      labels: [],
      createdAt: '2024-01-15T09:30:00Z',
      updatedAt: '2024-01-16T14:05:00Z',
      closedAt: null,
    })
  })

  test("gh's zero closedAt on an open hit reads as null; a real one is kept", () => {
    expect(searchPrRow().closedAt).toBe('0001-01-01T00:00:00Z')
    expect(parsePrSearchHit(searchPrRow())?.closedAt).toBeNull()
    const closed = searchPrRow({ state: 'closed', closedAt: '2024-02-01T10:00:00Z' })
    expect(parsePrSearchHit(closed)?.closedAt).toBe('2024-02-01T10:00:00Z')
  })

  test('overrides parse through searchPrs, and the url follows number and repository', () => {
    const { gh } = fake({
      searchHits: [
        searchPrRow({
          number: 5,
          state: 'merged',
          closedAt: '2024-02-01T10:00:00Z',
          repository: { name: 'widgets', nameWithOwner: 'acme/widgets' },
        }),
      ],
    })
    expect(gh.searchPrs('is:closed').rows[0]).toMatchObject({
      number: 5,
      state: 'MERGED',
      url: 'https://github.com/acme/widgets/pull/5',
      repository: { owner: 'acme', repo: 'widgets' },
    })
  })
})

describe('fakeGitHub drives a Gh client', () => {
  test('prList', () => {
    const { gh, github } = fake({ prs: [prRow({ number: 3 }), prRow({ number: 4 })] })
    expect(gh.prList().rows.map((pr) => pr.number)).toEqual([3, 4])
    expect(github.calls.map((c) => c.operation)).toEqual([
      // gh is asked which repository the clone is first.
      undefined,
      'PullRequestList',
    ])
  })

  test('repoList', () => {
    const { gh } = fake({
      repos: [repoRow({ nameWithOwner: 'acme/a' }), repoRow({ nameWithOwner: 'acme/b' })],
    })
    expect(gh.repoList('acme').rows.map((r) => r.name)).toEqual(['a', 'b'])
    expect(gh.repoList('nobody').rows).toEqual([])
  })

  test('openPrsForBranch and openPrFor keep only rows whose head is exactly the branch', () => {
    const { gh, github } = fake({
      prs: [
        prRow({ number: 1, headRefName: 'task/foo-2' }),
        prRow({ number: 2, headRefName: 'task/foo' }),
      ],
    })
    const found = runVerb(openPrsForBranch('task/foo'), github.runner, { cwd: '/repo' })
    expect(found.rows.map((pr) => pr.number)).toEqual([2])
    expect(gh.openPrFor('task/foo')?.number).toBe(2)
    expect(github.calls.at(-1)?.variables).toMatchObject({ head: 'task/foo' })
  })

  test('prView with checks, then issueList through the fallback, and labelList', () => {
    const { gh } = fake(
      {
        prs: [prRow({ number: 8, statusCheckRollup: [checkRunRow({ conclusion: 'FAILURE' })] })],
        labels: [labelRow()],
      },
      (argv) => (argv[0] === 'issue' ? ghResult([issueRow({ number: 11 })]) : undefined),
    )
    expect(gh.prView(8)?.checks[0]?.verdict).toBe('failure')
    expect(gh.issueList().rows[0]?.number).toBe(11)
    expect(gh.labelList().rows[0]?.name).toBe('bug')
  })

  test('a call it does not answer, with no fallback, fails and names the call', () => {
    const { gh } = fake()
    expect(() => gh.issueList()).toThrow(/no answer for gh issue list/)
  })

  test('a repository other than its own is not found, as GitHub says it', () => {
    const github = fakeGitHub()
    const gh = new Gh({ repo: 'acme/other', runner: github.runner })
    expect(gh.repoView()).toBeNull()
    expect(() => gh.prView(1)).toThrow(/no such pull request, issue or repository/)
    expect(() => gh.prList()).toThrow(/no such pull request, issue or repository/)
  })

  test('the clone is its repository, and calls carry the host the client names', () => {
    const github = fakeGitHub({ prs: [prRow({ number: 2 })] })
    const gh = new Gh('/repo', { runner: github.runner, hostname: 'ghe.example.com' })
    expect(gh.prView(2)?.number).toBe(2)
    expect(github.calls.map((c) => [c.operation, c.env?.['GH_HOST']])).toEqual([
      [undefined, undefined],
      ['PullRequestByNumber', 'github.com'],
    ])
  })

  test('writes change its copy of the rows, and are recorded', async () => {
    const row = prRow({ number: 5, isDraft: true, mergeStateStatus: 'BEHIND' })
    const github = fakeGitHub({ prs: [row], labels: [labelRow()] })
    const gh = new AsyncGh('/repo', { runner: github.asyncRunner })
    await gh.prSetDraft(5, false)
    await gh.prUpdateBranch(5)
    await gh.prMerge(5, { method: 'squash', headSha: row.headRefOid })
    await gh.createLabel({ name: 'bug', color: '#000000', description: '' })
    await gh.createLabel({ name: 'p1', color: 'ff0000', description: 'urgent' })
    const url = await gh.createPr({ head: 'b', base: 'main', title: 't', body: '' })
    expect(url).toBe('https://github.com/octo-org/hello-world/pull/6')
    expect(row.isDraft).toBe(true)
    expect(
      github.prs().map((pr) => [pr.number, pr.state, pr.isDraft, pr.mergeStateStatus]),
    ).toEqual([
      [6, 'OPEN', false, 'CLEAN'],
      [5, 'MERGED', false, 'CLEAN'],
    ])
    expect(github.labels().map((l) => [l.name, l.color])).toEqual([
      ['bug', '000000'],
      ['p1', 'ff0000'],
    ])
    expect(github.writes().map((c) => c.operation)).toEqual([
      'PullRequestDraft',
      'PullRequestUpdateBranch',
      'PullRequestMerge',
      'POST repos/octo-org/hello-world/labels',
      'PATCH repos/octo-org/hello-world/labels/bug',
      'POST repos/octo-org/hello-world/labels',
      'PullRequestCreate',
    ])
  })

  test("createPr's PR takes nothing from the rows that are there", () => {
    const github = fakeGitHub({
      prs: [
        prRow({
          number: 5,
          state: 'CLOSED',
          reviewDecision: 'APPROVED',
          mergeStateStatus: 'BEHIND',
          isCrossRepository: true,
          headRepositoryOwner: { id: 'x', login: 'forker' },
        }),
      ],
    })
    const gh = new Gh('/repo', { runner: github.runner })
    gh.createPr({ head: 'task/new', base: 'main', title: 't', body: '' })
    expect(gh.prView('task/new', { fields: PR_FIELDS })).toMatchObject({
      number: 6,
      reviewDecision: null,
      mergeStateStatus: 'CLEAN',
      isCrossRepository: false,
      headRepositoryOwner: 'octo-org',
      headRefOid: expect.stringMatching(/^[0-9a-f]{40}$/),
    })
    gh.createPr({ head: 'octo-org:task/own', base: 'main', title: 't', body: '' })
    expect(gh.prView('task/own', { fields: PR_FIELDS })).toMatchObject({ isCrossRepository: false })
    gh.createPr({ head: 'forker:task/fork', base: 'main', title: 't', body: '' })
    expect(gh.prView('forker:task/fork', { fields: PR_FIELDS })).toMatchObject({
      number: 8,
      headRefName: 'task/fork',
      isCrossRepository: true,
      headRepositoryOwner: 'forker',
    })
  })
})
