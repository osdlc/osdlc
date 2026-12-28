/**
 * Finding one pull request: `prView` by number, branch or URL, the exact
 * `head` filter on `prList`, `parsePrRef`, and `prFind` on both clients.
 */

import { describe, expect, test } from 'vitest'

import { Gh, parsePrRef, prList, prView, type CommandResult } from '../src/index.ts'
import { fakeGitHub, prRow, repoRow, type FakeGitHubData } from '../src/testing.ts'
import { apiCalls, client, documentOf, operations } from './github.ts'

const BROKEN: CommandResult = { exitCode: 1, stdout: '', stderr: 'boom' }
const broken = () => new Gh('/repo', { runner: { run: () => BROKEN } })

/** Pull requests of `octo-org/hello-world`, newest first. */
const pr = (number: number, state: 'OPEN' | 'CLOSED' | 'MERGED', head = 'feature/x') =>
  prRow({ number, state, headRefName: head })

describe('prView', () => {
  test('takes a number, a branch or a URL', () => {
    const { gh, github } = client({ prs: [pr(7, 'OPEN')] })
    expect(gh.prView(7, { fields: ['number'] })?.number).toBe(7)
    expect(gh.prView('#7', { fields: ['number'] })?.number).toBe(7)
    expect(gh.prView('feature/x', { fields: ['number'] })?.number).toBe(7)
    const url = 'https://github.com/octo-org/hello-world/pull/7'
    expect(gh.prView(url, { fields: ['number'] })?.number).toBe(7)
    expect(operations(github)).toEqual([
      'PullRequestByNumber',
      'PullRequestByNumber',
      'PullRequestForBranch',
      'PullRequestByNumber',
    ])
  })

  test('a URL names its own repository and host, so neither the target nor the clone is asked', () => {
    const { github } = client({ prs: [pr(7, 'OPEN')] })
    const gh = new Gh({ repo: 'acme/other', runner: github.runner })
    expect(gh.prView('github.com/octo-org/hello-world/pull/7')?.number).toBe(7)
    expect(github.calls).toHaveLength(1)
    expect(github.calls[0]?.variables).toMatchObject({ owner: 'octo-org', name: 'hello-world' })
    expect(github.calls[0]?.env?.['GH_HOST']).toBe('github.com')
    gh.prView('https://ghe.acme.com/octo-org/hello-world/pull/7')
    expect(github.calls[1]?.env?.['GH_HOST']).toBe('ghe.acme.com')
  })

  test('a ref that reads as a flag throws RangeError', () => {
    expect(() => prView('--web', ['number'])).toThrow(RangeError)
  })

  test('number is always asked for, once', () => {
    const { gh, github } = client({ prs: [pr(7, 'OPEN')] })
    gh.prView(7, { fields: ['title', 'number', 'title'] })
    gh.prView(7, { fields: ['title'] })
    const [a, b] = apiCalls(github)
    expect(documentOf(a)).toContain('{id title number}')
    expect(documentOf(b)).toContain('{id number title}')
  })

  test('a number GitHub has no PR for is null; a failure throws', () => {
    expect(client().gh.prView(7)).toBeNull()
    expect(() => broken().prView(7)).toThrow(/boom/)
  })

  test("a branch is its open PR first, else its newest closed or merged one, as gh's pr view picks", () => {
    const { gh } = client({ prs: [pr(9, 'MERGED'), pr(8, 'OPEN'), pr(4, 'CLOSED')] })
    expect(gh.prView('feature/x', { fields: ['number'] })?.number).toBe(8)
    const closed = client({ prs: [pr(9, 'MERGED'), pr(4, 'CLOSED')] })
    expect(closed.gh.prView('feature/x', { fields: ['number'] })?.number).toBe(9)
    expect(client().gh.prView('feature/x')).toBeNull()
  })

  test('the default branch names no closed or merged PR, only an open one', () => {
    const merged = client({ prs: [pr(9, 'MERGED', 'main')] })
    expect(merged.gh.prView('main')).toBeNull()
    const open = client({ prs: [pr(9, 'MERGED', 'main'), pr(8, 'OPEN', 'main')] })
    expect(open.gh.prView('main')?.number).toBe(8)
  })

  test("owner:branch is a fork's branch; a plain branch is not the fork's", () => {
    const fork = prRow({
      number: 5,
      headRefName: 'feature/x',
      isCrossRepository: true,
      headRepositoryOwner: { id: 'U_1', login: 'me' },
    })
    const { gh, github } = client({ prs: [fork] })
    expect(gh.prView('me:feature/x', { fields: ['number'] })?.number).toBe(5)
    expect(gh.prView('feature/x', { fields: ['number'] })).toBeNull()
    expect(apiCalls(github)[0]?.variables['head']).toBe('feature/x')
  })

  test('comments, reviews and checks past the first hundred are read a page at a time', () => {
    const real = fakeGitHub({ prs: [prRow({ number: 7 })] })
    const page = (n: number, after: boolean) => ({
      nodes: Array.from({ length: n }, (_, i) => ({
        id: `IC_${after ? 'b' : 'a'}${i}`,
        author: { __typename: 'User', login: 'u' },
        body: 'x',
        createdAt: '2024-01-01T00:00:00Z',
      })),
      pageInfo: { hasNextPage: !after, endCursor: after ? null : 'c1' },
    })
    const seen: Record<string, unknown>[] = []
    const gh = new Gh('/repo', {
      runner: {
        run(argv) {
          const answer = real.answer(argv)!
          const document = argv.find((a) => a.startsWith('query=')) ?? ''
          if (document.includes('PullRequestByNumber')) {
            const body = JSON.parse(answer.stdout) as {
              data: { repository: { pullRequest: Record<string, unknown> } }
            }
            body.data.repository.pullRequest['comments'] = page(100, false)
            return { exitCode: 0, stdout: JSON.stringify(body), stderr: '' }
          }
          if (document.includes('PullRequestMore')) {
            seen.push(
              Object.fromEntries(
                argv.filter((a) => /^(id|after)=/.test(a)).map((a) => a.split('=')),
              ),
            )
            return {
              exitCode: 0,
              stdout: JSON.stringify({ data: { node: { comments: page(3, true) } } }),
              stderr: '',
            }
          }
          return answer
        },
      },
    })
    const read = gh.prView(7, { fields: ['comments'] })
    expect(read?.comments).toHaveLength(103)
    expect(read?.comments.at(-1)?.id).toBe('IC_b2')
    expect(seen).toEqual([{ id: 'PR_7', after: 'c1' }])
  })
})

describe('prList with head', () => {
  test('sends an exact headRefName and asks for headRefName', () => {
    const { gh, github } = client()
    gh.prList({ head: 'task/foo', fields: ['number'] })
    const [list] = apiCalls(github)
    expect(list?.operation).toBe('PullRequestList')
    expect(list?.variables['head']).toBe('task/foo')
    expect(documentOf(list)).toContain('nodes{headRefName number}')
  })

  test('filters the rows again, so a prefix match never comes back', () => {
    const answer = {
      data: {
        repository: {
          pullRequests: {
            nodes: [
              { number: 1, headRefName: 'task/foo-2' },
              { number: 2, headRefName: 'task/foo' },
            ],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      },
    }
    const gh = new Gh({
      repo: 'o/r',
      runner: { run: () => ({ exitCode: 0, stdout: JSON.stringify(answer), stderr: '' }) },
    })
    expect(gh.prList({ head: 'task/foo' }).rows.map((r) => r.number)).toEqual([2])
  })

  test('headPrefix searches head:, asks for headRefName and keeps only the prefix', () => {
    const { gh, github } = client({
      prs: [
        pr(1, 'OPEN', 'task/foo'),
        // GitHub's head: match ignores case; git branch names do not.
        pr(2, 'OPEN', 'Task/foo'),
        pr(3, 'OPEN', 'task/bar'),
        pr(4, 'OPEN', 'main'),
      ],
    })
    const rows = gh.prList({ headPrefix: 'task/', fields: ['number'] })
    expect(rows.rows.map((r) => r.number)).toEqual([1, 3])
    const [search] = apiCalls(github)
    expect(search?.operation).toBe('PullRequestSearch')
    expect(search?.variables['q']).toBe('head:task/ repo:octo-org/hello-world state:open type:pr')
    expect(documentOf(search)).toContain('...on PullRequest{headRefName number}')
  })

  test("headPrefix composes with the caller's own search, grouped so an OR cannot escape", () => {
    const { gh, github } = client()
    gh.prList({ headPrefix: 'task/', search: 'label:bug is:draft' })
    gh.prList({ headPrefix: 'task/', search: 'label:a OR label:b' })
    gh.prList({ headPrefix: 'task/', search: ' ' })
    expect(apiCalls(github).map((c) => c.variables['q'])).toEqual([
      '( label:bug is:draft ) head:task/ repo:octo-org/hello-world state:open type:pr',
      '( label:a OR label:b ) head:task/ repo:octo-org/hello-world state:open type:pr',
      'head:task/ repo:octo-org/hello-world state:open type:pr',
    ])
  })

  test('headPrefix refuses head, an empty prefix and whitespace', () => {
    expect(() => prList({ head: 'task/foo', headPrefix: 'task/' })).toThrow(RangeError)
    expect(() => prList({ headPrefix: '' })).toThrow(RangeError)
    expect(() => prList({ headPrefix: 'task/ is:open' })).toThrow(RangeError)
    for (const bad of ['fix(ui)/', 'a"b', 'x)']) {
      expect(() => prList({ headPrefix: bad })).toThrow(RangeError)
    }
  })

  test('headPrefix goes through search, so 1000 rows read as truncated', () => {
    const prs = Array.from({ length: 1000 }, (_, i) => pr(i + 1, 'OPEN', 'task/x'))
    const { gh, github } = client({ prs })
    expect(gh.prList({ headPrefix: 'task/', limit: 999 }).truncated).toBe(true)
    expect(apiCalls(github).reduce((n, c) => n + Number(c.variables['first']), 0)).toBe(1000)
  })

  test('headPrefix refuses a limit search cannot honour', () => {
    expect(() => prList({ headPrefix: 'task/', limit: 1000 })).toThrow(RangeError)
  })

  test('headPrefix works through both clients', async () => {
    const data: FakeGitHubData = { prs: [pr(1, 'OPEN', 'task/a'), pr(2, 'OPEN', 'main')] }
    const { gh, agh } = client(data)
    expect(gh.prList({ headPrefix: 'task/' }).rows.map((r) => r.number)).toEqual([1])
    expect((await agh.prList({ headPrefix: 'task/' })).rows.map((r) => r.number)).toEqual([1])
  })

  test('without head, the rows are untouched', () => {
    expect(client({ prs: [pr(1, 'OPEN', 'a')] }).gh.prList().rows.length).toBe(1)
  })
})

describe('parsePrRef', () => {
  test('digits are a number, and keep the branch reading', () => {
    expect(parsePrRef(' 42 ')).toEqual({ kind: 'number', number: 42, repo: null, orBranch: '42' })
    expect(parsePrRef('#42')).toEqual({ kind: 'number', number: 42, repo: null, orBranch: null })
  })

  test('owner/name#n names the repo', () => {
    expect(parsePrRef('acme/widgets#7')).toEqual({
      kind: 'number',
      number: 7,
      repo: { owner: 'acme', repo: 'widgets' },
      orBranch: null,
    })
    expect(parsePrRef('acme/widgets.git#7')).toMatchObject({
      repo: { owner: 'acme', repo: 'widgets' },
    })
    expect(parsePrRef('acme/..#7')).toBeNull()
    expect(parsePrRef('-x/widgets#7')).toBeNull()
  })

  test('a URL, on any GitHub host', () => {
    expect(parsePrRef('https://ghe.acme.com/acme/widgets/pull/7')).toEqual({
      kind: 'url',
      url: 'https://ghe.acme.com/acme/widgets/pull/7',
      hostname: 'ghe.acme.com',
      owner: 'acme',
      repo: 'widgets',
      number: 7,
    })
  })

  test('a branch name git would accept', () => {
    for (const name of ['main', 'feature/login', 'release-1.2', '0', 'a/b.c']) {
      expect(parsePrRef(name)).toEqual({ kind: 'branch', name })
    }
  })

  test('not a PR reference', () => {
    for (const text of [
      '',
      '  ',
      '-x',
      '--web',
      'a b',
      'a..b',
      'a~1',
      'a^',
      'a:b',
      'a?',
      'a*',
      'a[1]',
      'a\\b',
      '/a',
      'a/',
      'a.',
      'a//b',
      '.a',
      'a/.b',
      'a.lock',
      'a@{1}',
      '@',
      'acme/widgets#0',
    ]) {
      expect(parsePrRef(text)).toBeNull()
    }
  })
})

describe('prFind', () => {
  test('a scheme-less URL is a prView of the https:// URL', async () => {
    const { gh, agh, github } = client({ prs: [pr(7, 'OPEN')] })
    expect(gh.prFind('github.com/octo-org/hello-world/pull/7')?.number).toBe(7)
    expect((await agh.prFind('github.com/octo-org/hello-world/pull/7'))?.number).toBe(7)
    expect(github.calls.map((c) => [c.operation, c.env?.['GH_HOST']])).toEqual([
      ['PullRequestByNumber', 'github.com'],
      ['PullRequestByNumber', 'github.com'],
    ])
  })

  test('a number is one prView call', async () => {
    const { gh, agh, github } = client({ prs: [pr(7, 'OPEN')] })
    expect(gh.prFind('#7')?.number).toBe(7)
    expect((await agh.prFind('#7'))?.number).toBe(7)
    expect(operations(github)).toEqual(['PullRequestByNumber', 'PullRequestByNumber'])
    expect(apiCalls(github)[0]?.variables['number']).toBe(7)
  })

  test('owner/name#n asks that repo, keeping the client host', () => {
    const { github } = client({
      repo: repoRow({ nameWithOwner: 'acme/widgets' }),
      prs: [pr(7, 'OPEN')],
    })
    const gh = new Gh('/repo', { runner: github.runner, hostname: 'ghe.acme.com' })
    expect(gh.prFind('acme/widgets#7')?.number).toBe(7)
    expect(github.calls).toHaveLength(1)
    expect(github.calls[0]?.variables).toMatchObject({ owner: 'acme', name: 'widgets' })
    expect(github.calls[0]?.env?.['GH_HOST']).toBe('ghe.acme.com')
  })

  test('digits with no such PR are tried as a branch', async () => {
    const { gh, agh, github } = client({ prs: [pr(3, 'OPEN', '42')] })
    expect(gh.prFind('42')?.number).toBe(3)
    expect((await agh.prFind('42'))?.number).toBe(3)
    expect(operations(github)).toEqual([
      'PullRequestByNumber',
      'PullRequestList',
      'PullRequestByNumber',
      'PullRequestList',
    ])
  })

  test('#digits are only ever a number', () => {
    const { gh, github } = client()
    expect(gh.prFind('#42')).toBeNull()
    expect(operations(github)).toEqual(['PullRequestByNumber'])
  })

  test('a branch prefers its open PR', async () => {
    const { gh, agh } = client({ prs: [pr(9, 'MERGED'), pr(8, 'OPEN')] })
    expect(gh.prFind('feature/x')?.number).toBe(8)
    expect((await agh.prFind('feature/x'))?.number).toBe(8)
  })

  test('a branch with no open PR gives its newest closed or merged one', () => {
    const { gh, github } = client({ prs: [pr(9, 'MERGED'), pr(4, 'CLOSED')] })
    expect(gh.prFind('feature/x')?.number).toBe(9)
    const [list] = apiCalls(github)
    expect(documentOf(list)).toContain('states:[OPEN,CLOSED,MERGED]')
    expect(list?.variables['head']).toBe('feature/x')
  })

  test('an open PR older than the newest twenty of its branch is still found', async () => {
    const newer = Array.from({ length: 25 }, (_, i) => pr(100 - i, 'MERGED', 'develop'))
    const { gh, agh, github } = client({ prs: [...newer, pr(3, 'OPEN', 'develop')] })
    expect(gh.prFind('develop')?.number).toBe(3)
    expect((await agh.prFind('develop'))?.number).toBe(3)
    expect(operations(github)).toHaveLength(4)

    const none = client({ prs: newer })
    expect(none.gh.prFind('develop')?.number).toBe(100)
    expect((await none.agh.prFind('develop'))?.number).toBe(100)
    expect(operations(none.github)).toHaveLength(4)
  })

  test('a branch lookup asks for the fields it reads', () => {
    const { gh, github } = client()
    gh.prFind('feature/x', { fields: ['title'] })
    expect(documentOf(apiCalls(github)[0])).toContain('nodes{number state headRefName title}')
  })

  test('null when nothing matches or the input is not a reference; a failed gh throws, soft is null', async () => {
    expect(client().gh.prFind('feature/x')).toBeNull()
    expect(() => broken().prFind('feature/x')).toThrow()
    expect(broken().soft.prFind('feature/x')).toBeNull()
    const { gh, agh, github } = client()
    expect(gh.prFind('not a ref')).toBeNull()
    expect(await agh.prFind('not a ref')).toBeNull()
    expect(github.calls).toEqual([])
  })
})
