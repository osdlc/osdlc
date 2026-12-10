/**
 * List an owner's repositories, read one, and search pull requests across
 * repositories. Each list says when its limit cut it short.
 */

import { expect, test } from 'vitest'

import {
  Gh,
  REPO_FIELDS,
  SEARCH_PR_FIELDS,
  type PrSearchHit,
  type RepoListOptions,
  type Repository,
  type RepositoryVisibility,
  type SearchPrsOptions,
} from '@osdlc/typed-gh'
import { fakeGitHub, repoRow, searchPrRow } from '@osdlc/typed-gh/testing'

test("list an owner's repositories, and see when the list was cut short", () => {
  const github = fakeGitHub({
    repos: [
      repoRow({ nameWithOwner: 'acme/widgets' }),
      repoRow({ nameWithOwner: 'acme/gadgets', defaultBranchRef: { name: 'trunk' } }),
      repoRow({ nameWithOwner: 'acme/old', isArchived: true, visibility: 'PRIVATE' }),
    ],
  })
  const gh = new Gh('/repo', { runner: github.runner })
  const opts: RepoListOptions = { limit: 1, archived: false }

  const result = gh.repoList('acme', opts)
  const first: Repository | undefined = result.rows[0]
  const visibility: RepositoryVisibility | null = first?.visibility ?? null

  expect(first?.defaultBranch).toBe('main')
  expect(visibility).toBe('PUBLIC')
  expect(result.truncated).toBe(true)
  // Archived or not is a search, as gh's `repo list --no-archived` makes it.
  expect(github.calls[0]?.variables['q']).toBe(
    'sort:updated-desc archived:false fork:true user:acme',
  )
  expect(gh.repoList('acme', { archived: true }).rows.map((r) => r.name)).toEqual(['old'])
})

test('read one repository by name, on an Enterprise host', () => {
  const github = fakeGitHub({ repos: [repoRow({ nameWithOwner: 'acme/widgets' })] })
  const gh = new Gh('/repo', { runner: github.runner, hostname: 'github.acme.com' })

  expect(gh.repoView('acme/widgets', { fields: REPO_FIELDS })?.name).toBe('widgets')
  // The host goes to gh as GH_HOST: `gh api` has no `--hostname` for a host
  // with a port, and other calls have no host flag at all.
  expect(github.calls[0]?.env?.['GH_HOST']).toBe('github.acme.com')
})

test('search pull requests across an organization', () => {
  const github = fakeGitHub({
    searchHits: [
      searchPrRow({
        number: 7,
        title: 'TICKET-123: fix the retry loop',
        state: 'merged',
        closedAt: '2024-02-01T10:00:00Z',
        repository: { name: 'widgets', nameWithOwner: 'acme/widgets' },
      }),
    ],
  })
  const gh = new Gh('/repo', { runner: github.runner })
  const opts: SearchPrsOptions = { owner: 'acme', state: 'merged', limit: 50 }

  const found: PrSearchHit[] = gh.searchPrs('TICKET-123', opts).rows

  expect(found[0]?.state).toBe('MERGED')
  expect(found[0]?.repository).toEqual({ owner: 'acme', repo: 'widgets' })
  expect(Object.keys(found[0] ?? {}).length).toBeGreaterThanOrEqual(SEARCH_PR_FIELDS.length)
  // The query is grouped, so an OR in it cannot escape the qualifiers.
  expect(github.calls[0]?.variables['q']).toBe('( TICKET-123 ) is:merged type:pr user:acme')
})
