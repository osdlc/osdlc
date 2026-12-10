/**
 * Work out which repository, pull request and branch you are talking about.
 * The helpers read text you give them, and none of them runs `gh`. A client
 * aimed at a repository sends every call there.
 */

import { expect, test } from 'vitest'

import {
  AsyncGh,
  Gh,
  ownerRepoSlug,
  parseOwnerRepo,
  parsePrUrl,
  parsePullRequest,
  pickPrForBranch,
  type AsyncGhOptions,
  type AsyncGhRepoOptions,
  type CommandRunner,
  type GhOptions,
  type GhRepoOptions,
  type GhTarget,
  type OwnerRepo,
  type PullRequestRef,
} from '@osdlc/typed-gh'
import { fakeGitHub, prRow, repoRow } from '@osdlc/typed-gh/testing'

test('owner and repo from any remote URL shape', () => {
  const gh = new Gh('/repo')

  const fromSsh: OwnerRepo | null = gh.ownerRepo('git@github.com:acme/widgets.git')
  const fromHttps = parseOwnerRepo('https://github.com/acme/widgets')

  expect(fromSsh).toEqual({ owner: 'acme', repo: 'widgets' })
  expect(fromHttps).toEqual(fromSsh)
  expect(ownerRepoSlug(fromSsh!)).toBe('acme/widgets')
  expect(gh.ownerRepo(null)).toBeNull()
  expect(parseOwnerRepo('not a url')).toBeNull()
})

test('owner, repo and number from a pull request URL', () => {
  const ref: PullRequestRef | null = parsePrUrl('https://github.com/acme/widgets/pull/9')

  expect(ref).toEqual({ hostname: 'github.com', owner: 'acme', repo: 'widgets', number: 9 })
  expect(parsePrUrl('https://github.acme.com/acme/widgets/pull/9')?.hostname).toBe(
    'github.acme.com',
  )
  expect(parsePrUrl('https://github.com/acme/widgets')).toBeNull()
})

test("pick the exact branch from gh's prefix search", () => {
  const rows = [
    parsePullRequest({ number: 1, headRefName: 'feature/foo-2' })!,
    parsePullRequest({ number: 2, headRefName: 'feature/foo' })!,
  ]

  expect(pickPrForBranch(rows, 'feature/foo')?.number).toBe(2)
  expect(pickPrForBranch(rows, 'feature/missing')).toBeNull()
  expect(pickPrForBranch(null, 'feature/foo')).toBeNull()

  // The ListResult from prList or openPrsForBranch passes straight in.
  expect(pickPrForBranch({ rows, truncated: false }, 'feature/foo')?.number).toBe(2)
})

test('a client aimed at a repository, with no clone', () => {
  const porcelain: string[][] = []
  const github = fakeGitHub(
    { repo: repoRow({ nameWithOwner: 'acme/widgets' }), prs: [prRow({ number: 9 })] },
    (argv) => {
      porcelain.push([...argv])
      return { exitCode: 0, stdout: '', stderr: '' }
    },
  )
  const target: GhTarget = { repo: 'acme/widgets', hostname: 'github.acme.com' }
  const options: GhOptions = { runner: github.runner, ...target }
  const gh = new Gh(process.cwd(), options)

  gh.prView(9, { fields: ['number'] })
  gh.withRepo('acme/gadgets').prBody(9)
  gh.api('repos/{owner}/{repo}/branches')
  gh.withHostname('github.example.com').prBody(9)

  // A call through GitHub's API names the repository in its request or path,
  // and the host as GH_HOST. One through gh's own commands names both in --repo.
  expect(github.calls[0]?.variables).toEqual({ owner: 'acme', name: 'widgets', number: 9 })
  expect(github.calls.map((c) => c.env?.['GH_HOST'])).toEqual([
    'github.acme.com',
    undefined,
    'github.acme.com',
    undefined,
  ])
  expect(porcelain).toEqual([
    ['pr', 'view', '9', '--repo', 'github.acme.com/acme/gadgets', '--json', 'body', '-q', '.body'],
    ['api', 'repos/acme/widgets/branches'],
    [
      'pr',
      'view',
      '9',
      '--repo',
      'github.example.com/acme/widgets',
      '--json',
      'body',
      '-q',
      '.body',
    ],
  ])
  expect(() => new Gh('/repo', { repo: 'not a slug' })).toThrow(RangeError)
})

test('a repository and no directory', () => {
  const calls: { argv: string[]; cwd: string }[] = []
  const github = fakeGitHub({ repo: repoRow({ nameWithOwner: 'acme/widgets' }) })
  const runner: CommandRunner = {
    run(argv, opts) {
      calls.push({ argv: [...argv], cwd: opts.cwd })
      return github.answer(argv) ?? { exitCode: 0, stdout: '[]', stderr: '' }
    },
  }
  // `repo` is required in this form. `new Gh({})` does not typecheck.
  const options: GhRepoOptions = { repo: 'acme/widgets', runner }
  const gh = new Gh(options)

  gh.prList({ limit: 5 })
  gh.at('/repo').issueList({ limit: 5 })

  expect(calls).toEqual([
    {
      argv: expect.arrayContaining(['api', 'graphql', 'owner=acme', 'name=widgets']),
      cwd: process.cwd(),
    },
    {
      argv: expect.arrayContaining(['issue', 'list', '--repo', 'acme/widgets']),
      cwd: '/repo',
    },
  ])
  expect(gh.cwd).toBe(process.cwd())

  const asyncOptions: AsyncGhRepoOptions = { repo: 'acme/widgets' }
  expect(new AsyncGh(asyncOptions).repo).toBe('acme/widgets')
})

test('the async client takes the same target', () => {
  const options: AsyncGhOptions = { repo: 'acme/widgets' }
  const gh = new AsyncGh(process.cwd(), options).withRepo('acme/gadgets')

  expect(gh.repo).toBe('acme/gadgets')
  expect(gh.hostname).toBeUndefined()
})

test('the same client, rooted at another directory', () => {
  const cwds: (string | undefined)[] = []
  const github = fakeGitHub()
  const runner: CommandRunner = {
    run(argv, opts) {
      cwds.push(opts.cwd)
      return github.answer(argv)!
    },
  }
  const gh = new Gh('/repo', { runner })

  gh.at('/other-checkout').prList()

  expect(gh.cwd).toBe('/repo')
  // gh is asked which repository that clone is, then GitHub for its PRs.
  expect(cwds).toEqual(['/other-checkout', '/other-checkout'])
})
