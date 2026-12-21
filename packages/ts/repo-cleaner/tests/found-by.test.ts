/**
 * How a local branch or worktree finds its pull request: by its name, by its
 * upstream's name, then by its tip commit. A canned `gh` over a real clone.
 */

import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Gh } from '@osdlc/typed-gh'
import { Git } from '@osdlc/typed-git'
import { makeOriginAndCheckout } from '@osdlc/typed-git/testing'

import { cannedGh, cannedGlab, git, type CannedPr } from './helpers.ts'
import { prFinder } from '../src/prs.ts'
import {
  githubProvider,
  gitlabProvider,
  type PrProvider,
  type ProviderStatus,
} from '../src/providers/index.ts'
import { restPr } from '../src/providers/github.ts'
import { sweep, type SweepOptions } from '../src/sweep.ts'
import type { PRInfo, RepoSweep, Row } from '../src/types.ts'

const HOOK_TIMEOUT_MS = 60_000

const GITHUB: ProviderStatus = {
  name: 'github',
  tool: 'gh',
  noun: 'PR',
  listing: 'gh pr list',
  host: 'github.com',
  project: 'acme/app',
  available: true,
  authenticated: true,
}

const GITLAB: ProviderStatus = {
  ...GITHUB,
  name: 'gitlab',
  tool: 'glab',
  noun: 'merge request',
  listing: 'glab api',
  host: 'gitlab.com',
}

function rowOf(rows: readonly Row[], kind: Row['kind'], name: string): Row | undefined {
  return rows.find((row) => row.kind === kind && row.name === name)
}

describe('finding a PR by upstream and by tip commit', () => {
  let parent: string
  let checkout: string
  let gh: ReturnType<typeof cannedGh>
  let swept: RepoSweep
  const tips: Record<string, string> = {}
  let worktree: string

  const options = (opts: SweepOptions = {}): SweepOptions => ({
    cwd: checkout,
    gh,
    // The remote is a local path, so name the provider: `auto` asks none.
    provider: 'github',
    remotes: [''],
    offline: true,
    ...opts,
  })

  beforeAll(() => {
    parent = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-found-by-')))
    const pair = makeOriginAndCheckout({ parent })
    const fx = pair.checkout
    checkout = fx.dir
    fx.commit('main: second', { 'main.txt': 'main\n' })
    git(['push', '-q', 'origin', 'main'], checkout)
    const other = makeOriginAndCheckout({ parent }).origin.dir
    git(['remote', 'add', 'other', other], checkout)

    const branch = (name: string): string => {
      git(['checkout', '-q', '-b', name, 'main'], checkout)
      const sha = fx.commit(`${name}: work`, { [`${name}.txt`]: `${name}\n` })
      git(['checkout', '-q', 'main'], checkout)
      tips[name] = sha
      return sha
    }
    // Pushed under another name; its PR's head is that name.
    branch('renamed')
    git(['push', '-q', '-u', 'origin', 'renamed:feature/x'], checkout)
    // The same, with the remote branch deleted since: `[gone]`.
    branch('gone')
    git(['push', '-q', '-u', 'origin', 'gone:feature/gone'], checkout)
    git(['push', '-q', 'origin', ':feature/gone'], checkout)
    git(['fetch', '-q', '--prune', 'origin'], checkout)
    // No upstream at all: only the tip commit finds its PR.
    branch('by-commit')
    branch('by-commit-open')
    // Its name has a PR, and so does its upstream: the name wins.
    branch('both')
    git(['push', '-q', '-u', 'origin', 'both:feature/both'], checkout)
    // Fork PRs, by each of the three ways.
    branch('fork-name')
    branch('fork-up')
    git(['push', '-q', '-u', 'origin', 'fork-up:feature/fork-up'], checkout)
    branch('fork-commit')
    // An upstream on a remote whose PRs were not listed.
    branch('elsewhere')
    git(['push', '-q', '-u', 'other', 'elsewhere:feature/elsewhere'], checkout)
    // Nothing finds a PR for it.
    branch('nothing')

    // A worktree whose HEAD is the head of a merged PR, found by commit.
    worktree = join(checkout, 'wt', 'by-commit')
    git(['worktree', 'add', '-q', '-b', 'wt-by-commit', worktree, 'main'], checkout)
    git(['commit', '-q', '--allow-empty', '-m', 'wt: work'], worktree)
    tips['wt-by-commit'] = git(['rev-parse', 'HEAD'], worktree)
    // A dirty worktree, which no PR could settle.
    const dirty = join(checkout, 'wt', 'dirty')
    git(['worktree', 'add', '-q', '-b', 'wt-dirty', dirty, 'main'], checkout)
    git(['commit', '-q', '--allow-empty', '-m', 'wt-dirty: work'], dirty)
    tips['wt-dirty'] = git(['rev-parse', 'HEAD'], dirty)
    writeFileSync(join(dirty, 'scratch.txt'), 'uncommitted\n', 'utf-8')

    const merged = (number: number, head: string, oid: string): CannedPr => ({
      number,
      state: 'MERGED',
      headRefName: head,
      headRefOid: oid,
    })
    gh = cannedGh(
      [
        merged(11, 'feature/x', tips['renamed']!),
        merged(12, 'feature/gone', tips['gone']!),
        { number: 13, state: 'OPEN', headRefName: 'both', headRefOid: tips['both']! },
        merged(14, 'feature/both', tips['both']!),
        { ...merged(15, 'fork-name', tips['fork-name']!), isCrossRepository: true },
        { ...merged(16, 'feature/fork-up', tips['fork-up']!), isCrossRepository: true },
        merged(17, 'feature/elsewhere', tips['elsewhere']!),
      ],
      {
        commits: {
          [tips['by-commit']!]: [merged(21, 'pr-21', tips['by-commit']!)],
          [tips['by-commit-open']!]: [
            merged(22, 'pr-22-old', 'f'.repeat(40)),
            {
              number: 23,
              state: 'OPEN',
              headRefName: 'pr-23',
              headRefOid: tips['by-commit-open']!,
            },
          ],
          [tips['fork-commit']!]: [
            { ...merged(24, 'fork-commit', tips['fork-commit']!), isCrossRepository: true },
          ],
          [tips['wt-by-commit']!]: [merged(25, 'pr-25', tips['wt-by-commit']!)],
        },
      },
    )
    swept = sweep([checkout], options()).repos[0]!
    expect(swept.error).toBeNull()
  }, HOOK_TIMEOUT_MS)

  afterAll(() => rmSync(parent, { recursive: true, force: true }), HOOK_TIMEOUT_MS)

  test("a branch pushed under another name finds the PR of its upstream's name", () => {
    const row = rowOf(swept.rows, 'branch', 'renamed')
    expect(row?.evidence.pr?.number).toBe(11)
    expect(row?.evidence.pr?.foundBy).toBe('upstream')
    expect(row?.verdict).toBe('delete')
    expect(row?.why).toBe('PR #11 merged')
    expect(row?.notes).toContain(
      "PR #11 was found by the branch's upstream `origin/feature/x`, not its own name.",
    )
  })

  test('an upstream whose remote branch is gone still finds it', () => {
    const tracked = git(['for-each-ref', '--format=%(upstream:track)', 'refs/heads/gone'], checkout)
    expect(tracked).toBe('[gone]')
    const row = rowOf(swept.rows, 'branch', 'gone')
    expect(row?.evidence.pr?.number).toBe(12)
    expect(row?.evidence.pr?.foundBy).toBe('upstream')
    expect(row?.verdict).toBe('delete')
  })

  test('a branch with no upstream finds a merged PR by its tip, and is deleted at an exact head', () => {
    const row = rowOf(swept.rows, 'branch', 'by-commit')
    expect(row?.evidence.pr?.number).toBe(21)
    expect(row?.evidence.pr?.foundBy).toBe('commit')
    expect(row?.evidence.pr?.proof).toBe('exact-head')
    expect(row?.verdict).toBe('delete')
    expect(row?.notes).toContain(
      `PR #21 was found by the tip commit ${tips['by-commit']}, not a branch name.`,
    )
  })

  test('a branch found by its tip with an open PR is kept', () => {
    const row = rowOf(swept.rows, 'branch', 'by-commit-open')
    // Open outranks merged among the PRs that hold the commit.
    expect(row?.evidence.pr?.number).toBe(23)
    expect(row?.evidence.pr?.foundBy).toBe('commit')
    expect(row?.verdict).toBe('keep')
    expect(row?.risks).toContain('confirm-open-pr')
  })

  test('the name is asked first', () => {
    const row = rowOf(swept.rows, 'branch', 'both')
    expect(row?.evidence.pr?.number).toBe(13)
    expect(row?.evidence.pr?.foundBy).toBe('name')
    expect(row?.verdict).toBe('keep')
    expect(row?.notes.join(' ')).not.toContain('was found by')
  })

  test('a fork PR is not used, by name, upstream or commit', () => {
    for (const name of ['fork-name', 'fork-up', 'fork-commit']) {
      const row = rowOf(swept.rows, 'branch', name)
      expect(row?.verdict, name).toBe('review')
      expect(row?.evidence.pr, name).toBeUndefined()
    }
  })

  test('an upstream on a remote whose PRs were not listed is not read', () => {
    const row = rowOf(swept.rows, 'branch', 'elsewhere')
    expect(row?.verdict).toBe('review')
    expect(row?.evidence.pr).toBeUndefined()
  })

  test('only rows a PR could settle and nothing else did are looked up by commit, each once', () => {
    const asked = gh.calls
      .map((argv) => argv.find((a) => a.includes('/commits/')))
      .filter((a): a is string => a !== undefined)
      .map((a) => /\/commits\/([0-9a-f]+)\//.exec(a)![1])
    const expected = [
      'by-commit',
      'by-commit-open',
      'fork-name',
      'fork-up',
      'fork-commit',
      'elsewhere',
      'nothing',
      'wt-by-commit',
    ].map((name) => tips[name])
    expect([...asked].sort()).toEqual([...expected].sort())
    expect(rowOf(swept.rows, 'branch', 'nothing')?.verdict).toBe('review')
    // A dirty worktree is left for review whatever its PR, so its HEAD is not asked about.
    expect(rowOf(swept.rows, 'worktree', join(checkout, 'wt', 'dirty'))?.verdict).toBe('review')
    expect(asked).not.toContain(tips['wt-dirty'])
    expect(swept.notes).toEqual([])
  })

  test('a worktree gets the same lookup', () => {
    const row = rowOf(swept.rows, 'worktree', worktree)
    expect(row?.evidence.pr?.number).toBe(25)
    expect(row?.evidence.pr?.foundBy).toBe('commit')
    expect(row?.verdict).toBe('delete')
    expect(row?.why).toBe('clean; PR #25 merged')
  })

  test('a branch sweep lists the upstream name on its own', () => {
    const one = sweep([checkout], options({ branch: 'renamed' })).repos[0]!
    const row = rowOf(one.rows, 'branch', 'renamed')
    expect(row?.evidence.pr?.foundBy).toBe('upstream')
    expect(row?.verdict).toBe('delete')
  })

  test('past the cap, the rest are not looked up, and the repository says so', () => {
    const capped = cannedGh([], {})
    const finder = prFinder({
      prs: new Map(),
      at: { root: checkout, provider: GITHUB },
      provider: githubProvider(new Gh(checkout, { runner: capped })),
      limit: 2,
    })
    for (const name of ['by-commit', 'by-commit-open', 'nothing', 'elsewhere']) {
      finder.byCommit(tips[name]!, name)
    }
    // A commit asked again costs nothing.
    finder.byCommit(tips['by-commit']!, 'by-commit')
    expect(capped.calls.filter((argv) => argv[0] === 'api')).toHaveLength(2)
    expect(finder.notes()).toEqual([
      '2 rows were not looked up by tip commit, so their PRs were looked up by branch name only: a repository gets at most 2 such lookups.',
    ])
  })

  test('a lookup that fails stops the rest, and the repository says so once', () => {
    const failing = cannedGh([], { commitError: 'API rate limit exceeded', commitStatus: 403 })
    const finder = prFinder({
      prs: new Map(),
      at: { root: checkout, provider: GITHUB },
      provider: githubProvider(new Gh(checkout, { runner: failing })),
    })
    expect(finder.byCommit(tips['by-commit']!, 'by-commit')).toBeUndefined()
    expect(finder.byCommit(tips['nothing']!, 'nothing')).toBeUndefined()
    expect(finder.byCommit(tips['elsewhere']!, 'elsewhere')).toBeUndefined()
    expect(failing.calls.filter((argv) => argv[0] === 'api')).toHaveLength(1)
    expect(finder.notes()).toEqual([
      'Looking up PRs by tip commit failed (API rate limit exceeded), so the sweep stopped asking: 2 rows were not looked up by tip commit, so their PRs were looked up by branch name only.',
    ])
  })

  test("a merged PR at the tip outranks an open one stacked on it, then the row's own head", () => {
    const tip = tips['nothing']!
    const open = (number: number, head: string): CannedPr => ({
      number,
      state: 'OPEN',
      headRefName: head,
      headRefOid: 'e'.repeat(40),
    })
    const stacked = cannedGh([], {
      commits: {
        [tip]: [
          open(31, 'stacked-on-it'),
          { number: 30, state: 'MERGED', headRefName: 'pr-30', headRefOid: tip },
          { number: 32, state: 'MERGED', headRefName: 'pr-32', headRefOid: 'd'.repeat(40) },
        ],
        [tips['elsewhere']!]: [open(41, 'other'), { ...open(40, 'nothing'), state: 'CLOSED' }],
      },
    })
    const finder = prFinder({
      prs: new Map(),
      at: { root: checkout, provider: GITHUB },
      provider: githubProvider(new Gh(checkout, { runner: stacked })),
    })
    expect(finder.byCommit(tip, 'nothing')?.pr.number).toBe(30)
    // No merged PR at the tip: one whose head is the row's branch, before a more live one.
    expect(finder.byCommit(tips['elsewhere']!, 'nothing')?.pr.number).toBe(40)
    expect(finder.byCommit(tips['elsewhere']!, '')?.pr.number).toBe(41)
  })

  test('a narrowed listing of an upstream that fails is a note, not a silent miss', () => {
    const failing = cannedGh([], { listError: 'HTTP 502' })
    const finder = prFinder({
      prs: new Map(),
      at: { root: checkout, provider: GITHUB },
      provider: githubProvider(new Gh(checkout, { runner: failing })),
      narrowed: 'renamed',
      remote: 'origin',
      git: new Git(checkout),
    })
    expect(finder.byBranch('renamed')).toBeUndefined()
    expect(finder.notes()).toEqual([
      'Looking up PRs whose head is `feature/x` failed (HTTP 502); the branch that tracks it is judged without them.',
    ])
    // After a failed main listing, the provider is not asked again.
    const after = cannedGh([])
    prFinder({
      prs: new Map(),
      at: { root: checkout, provider: { ...GITHUB, listError: 'HTTP 502' } },
      provider: githubProvider(new Gh(checkout, { runner: after })),
      narrowed: 'renamed',
      remote: 'origin',
      git: new Git(checkout),
    }).byBranch('renamed')
    expect(after.calls).toEqual([])
  })

  test('a provider whose listing failed, or without the lookup, is not asked', () => {
    const asked: string[] = []
    const provider: PrProvider = {
      name: 'github',
      words: GITHUB,
      probe: () => ({ available: true, authenticated: true }),
      listPrs: () => [],
      prsForCommit: (_root, _target, sha) => {
        asked.push(sha)
        return []
      },
    }
    const failed = { ...GITHUB, listError: 'boom' }
    prFinder({ prs: new Map(), at: { root: checkout, provider: failed }, provider }).byCommit(
      tips['nothing']!,
      'nothing',
    )
    const { prsForCommit: _, ...without } = provider
    prFinder({
      prs: new Map(),
      at: { root: checkout, provider: GITHUB },
      provider: without,
    }).byCommit(tips['nothing']!, 'nothing')
    expect(asked).toEqual([])
    const finder = prFinder({ prs: new Map(), at: { root: checkout, provider: GITHUB }, provider })
    expect(finder.namesOnly().byCommit(tips['nothing']!, 'nothing')).toBeUndefined()
    expect(asked).toEqual([])
  })
})

describe('the providers by commit', () => {
  const sha = 'a'.repeat(40)

  test('GitHub maps a REST pull request, and drops a fork PR', () => {
    const own = { full_name: 'acme/app' }
    const pr = {
      number: 7,
      state: 'closed',
      merged_at: '2020-01-02T00:00:00Z',
      title: 'Seven',
      html_url: 'https://github.com/acme/app/pull/7',
      head: { ref: 'feat', sha, repo: own },
      base: { ref: 'main', repo: { full_name: 'Acme/App' } },
    }
    expect(restPr(pr)).toEqual<PRInfo>({
      number: 7,
      state: 'MERGED',
      mergedAt: '2020-01-02T00:00:00Z',
      headRef: 'feat',
      headOid: sha,
      baseRef: 'main',
      title: 'Seven',
      url: 'https://github.com/acme/app/pull/7',
    })
    expect(restPr({ ...pr, merged_at: null, state: 'open' })?.state).toBe('OPEN')
    expect(restPr({ ...pr, merged_at: null })?.state).toBe('CLOSED')
    expect(restPr({ ...pr, head: { ...pr.head, repo: { full_name: 'someone/fork' } } })).toBeNull()
    // A fork that was deleted since.
    expect(restPr({ ...pr, head: { ...pr.head, repo: null } })).toBeNull()
    expect(restPr({ number: 'x' })).toBeNull()
  })

  test('GitHub asks for the commit on the judged repository; an unknown commit has none', () => {
    const gh = cannedGh([])
    const provider = githubProvider(new Gh('/', { runner: gh }))
    expect(provider.prsForCommit!('/', GITHUB, sha)).toEqual([])
    expect(gh.calls.at(-1)).toEqual([
      'api',
      '-i',
      `repos/acme/app/commits/${sha}/pulls?per_page=100`,
    ])
    expect(gh.hosts.at(-1)).toBe('github.com')
    // Known by its status, whatever the message says.
    for (const commitError of [`No commit found for SHA: ${sha}`, 'Unprocessable']) {
      const unknown = cannedGh([], { commitError, commitStatus: 422 })
      expect(
        githubProvider(new Gh('/', { runner: unknown })).prsForCommit!('/', GITHUB, sha),
      ).toEqual([])
    }
    const failing = cannedGh([], { commitError: 'Not Found' })
    expect(() =>
      githubProvider(new Gh('/', { runner: failing })).prsForCommit!('/', GITHUB, sha),
    ).toThrow('Not Found')
  })

  test('GitLab asks for the commit, maps its merge requests, and drops a fork MR', () => {
    const glab = cannedGlab([
      { iid: 3, state: 'merged', source_branch: 'feat', sha },
      { iid: 4, state: 'opened', source_branch: 'theirs', sha, source_project_id: 9 },
    ])
    const prs = gitlabProvider(glab).prsForCommit!('/', GITLAB, sha)
    expect(prs?.map((pr) => [pr.number, pr.state, pr.headRef])).toEqual([[3, 'MERGED', 'feat']])
    expect(glab.calls.at(-1)).toEqual([
      'api',
      '--hostname',
      'gitlab.com',
      `projects/acme%2Fapp/repository/commits/${sha}/merge_requests?per_page=100`,
    ])
  })

  test('GitLab: an unknown commit has none, and another failure throws', () => {
    const answer = (stderr: string) =>
      gitlabProvider({ run: () => ({ exitCode: 1, stdout: '', stderr }) }).prsForCommit!(
        '/',
        GITLAB,
        sha,
      )
    expect(answer('glab: 404 Commit Not Found (HTTP 404)')).toEqual([])
    expect(() => answer('glab: 401 Unauthorized')).toThrow('401 Unauthorized')
  })
})
