/**
 * Every list query returns `{ rows, truncated }`. The call asks for one row
 * more than `limit`, so a list cut short says so.
 */

import { describe, expect, test } from 'vitest'

import { issueList, type CommandResult } from '../src/index.ts'
import { labelRow, prRow, searchPrRow } from '../src/testing.ts'
import { apiCalls, client } from './github.ts'

const prs = (n: number) => Array.from({ length: n }, (_, i) => prRow({ number: i + 1 }))
const labels = (n: number) => Array.from({ length: n }, (_, i) => labelRow({ name: `l${i}` }))

const LISTS = [
  ['prList', (n: number) => client({ prs: prs(n) }), 'prList'],
  ['labelList', (n: number) => client({ labels: labels(n) }), 'labelList'],
] as const

describe('a list', () => {
  for (const [name, make, method] of LISTS) {
    test(`${name} asks for limit + 1 rows`, () => {
      const { gh, github } = make(0)
      gh[method]({ limit: 3 })
      expect(apiCalls(github)[0]?.variables['first']).toBe(4)
    })

    test(`${name} is truncated when the extra row comes back, and keeps limit rows`, () => {
      const result = make(4).gh[method]({ limit: 3 })
      expect(result.rows.length).toBe(3)
      expect(result.truncated).toBe(true)
    })

    test(`${name} is complete with exactly limit rows`, () => {
      expect(make(3).gh[method]({ limit: 3 }).truncated).toBe(false)
      expect(make(0).gh[method]({ limit: 3 })).toEqual({ rows: [], truncated: false })
    })

    test(`${name} reads 100 rows a page, past the first page`, () => {
      const { gh, github } = make(250)
      expect(gh[method]({ limit: 240 })).toMatchObject({ truncated: true })
      expect(gh[method]({ limit: 240 }).rows).toHaveLength(240)
      const pages = apiCalls(github).slice(0, 3)
      expect(pages.map((c) => [c.variables['first'], c.variables['after']])).toEqual([
        [100, undefined],
        [100, '100'],
        [41, '200'],
      ])
    })

    test(`${name} is null on the soft door when gh failed`, () => {
      const { gh } = client({}, () => FAIL)
      const failing = gh.withRepo('acme/other')
      expect(failing.soft[method]({ limit: 3 })).toBeNull()
    })

    test(`${name} throws RangeError for a limit that is not a positive integer`, () => {
      const { gh } = make(0)
      for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => gh[method]({ limit: bad })).toThrow(RangeError)
      }
    })
  }

  test('a head prefix with more matches than the limit is truncated', () => {
    const rows = [1, 2, 3].map((number) => prRow({ number, headRefName: 'x-long' }))
    const { gh } = client({ prs: rows })
    expect(gh.prList({ headPrefix: 'x-', limit: 2 }).truncated).toBe(true)
  })

  test("an exact head through search is filtered as it is read, so search's wider match cannot hide it", () => {
    // `head:fix` in search also matches `fix-a` and `fix-b`, which are newer.
    const rows = [
      prRow({ number: 3, headRefName: 'fix-a' }),
      prRow({ number: 2, headRefName: 'fix-b' }),
      prRow({ number: 1, headRefName: 'fix' }),
    ]
    const { gh, github } = client({ prs: rows })
    expect(gh.prList({ author: 'octocat', head: 'fix', limit: 1 })).toEqual({
      rows: [expect.objectContaining({ number: 1 })],
      truncated: false,
    })
    // A filtered read asks for full pages, not the one row still wanted.
    expect(apiCalls(github).at(-1)?.variables['first']).toBe(100)
  })

  test('a head prefix through search reads past rows that do not start with it', () => {
    const rows = [
      prRow({ number: 3, headRefName: 'xa' }),
      prRow({ number: 2, headRefName: 'xb' }),
      prRow({ number: 1, headRefName: 'x-1' }),
    ]
    const { gh } = client({ prs: rows })
    const result = gh.prList({ headPrefix: 'x-', limit: 1 })
    expect(result.rows.map((pr) => pr.number)).toEqual([1])
    expect(result.truncated).toBe(false)
  })
})

const FAIL: CommandResult = { exitCode: 1, stdout: '', stderr: 'boom' }

describe("a search stops at 1000 results, so 1000 rows may be GitHub search's cut", () => {
  test('prList with search: 1000 rows at a limit of 1000 or more is truncated', () => {
    const { gh } = client({ prs: prs(1000) })
    expect(gh.prList({ search: 'retries', limit: 1000 }).truncated).toBe(true)
    expect(gh.prList({ search: 'retries', limit: 5000 }).truncated).toBe(true)
    expect(client({ prs: prs(999) }).gh.prList({ search: 'retries', limit: 5000 }).truncated).toBe(
      false,
    )
  })

  test('prList without search lists past 1000, so 1000 rows at limit 1000 is complete', () => {
    const { gh } = client({ prs: prs(1000) })
    expect(gh.prList({ limit: 1000 }).truncated).toBe(false)
    // An empty search is no search: the list pages past 1000.
    expect(gh.prList({ search: '', limit: 1000 }).truncated).toBe(false)
  })

  test('prList with author goes through search too', () => {
    const { gh, github } = client({ prs: prs(1000) })
    expect(gh.prList({ author: 'octocat', limit: 1000 }).truncated).toBe(true)
    expect(apiCalls(github)[0]?.operation).toBe('PullRequestSearch')
    expect(apiCalls(github)[0]?.variables['q']).toBe(
      'author:octocat repo:octo-org/hello-world state:open type:pr',
    )
  })

  test('issueList with a label goes through search; without one it does not', () => {
    const rows = (n: number): CommandResult => ({
      exitCode: 0,
      stdout: JSON.stringify(Array.from({ length: n }, (_, i) => ({ number: i + 1 }))),
      stderr: '',
    })
    expect(issueList({ label: 'bug', limit: 1000 }).parse(rows(1000))?.truncated).toBe(true)
    expect(issueList({ limit: 1000 }).parse(rows(1000))?.truncated).toBe(false)
  })

  test('searchPrs asks for at most 1000, and 1000 hits is truncated', () => {
    const hits = (n: number) => Array.from({ length: n }, (_, i) => searchPrRow({ number: i + 1 }))
    const { gh, github } = client({ searchHits: hits(1200) })
    const result = gh.searchPrs('is:open', { limit: 5000 })
    expect(result.rows).toHaveLength(1000)
    expect(result.truncated).toBe(true)
    // Ten pages of 100: search answers no page past the thousandth hit.
    expect(apiCalls(github).map((c) => c.variables['page'])).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '10',
    ])
    expect(client({ searchHits: hits(999) }).gh.searchPrs('', { limit: 5000 }).truncated).toBe(
      false,
    )
    const small = client({ searchHits: hits(5) })
    small.gh.searchPrs('is:open', { limit: 30 })
    expect(apiCalls(small.github)[0]?.variables['per_page']).toBe('31')
  })
})
