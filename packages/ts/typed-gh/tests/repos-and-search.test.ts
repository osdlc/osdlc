/**
 * `repoList`, `repoView` and `searchPrs`: the requests they send, how they
 * reach a host, and how their rows parse.
 */

import { describe, expect, test } from 'vitest'

import {
  AsyncGh,
  Gh,
  REPO_FIELDS,
  repoList,
  repoView,
  searchPrs,
  type CommandResult,
  type CommandRunOptions,
} from '../src/index.ts'
import { parsePrSearchHit, parseRepository } from '../src/parse.ts'
import { repoRow, searchPrRow } from '../src/testing.ts'
import { NO_COLOUR_ENV } from '../src/verbs.ts'
import { apiCalls, client, documentOf } from './github.ts'

const out = (body: unknown): CommandResult => ({
  exitCode: 0,
  stdout: JSON.stringify(body),
  stderr: '',
})

const ACME = [
  repoRow({ nameWithOwner: 'acme/a', visibility: 'PRIVATE' }),
  repoRow({ nameWithOwner: 'acme/b', isArchived: true }),
  repoRow({ nameWithOwner: 'acme/c', visibility: 'INTERNAL' }),
  repoRow({ nameWithOwner: 'other/d' }),
]

describe('repoList', () => {
  test('reads the repositories the owner owns, most recently pushed first, limit + 1', () => {
    const { gh, github } = client({ repos: ACME })
    expect(gh.repoList('acme').rows.map((r) => r.name)).toEqual(['a', 'b', 'c'])
    const [list] = apiCalls(github)
    expect(list?.operation).toBe('RepositoryList')
    expect(list?.variables).toEqual({ owner: 'acme', first: 100 })
    expect(documentOf(list)).toContain(
      'privacy:$privacy,ownerAffiliations:OWNER,orderBy:{field:PUSHED_AT,direction:DESC}',
    )
    expect(documentOf(list)).toContain(
      `nodes{${REPO_FIELDS.join(' ')}}`.replace('defaultBranchRef', 'defaultBranchRef{name}'),
    )
  })

  test('public and private narrow the list; archived and internal go through search', () => {
    const { gh, github } = client({ repos: ACME })
    expect(gh.repoList('acme', { visibility: 'private' }).rows.map((r) => r.name)).toEqual(['a'])
    expect(apiCalls(github)[0]?.variables['privacy']).toBe('PRIVATE')
    const archived = gh.repoList('acme', { archived: true, fields: ['url'] })
    expect(archived.rows.map((r) => r.name)).toEqual(['b'])
    expect(archived.rows[0]?.visibility).toBeNull()
    expect(gh.repoList('acme', { visibility: 'internal' }).rows.map((r) => r.name)).toEqual(['c'])
    const [, archivedSearch, internalSearch] = apiCalls(github)
    expect(archivedSearch?.operation).toBe('RepositoryListSearch')
    expect(archivedSearch?.variables['q']).toBe(
      'sort:updated-desc archived:true fork:true user:acme',
    )
    expect(documentOf(archivedSearch)).toContain('...on Repository{nameWithOwner url}')
    expect(internalSearch?.variables['q']).toBe('sort:updated-desc fork:true is:internal user:acme')
  })

  test('the host goes in GH_HOST, and the target repo is not used', () => {
    const { github } = client({ repos: ACME })
    const gh = new Gh({ repo: 'x/y', hostname: 'ghe.acme.com', runner: github.runner })
    gh.repoList('acme')
    expect(github.calls.map((c) => c.env?.['GH_HOST'])).toEqual(['ghe.acme.com'])
    expect(github.calls[0]?.variables['owner']).toBe('acme')
  })

  test('reports truncation, and an owner GitHub does not know has no repositories', () => {
    const { gh } = client({ repos: ACME })
    const result = gh.repoList('acme', { limit: 1 })
    expect(result.rows.map((r) => r.name)).toEqual(['a'])
    expect(result.truncated).toBe(true)
    expect(gh.repoList('nobody')).toEqual({ rows: [], truncated: false })
  })

  test("owner comes from nameWithOwner, in GitHub's casing, not as passed", () => {
    const { gh } = client({ repos: [repoRow({ nameWithOwner: 'acme/Widgets' })] })
    expect(gh.repoList('ACME').rows[0]).toMatchObject({ owner: 'acme', name: 'Widgets' })
  })

  test('an owner that reads as a flag, or a field Repository does not read, throws RangeError', () => {
    expect(() => repoList('--web')).toThrow(RangeError)
    expect(() => repoList('acme', { fields: ['stargazerCount'] })).toThrow(RangeError)
    expect(() => repoList('acme', { visibility: 'secret' as 'public' })).toThrow(RangeError)
  })
})

describe('repoView', () => {
  test('names the repo, the target repo, or asks gh which repository the clone is', () => {
    const { gh, github } = client({ repos: [repoRow({ nameWithOwner: 'acme/widgets' })] })
    expect(gh.repoView('acme/widgets')?.name).toBe('widgets')
    expect(gh.withRepo('acme/widgets').repoView()?.name).toBe('widgets')
    expect(gh.repoView()?.nameWithOwner).toBe('octo-org/hello-world')
    expect(
      github.calls.map((c) => [c.operation, c.variables['owner'], c.variables['name']]),
    ).toEqual([
      ['RepositoryInfo', 'acme', 'widgets'],
      ['RepositoryInfo', 'acme', 'widgets'],
      [undefined, undefined, undefined],
      ['RepositoryInfo', 'octo-org', 'hello-world'],
    ])
  })

  test('the host goes in GH_HOST', () => {
    const { github } = client({ repos: [repoRow({ nameWithOwner: 'acme/x' })] })
    const gh = new Gh({ repo: 'acme/x', hostname: 'h.io', runner: github.runner })
    expect(gh.repoView()?.name).toBe('x')
    expect(github.calls[0]?.env?.['GH_HOST']).toBe('h.io')
  })

  test('null when GitHub has no such repository; a failure throws', () => {
    const { gh } = client()
    expect(gh.repoView('acme/none')).toBeNull()
    const failing = new Gh({
      repo: 'acme/x',
      runner: { run: () => ({ exitCode: 1, stdout: '', stderr: 'boom' }) },
    })
    expect(() => failing.repoView()).toThrow(/boom/)
    const garbled = new Gh({
      repo: 'acme/x',
      runner: { run: () => ({ exitCode: 0, stdout: 'nope', stderr: '' }) },
    })
    expect(() => garbled.repoView()).toThrow(/could not be read/)
  })

  test('a repo that is not owner/name throws RangeError', () => {
    expect(() => repoView('widgets')).toThrow(RangeError)
  })
})

describe('searchPrs', () => {
  const HITS = [
    searchPrRow({ number: 1, title: 'fix the bug' }),
    searchPrRow({ number: 2, state: 'closed', closedAt: '2024-02-01T00:00:00Z' }),
    searchPrRow({
      number: 3,
      state: 'merged',
      closedAt: '2024-02-02T00:00:00Z',
      repository: { name: 'widgets', nameWithOwner: 'acme/widgets' },
    }),
  ]

  test("groups the query, then gh's qualifiers, through REST search", () => {
    const { gh, github } = client({ searchHits: HITS })
    gh.searchPrs('-label:bug', { owner: 'acme', state: 'open', limit: 10 })
    const [search] = apiCalls(github)
    expect(search?.operation).toBe('GET search/issues')
    expect(search?.variables).toEqual({
      q: '( -label:bug ) state:open type:pr user:acme',
      per_page: '11',
      page: '1',
    })
  })

  test('merged is is:merged; repo narrows; an empty query is left off', () => {
    const { gh, github } = client({ searchHits: HITS })
    const result = gh.searchPrs('', { repo: 'acme/widgets', state: 'merged' })
    expect(apiCalls(github)[0]?.variables['q']).toBe('is:merged repo:acme/widgets type:pr')
    expect(result.rows.map((h) => [h.number, h.state, h.closedAt])).toEqual([
      [3, 'MERGED', '2024-02-02T00:00:00Z'],
    ])
    gh.searchPrs('', { repo: ' acme/widgets.git\n' })
    expect(apiCalls(github)[1]?.variables['q']).toBe('repo:acme/widgets type:pr')
  })

  test('a hit reads the same as gh search prs prints it', () => {
    const { gh } = client({ searchHits: HITS })
    expect(gh.searchPrs('').rows).toEqual(HITS.map((h) => parsePrSearchHit(h)))
  })

  test('the host goes in GH_HOST; the target repo is not used', () => {
    const { github } = client({ searchHits: HITS })
    const gh = new Gh({ repo: 'acme/widgets', hostname: 'ghe.acme.com', runner: github.runner })
    gh.searchPrs('x')
    expect(github.calls[0]?.env?.['GH_HOST']).toBe('ghe.acme.com')
    expect(github.calls[0]?.variables['q']).toBe('( x ) type:pr')
  })

  test('bad owner, repo, limit or field throw RangeError', () => {
    expect(() => searchPrs('x', { owner: '-x' })).toThrow(RangeError)
    expect(() => searchPrs('x', { repo: 'nope' })).toThrow(RangeError)
    expect(() => searchPrs('x', { limit: 0 })).toThrow(RangeError)
    expect(() => searchPrs('x', { fields: ['body'] })).toThrow(RangeError)
  })
})

describe('parsers', () => {
  test('parseRepository fills every field it was not given', () => {
    expect(parseRepository({ nameWithOwner: 'acme/widgets' })).toEqual({
      nameWithOwner: 'acme/widgets',
      owner: 'acme',
      name: 'widgets',
      description: '',
      defaultBranch: null,
      visibility: null,
      isArchived: false,
      url: '',
    })
    for (const bad of [null, {}, { nameWithOwner: 'nope' }, { nameWithOwner: '/x' }]) {
      expect(parseRepository(bad)).toBeNull()
    }
  })

  test('parsePrSearchHit upper-cases state and reads the repository', () => {
    const hit = parsePrSearchHit({
      number: 7,
      state: 'open',
      author: { login: 'dependabot[bot]' },
      repository: { name: 'widgets', nameWithOwner: 'acme/widgets' },
    })
    expect(hit?.state).toBe('OPEN')
    expect(hit?.repository).toEqual({ owner: 'acme', repo: 'widgets' })
    expect(hit?.author).toEqual({ login: 'dependabot', isBot: true })
    expect(parsePrSearchHit({ number: 7 })?.repository).toBeNull()
    expect(parsePrSearchHit({ title: 'no number' })).toBeNull()
  })
})

describe('the clients pass the env through', () => {
  test('Gh and AsyncGh set GH_HOST on the child for a call through the API', async () => {
    const seen: Pick<CommandRunOptions, 'env'>[] = []
    const gh = new Gh('/repo', {
      hostname: 'ghe.acme.com',
      runner: {
        run(_argv, opts) {
          seen.push(opts)
          return out({ items: [] })
        },
      },
    })
    const agh = new AsyncGh('/repo', {
      hostname: 'ghe.acme.com',
      runner: {
        async run(_argv, opts) {
          seen.push(opts)
          return out({ data: { repositoryOwner: null } })
        },
      },
    })
    expect(gh.searchPrs('x')).toEqual({ rows: [], truncated: false })
    await agh.repoList('acme')
    await agh.soft.repoView('acme/widgets')
    expect(seen.map((o) => o.env)).toStrictEqual([
      { ...NO_COLOUR_ENV, GH_HOST: 'ghe.acme.com' },
      { ...NO_COLOUR_ENV, GH_HOST: 'ghe.acme.com' },
      { ...NO_COLOUR_ENV, GH_HOST: 'ghe.acme.com' },
    ])
  })
})
