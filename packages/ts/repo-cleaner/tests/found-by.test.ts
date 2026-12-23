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

import {
  cannedGh,
  cannedGlab,
  commit,
  getUrlOf,
  git,
  interposedRunner,
  settleHead,
  sh,
  withRemotes,
  type CannedPr,
} from './helpers.ts'
import { check } from '../src/clean.ts'
import { plan } from '../src/plan.ts'
import { COMMIT_LOOKUP_LIMIT, prFinder } from '../src/prs.ts'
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

/** What a finder is told of the repository: rows judged against `origin/main`. */
const ORIGIN_MAIN = {
  remote: 'origin',
  defaultBranch: 'main',
  against: { remote: 'origin', branch: 'main' },
}

const merged = (number: number, head: string, oid: string, base = 'main'): CannedPr => ({
  number,
  state: 'MERGED',
  headRefName: head,
  headRefOid: oid,
  baseRefName: base,
})

const open = (number: number, head: string, oid: string, base = 'main'): CannedPr => ({
  ...merged(number, head, oid, base),
  state: 'OPEN',
})

/** The commits `gh` was asked about, in order. */
function askedCommits(gh: ReturnType<typeof cannedGh>): string[] {
  return gh.calls.flatMap((argv) =>
    argv.flatMap((a) => /\/commits\/([0-9a-f]+)\//.exec(a)?.[1] ?? []),
  )
}

/** An origin that takes a push to the `main` it has checked out, and a clone of it. */
function originAndCheckout(parent: string) {
  const pair = makeOriginAndCheckout({ parent })
  sh(pair.origin.dir, ['config', 'receive.denyCurrentBranch', 'ignore'])
  return pair.checkout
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
  let detached: string

  /** `origin` and `other` as two repositories on GitHub: only a PR of `origin`'s lands on it. */
  const onGitHub = interposedRunner((argv) => {
    const named = getUrlOf(argv)
    if (named === null) return undefined
    const project = named === 'origin' ? 'acme/app' : 'acme/other'
    return { exitCode: 0, stdout: `https://github.com/${project}.git\n`, stderr: '' }
  })

  const options = (opts: SweepOptions = {}): SweepOptions => ({
    cwd: checkout,
    gh,
    git: onGitHub,
    remotes: [''],
    offline: true,
    ...opts,
  })

  beforeAll(() => {
    parent = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-found-by-')))
    const fx = originAndCheckout(parent)
    checkout = fx.dir
    fx.commit('main: second', { 'main.txt': 'main\n' })
    sh(checkout, ['push', '-q', 'origin', 'main'])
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
    // The same, with a tag of the branch's name: git's short name for it is `heads/tagged`.
    branch('tagged')
    git(['push', '-q', '-u', 'origin', 'tagged:feature/tagged'], checkout)
    git(['tag', 'tagged', 'main'], checkout)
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
    // The same, detached: it has no name to look up at all.
    detached = join(checkout, 'wt', 'detached')
    git(['worktree', 'add', '-q', '--detach', detached, 'main'], checkout)
    git(['commit', '-q', '--allow-empty', '-m', 'wt-detached: work'], detached)
    tips['wt-detached'] = git(['rev-parse', 'HEAD'], detached)
    // A dirty worktree, which no PR could settle.
    const dirty = join(checkout, 'wt', 'dirty')
    git(['worktree', 'add', '-q', '-b', 'wt-dirty', dirty, 'main'], checkout)
    git(['commit', '-q', '--allow-empty', '-m', 'wt-dirty: work'], dirty)
    tips['wt-dirty'] = git(['rev-parse', 'HEAD'], dirty)
    writeFileSync(join(dirty, 'scratch.txt'), 'uncommitted\n', 'utf-8')

    gh = cannedGh(
      [
        merged(11, 'feature/x', tips['renamed']!),
        merged(12, 'feature/gone', tips['gone']!),
        { number: 13, state: 'OPEN', headRefName: 'both', headRefOid: tips['both']! },
        merged(14, 'feature/both', tips['both']!),
        { ...merged(15, 'fork-name', tips['fork-name']!), isCrossRepository: true },
        { ...merged(16, 'feature/fork-up', tips['fork-up']!), isCrossRepository: true },
        merged(17, 'feature/elsewhere', tips['elsewhere']!),
        merged(18, 'feature/tagged', tips['tagged']!),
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
          [tips['wt-detached']!]: [merged(26, 'pr-26', tips['wt-detached']!)],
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

  test('a tag with the name of the branch does not hide its upstream', () => {
    const row = rowOf(swept.rows, 'branch', 'tagged')
    expect(row?.evidence.pr?.number).toBe(18)
    expect(row?.evidence.pr?.foundBy).toBe('upstream')
    expect(row?.verdict).toBe('delete')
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
      `PR #21, whose head branch is \`pr-21\`, was found by the tip commit ${tips['by-commit']}, not a branch name.`,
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
    const asked = askedCommits(gh)
    const expected = [
      'by-commit',
      'by-commit-open',
      'fork-name',
      'fork-up',
      'fork-commit',
      'elsewhere',
      'nothing',
      'wt-by-commit',
      'wt-detached',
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

  test('a detached worktree is found by its HEAD, and still waits for HEAD to sit still', () => {
    // Its HEAD file was written by this test's fixture, just now.
    const young = rowOf(swept.rows, 'worktree', detached)
    expect(young?.evidence.pr?.number).toBe(26)
    expect(young?.verdict).toBe('review')
    expect(young?.notes.join('\n')).toContain(
      'Detached at the head of merged PR #26, but its HEAD moved 0 days ago',
    )
    settleHead(detached)
    const old = rowOf(sweep([checkout], options()).repos[0]!.rows, 'worktree', detached)
    expect(old?.verdict).toBe('delete')
    expect(old?.why).toMatch(/^clean; PR #26 merged, and HEAD has not moved for \d+ days$/)
    expect(old?.risks).toEqual([])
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
      ...ORIGIN_MAIN,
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
      ...ORIGIN_MAIN,
      prs: new Map(),
      at: { root: checkout, provider: GITHUB },
      provider: githubProvider(new Gh(checkout, { runner: failing })),
    })
    expect(finder.byCommit(tips['by-commit']!, 'by-commit')).toBeUndefined()
    expect(finder.byCommit(tips['nothing']!, 'nothing')).toBeUndefined()
    expect(finder.byCommit(tips['elsewhere']!, 'elsewhere')).toBeUndefined()
    expect(failing.calls.filter((argv) => argv[0] === 'api')).toHaveLength(1)
    expect(finder.notes()).toEqual([
      'Looking up PRs by tip commit failed (API rate limit exceeded), so the sweep stopped asking: 3 rows were not looked up by tip commit, so their PRs were looked up by branch name only.',
    ])
  })

  test("a merged PR at the tip outranks an open one stacked on it, then the row's own head", () => {
    const tip = tips['nothing']!
    const later = 'e'.repeat(40)
    const stacked = cannedGh([], {
      commits: {
        [tip]: [
          open(31, 'stacked-on-it', later),
          merged(30, 'pr-30', tip),
          merged(32, 'pr-32', 'd'.repeat(40)),
        ],
        [tips['elsewhere']!]: [
          open(41, 'other', later),
          { ...open(40, 'nothing', later), state: 'CLOSED' },
        ],
      },
    })
    const finder = prFinder({
      ...ORIGIN_MAIN,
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
      ...ORIGIN_MAIN,
      prs: new Map(),
      at: { root: checkout, provider: GITHUB },
      provider: githubProvider(new Gh(checkout, { runner: failing })),
      narrowed: 'renamed',
      git: new Git(checkout),
    })
    expect(finder.byBranch('renamed')).toBeUndefined()
    expect(finder.notes()).toEqual([
      'Looking up PRs whose head is `feature/x` failed (HTTP 502); the branch that tracks it is judged without them.',
    ])
    // After a failed main listing, the provider is not asked again.
    const after = cannedGh([])
    prFinder({
      ...ORIGIN_MAIN,
      prs: new Map(),
      at: { root: checkout, provider: { ...GITHUB, listError: 'HTTP 502' } },
      provider: githubProvider(new Gh(checkout, { runner: after })),
      narrowed: 'renamed',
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
    prFinder({
      ...ORIGIN_MAIN,
      prs: new Map(),
      at: { root: checkout, provider: failed },
      provider,
    }).byCommit(tips['nothing']!, 'nothing')
    const { prsForCommit: _, ...without } = provider
    prFinder({
      ...ORIGIN_MAIN,
      prs: new Map(),
      at: { root: checkout, provider: GITHUB },
      provider: without,
    }).byCommit(tips['nothing']!, 'nothing')
    expect(asked).toEqual([])
    const finder = prFinder({
      ...ORIGIN_MAIN,
      prs: new Map(),
      at: { root: checkout, provider: GITHUB },
      provider,
    })
    expect(finder.namesOnly().byCommit(tips['nothing']!, 'nothing')).toBeUndefined()
    expect(asked).toEqual([])
  })
})

describe("a PR that is not the row's own", () => {
  let parent: string

  beforeAll(() => {
    parent = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-not-its-own-')))
  })

  afterAll(() => rmSync(parent, { recursive: true, force: true }), HOOK_TIMEOUT_MS)

  /** Sweep `checkout` as `gh` answers; its local rows are judged against `origin/main`. */
  const run = (checkout: string, gh: ReturnType<typeof cannedGh>, opts: SweepOptions = {}) => {
    const s = sweep([checkout], {
      cwd: checkout,
      gh,
      provider: 'github',
      remotes: [''],
      offline: true,
      ...opts,
    })
    expect(s.repos[0]!.error).toBeNull()
    return { sweep: s, rows: s.repos[0]!.rows, notes: s.repos[0]!.notes }
  }

  test(
    'a new worktree at a commit already on main is left alone, whatever PR brought it there',
    () => {
      const fx = originAndCheckout(parent)
      const d = fx.dir
      // PR #8, merged with a merge commit, then PR #7, fast-forwarded: its head is main's tip.
      sh(d, ['switch', '-q', '-c', 'x'])
      const eight = fx.commit('x', { 'x.txt': 'x\n' })
      sh(d, ['switch', '-q', 'main'])
      sh(d, ['merge', '-q', '--no-ff', '-m', 'Merge PR #8', 'x'])
      sh(d, ['branch', '-q', '-D', 'x'])
      const seven = fx.commit('feature', { 'f.txt': 'f\n' })
      sh(d, ['push', '-q', 'origin', 'main'])
      const add = (name: string, ...args: string[]): string => {
        const path = join(d, 'wt', name)
        sh(d, ['worktree', 'add', '-q', ...args.map((a) => (a === '<path>' ? path : a))])
        return path
      }
      const fresh = [
        add('tracking', '-b', 'tracking', '<path>', 'origin/main'),
        add('plain', '--no-track', '-b', 'plain', '<path>', 'origin/main'),
        add('detached', '--detach', '<path>', 'origin/main'),
        add('at-head', '-b', 'at-head', '<path>', eight),
        add('at-head-detached', '--detach', '<path>', eight),
      ]
      // One that git ignores, so nothing but the verdict keeps it.
      writeFileSync(join(d, '.git', 'info', 'exclude'), '.env\n', 'utf-8')
      for (const path of fresh) writeFileSync(join(path, '.env'), 'SECRET=1\n', 'utf-8')

      const gh = cannedGh([merged(7, 'ff', seven), merged(8, 'x', eight)], {
        commits: { [seven]: [merged(7, 'ff', seven)], [eight]: [merged(8, 'x', eight)] },
      })
      const swept = run(d, gh)
      for (const path of fresh) {
        const row = rowOf(swept.rows, 'worktree', path)
        expect(row?.verdict, path).toBe('review')
        expect(row?.why, path).toBe('clean but no clear disposability signal')
        expect(row?.evidence.pr, path).toBeUndefined()
        expect(row?.notes, path).toContain('No associated PR.')
      }
      expect(askedCommits(gh)).toEqual([])
      const checked = check(plan(swept.sweep), {}, { cwd: d, gh })
      expect(checked.steps.filter((s) => s.row.startsWith('worktree:'))).toEqual([])
    },
    HOOK_TIMEOUT_MS,
  )

  describe('an upstream that is where the branch started', () => {
    let d: string
    const tips: Record<string, string> = {}
    const at = (name: string): string => join(d, 'wt', name)

    beforeAll(() => {
      const fx = originAndCheckout(parent)
      d = fx.dir
      tips['main'] = fx.commit('main: second', { 'main.txt': 'main\n' })
      sh(d, ['push', '-q', 'origin', 'main'])
      const from = (name: string, base: string): void => {
        sh(d, ['switch', '-q', '-c', name, base])
        tips[name] = fx.commit(name, { [`${name}.txt`]: `${name}\n` })
      }
      const worktree = (name: string, base: string): void => {
        sh(d, ['worktree', 'add', '-q', '--track', '-b', name, at(name), base])
        commit(at(name), name)
        tips[name] = sh(at(name), ['rev-parse', 'HEAD'])
      }
      from('develop', 'main')
      sh(d, ['push', '-q', 'origin', 'develop'])
      from('a', 'main')
      sh(d, ['push', '-q', 'origin', 'a'])
      // Each tracks the branch it was started from.
      from('feat', 'origin/main')
      from('feat-dev', 'origin/develop')
      from('stacked', 'origin/a')
      sh(d, ['switch', '-q', 'main'])
      worktree('wt-feat', 'origin/main')
      worktree('wt-dev', 'origin/develop')
      sh(d, ['branch', '-q', '-D', 'develop', 'a'])
      for (const [name, up] of [
        ['feat', 'main'],
        ['feat-dev', 'develop'],
        ['stacked', 'a'],
        ['wt-feat', 'main'],
        ['wt-dev', 'develop'],
      ]) {
        expect(sh(d, ['rev-parse', '--abbrev-ref', `${name}@{upstream}`])).toBe(`origin/${up}`)
      }
    }, HOOK_TIMEOUT_MS)

    const rowsOf = (prs: CannedPr[], commits: Record<string, CannedPr[]>) => {
      const gh = cannedGh(prs, { commits })
      const { rows } = run(d, gh)
      return {
        asked: askedCommits(gh),
        branch: (name: string) => rowOf(rows, 'branch', name),
        worktree: (name: string) => rowOf(rows, 'worktree', at(name)),
      }
    }

    test.each(['open', 'merged'] as const)(
      "a release PR (%s) out of the default branch is not the branch's",
      (state) => {
        const release = (state === 'open' ? open : merged)(9, 'main', tips['main']!, 'production')
        const bare = rowsOf([release], {})
        for (const row of [bare.branch('feat'), bare.worktree('wt-feat')]) {
          expect(row?.verdict).toBe('review')
          expect(row?.evidence.pr).toBeUndefined()
        }
        // So its own PR is still found.
        const own = rowsOf([release], {
          [tips['feat']!]: [merged(20, 'pushed-as', tips['feat']!)],
          [tips['wt-feat']!]: [merged(21, 'pushed-wt', tips['wt-feat']!)],
        })
        expect(own.branch('feat')?.why).toBe('PR #20 merged')
        expect(own.branch('feat')?.risks).toEqual([])
        expect(own.worktree('wt-feat')?.why).toBe('clean; PR #21 merged')
      },
      HOOK_TIMEOUT_MS,
    )

    test(
      "an open PR out of develop keeps the branch, unless the branch's own is found",
      () => {
        const release = open(60, 'develop', tips['develop']!)
        const [feat, wt] = [tips['feat-dev']!, tips['wt-dev']!]
        const bare = rowsOf([release], {})
        for (const row of [bare.branch('feat-dev'), bare.worktree('wt-dev')]) {
          expect(row?.verdict).toBe('keep')
          expect(row?.evidence.pr?.number).toBe(60)
          expect(row?.evidence.pr?.foundBy).toBe('upstream')
        }
        expect(bare.asked).toEqual(expect.arrayContaining([feat, wt]))

        // Merged at the tip into the base the row is judged against: its work landed.
        const landed = rowsOf([release], {
          [feat]: [merged(50, 'pushed', feat)],
          [wt]: [merged(51, 'pushed-wt', wt)],
        })
        expect(landed.branch('feat-dev')?.why).toBe('PR #50 merged')
        expect(landed.branch('feat-dev')?.risks).toEqual([])
        expect(landed.worktree('wt-dev')?.why).toBe('clean; PR #51 merged')

        // Merged into develop: not landed, and the PR that would land it is open.
        const inDevelop = rowsOf([release], {
          [feat]: [release, merged(50, 'pushed', feat, 'develop')],
          [wt]: [merged(51, 'pushed-wt', wt, 'develop')],
        })
        expect(inDevelop.branch('feat-dev')?.why).toBe('open PR #60')
        expect(inDevelop.worktree('wt-dev')?.evidence.pr?.number).toBe(60)

        // Its own, open at the tip, is named rather than develop's.
        const own = rowsOf([release], {
          [feat]: [open(50, 'pushed', feat, 'develop')],
          [wt]: [open(51, 'pushed-wt', wt, 'develop')],
        })
        expect(own.branch('feat-dev')?.why).toBe('open PR #50')
        expect(own.worktree('wt-dev')?.why).toContain('open PR #51')
      },
      HOOK_TIMEOUT_MS,
    )

    test(
      'a branch stacked on another finds its own PR, not that one',
      () => {
        const tip = tips['stacked']!
        const below = merged(40, 'a', tips['a']!)
        expect(rowsOf([below], { [tip]: [merged(41, 'b', tip)] }).branch('stacked')?.why).toBe(
          'PR #41 merged',
        )
        // Open, and with commits pushed since: it still holds this tip.
        const later = 'e'.repeat(40)
        expect(rowsOf([below], { [tip]: [open(41, 'b', later)] }).branch('stacked')?.why).toBe(
          'open PR #41',
        )
        // A PR that merged at another head, or elsewhere, is no better than the upstream's.
        const other = [merged(42, 'b', later), merged(43, 'b', tip, 'a')]
        const kept = rowsOf([below], { [tip]: other }).branch('stacked')
        expect(kept?.verdict).toBe('review')
        expect(kept?.evidence.pr?.number).toBe(40)
        const openBelow = rowsOf([open(40, 'a', tips['a']!)], { [tip]: other }).branch('stacked')
        expect(openBelow?.why).toBe('open PR #40')
      },
      HOOK_TIMEOUT_MS,
    )

    test(
      'of the PRs with one head, the base it is judged against decides',
      () => {
        const tip = tips['feat']!
        // Merged into develop and still open into main: the work is in flight.
        const inFlight = rowsOf([], {
          [tip]: [open(31, 'pushed', tip), merged(30, 'pushed', tip, 'develop')],
        }).branch('feat')
        expect(inFlight?.verdict).toBe('keep')
        expect(inFlight?.why).toBe('open PR #31')
        // Merged into main, and later into a release branch: landed.
        const landed = rowsOf([], {
          [tip]: [merged(32, 'pushed', tip, 'release/1.x'), merged(30, 'pushed', tip)],
        }).branch('feat')
        expect(landed?.verdict).toBe('delete')
        expect(landed?.why).toBe('PR #30 merged')
      },
      HOOK_TIMEOUT_MS,
    )
  })

  test(
    'a row that only matched by subject is asked about: an open PR keeps it, a merged one is proof',
    () => {
      const fx = originAndCheckout(parent)
      const d = fx.dir
      fx.commit('Start the shared notes file', { 'shared.txt': 'base\n' })
      sh(d, ['switch', '-q', '-c', 'feat'])
      const tip = fx.commit('Teach the parser about comments', { 'shared.txt': 'branch side\n' })
      sh(d, ['switch', '-q', 'main'])
      fx.commit('Rewrite the shared notes file', { 'shared.txt': 'main side\n' })
      // Landed with its conflict resolved by hand: the same subject, another patch.
      writeFileSync(join(d, 'shared.txt'), 'main side\nbranch side\n', 'utf-8')
      sh(d, ['commit', '-q', '-a', '-C', tip])
      sh(d, ['push', '-q', 'origin', 'main'])
      const path = join(d, 'wt')
      sh(d, ['worktree', 'add', '-q', '-b', 'wt-feat', path, tip])
      const rowsFor = (prs: CannedPr[]) => {
        const { rows } = run(d, cannedGh([], { commits: { [tip]: prs } }))
        return [rowOf(rows, 'branch', 'feat'), rowOf(rows, 'worktree', path)]
      }
      for (const row of rowsFor([])) {
        expect(row?.verdict).toBe('delete')
        expect(row?.risks).toEqual(['abandon-unmerged'])
      }
      for (const row of rowsFor([open(40, 'pushed', tip)])) {
        expect(row?.verdict).toBe('keep')
        expect(row?.why).toContain('open PR #40')
      }
      for (const row of rowsFor([merged(41, 'pushed', tip)])) {
        expect(row?.verdict).toBe('delete')
        expect(row?.why).toContain('PR #41 merged')
        expect(row?.risks).toEqual([])
      }
    },
    HOOK_TIMEOUT_MS,
  )

  test(
    "judged against another remote, a PR merged on this one's default branch is no proof",
    () => {
      const remotes = withRemotes('repo-cleaner-found-by-fork', { origin: {}, upstream: {} })
      try {
        const d = remotes.root
        writeFileSync(join(d, 'fork.txt'), 'fork\n', 'utf-8')
        commit(d, 'fork: merged on the fork')
        sh(d, ['push', '-q', 'origin', 'main'])
        const tip = sh(d, ['rev-parse', 'HEAD'])
        const path = join(d, 'wt')
        sh(d, ['worktree', 'add', '-q', '-b', 'fresh', path, 'origin/main'])
        const answer = (pr: CannedPr) =>
          rowOf(
            run(d, cannedGh([], { commits: { [tip]: [pr] } }), { against: 'upstream' }).rows,
            'worktree',
            path,
          )
        expect(answer(merged(7, 'ff', tip))?.verdict).toBe('review')
        expect(answer(open(7, 'ff', tip))?.verdict).toBe('keep')
      } finally {
        remotes.cleanup()
      }
    },
    HOOK_TIMEOUT_MS,
  )
})

test.each([{}, { alias: 'github-work' }])(
  'a PR merged in the fork lands on the fork alone, whichever way it is found (%o)',
  (via) => {
    const fx = withRemotes('repo-cleaner-found-by-repo', {
      origin: { github: 'acme/app', ...via },
      upstream: { github: 'up/app' },
    })
    try {
      const d = fx.root
      const byName = fx.pushBranch('origin', 'by-name')
      const local = (name: string): string => {
        sh(d, ['switch', '-q', '-c', name, 'main'])
        writeFileSync(join(d, `${name}.txt`), `${name}\n`, 'utf-8')
        commit(d, name)
        const sha = sh(d, ['rev-parse', 'HEAD'])
        sh(d, ['switch', '-q', 'main'])
        return sha
      }
      const byUpstream = local('by-upstream')
      sh(d, ['push', '-q', '-u', 'origin', 'by-upstream:feature/x'])
      const byCommit = local('by-commit')
      const proofs = (opts: SweepOptions) => {
        const { rows } = sweep([d], {
          cwd: d,
          git: fx.git,
          ssh: { run: () => ({ exitCode: 0, stdout: 'hostname github.com\n', stderr: '' }) },
          gh: cannedGh([merged(1, 'by-name', byName), merged(2, 'feature/x', byUpstream)], {
            signedInHosts: ['github.com'],
            commits: { [byCommit]: [merged(3, 'pushed', byCommit)] },
          }),
          provider: 'github',
          ...opts,
        }).repos[0]!
        return ['by-name', 'by-upstream', 'by-commit'].map((name) => {
          const row = rowOf(rows, 'branch', name)
          return [row?.verdict, row?.evidence.pr?.foundBy, row?.evidence.pr?.proof]
        })
      }
      expect(proofs({})).toEqual([
        ['delete', 'name', 'exact-head'],
        ['delete', 'upstream', 'exact-head'],
        ['delete', 'commit', 'exact-head'],
      ])
      expect(proofs({ against: 'upstream' })).toEqual([
        ['review', 'name', 'other-repo'],
        ['review', 'upstream', 'other-repo'],
        // Only an open one is looked for by commit.
        ['review', undefined, undefined],
      ])
      const both = sweep([d], {
        cwd: d,
        git: fx.git,
        provider: 'github',
        branch: 'by-upstream',
        ssh: { run: () => ({ exitCode: 0, stdout: 'hostname github.com\n', stderr: '' }) },
        gh: cannedGh([], {
          signedInHosts: ['github.com'],
          forks: { 'acme/app': 'up/app' },
          byRepo: {
            'acme/app': [merged(2, 'feature/x', byUpstream)],
            'up/app': [
              {
                ...merged(900, 'feature/x', byUpstream),
                isCrossRepository: true,
                headRepositoryOwner: { login: 'acme' },
              },
            ],
          },
        }),
      }).repos[0]!
      const got = rowOf(both.rows, 'branch', 'by-upstream')
      expect([got?.evidence.pr?.number, got?.evidence.pr?.proof]).toEqual([2, 'exact-head'])
      expect(proofs({ branch: 'by-upstream' })[1]).toEqual(['delete', 'upstream', 'exact-head'])
    } finally {
      fx.cleanup()
    }
  },
  HOOK_TIMEOUT_MS,
)

describe('a lookup by commit that was not made', () => {
  let parent: string
  let d: string
  let tip: string
  let wt: string
  let wtTip: string
  /** A clean worktree whose branch is pushed: nothing to lose, nothing that says it is done. */
  let pushed: string

  beforeAll(() => {
    parent = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-not-asked-')))
    const fx = originAndCheckout(parent)
    d = fx.dir
    sh(d, ['switch', '-q', '-c', 'zz'])
    tip = fx.commit('zz', { 'zz.txt': 'zz\n' })
    sh(d, ['switch', '-q', 'main'])
    wt = join(d, 'wt')
    sh(d, ['worktree', 'add', '-q', '--detach', wt])
    commit(wt, 'wt')
    wtTip = sh(wt, ['rev-parse', 'HEAD'])
    settleHead(wt)
    pushed = join(d, 'pushed')
    sh(d, ['worktree', 'add', '-q', '-b', 'pushed', pushed])
    commit(pushed, 'pushed')
    sh(pushed, ['push', '-q', '-u', 'origin', 'pushed'])
  }, HOOK_TIMEOUT_MS)

  afterAll(() => rmSync(parent, { recursive: true, force: true }), HOOK_TIMEOUT_MS)

  const options = (gh: ReturnType<typeof cannedGh>): SweepOptions => ({
    cwd: d,
    gh,
    provider: 'github',
    remotes: [''],
    offline: true,
  })
  const found = (number = 21) =>
    cannedGh([], {
      commits: {
        [tip]: [merged(number, 'pushed', tip)],
        [wtTip]: [merged(number + 1, 'pushed-wt', wtTip)],
      },
    })
  const failing = () => cannedGh([], { commitError: 'API rate limit exceeded', commitStatus: 403 })

  test(
    'a row says so when the lookup failed, and does not say there is no PR',
    () => {
      const { rows, notes } = sweep([d], options(failing())).repos[0]!
      const why =
        "Its tip commit was not looked up for a PR: the lookup failed, as the repository's note says."
      for (const row of [
        rowOf(rows, 'worktree', wt),
        rowOf(rows, 'worktree', pushed),
        rowOf(rows, 'branch', 'zz'),
      ]) {
        expect(row?.verdict).toBe('review')
        expect(row?.notes).toContain(why)
        expect(row?.notes.join(' ')).not.toMatch(/No PR found|No associated PR/)
      }
      expect(notes).toHaveLength(1)
      // Looked up, and there is none: that is what the row says.
      const none = sweep([d], options(cannedGh([]))).repos[0]!.rows
      expect(rowOf(none, 'branch', 'zz')?.notes.join(' ')).toContain('No PR found')
      expect(rowOf(none, 'worktree', pushed)?.notes).toContain('No associated PR.')
    },
    HOOK_TIMEOUT_MS,
  )

  test(
    'a plan drops a row whose PR its re-check cannot find again, or finds another of',
    () => {
      const swept = sweep([d], options(found()))
      const saved = plan(swept)
      const planned = saved.repos[0]!.rows.filter((r) => r.verdict === 'delete').map((r) => r.id)
      expect(planned).toEqual(expect.arrayContaining([`worktree:${wt}`, 'branch:zz']))
      const runs = (gh: ReturnType<typeof cannedGh>) =>
        check(saved, {}, { cwd: d, gh }).steps.map((s) => s.row)
      expect(runs(found())).toEqual(expect.arrayContaining(planned))
      expect(runs(failing())).toEqual([])
      expect(runs(cannedGh([]))).toEqual([])
      // Another PR, merged at the same tip: the branch is not the row that was reviewed.
      expect(runs(found(31))).not.toContain('branch:zz')
      // Open again.
      expect(runs(cannedGh([], { commits: { [tip]: [open(21, 'pushed', tip)] } }))).toEqual([])
    },
    HOOK_TIMEOUT_MS,
  )

  test(
    'past the cap, a sweep says so on each row and once on the repository, and a run drops them',
    () => {
      const branches = (gh: ReturnType<typeof cannedGh>) =>
        sweep([d], { ...options(gh), only: ['branch', 'remote'] })
      const saved = plan(branches(found()))
      // As many unlanded branches as there are lookups, each asked about before `zz`.
      sh(d, ['switch', '-q', '--detach'])
      const refs: string[] = []
      for (let i = 0; i < COMMIT_LOOKUP_LIMIT; i += 1) {
        sh(d, ['commit', '-q', '--allow-empty', '-m', `a${i}`])
        refs.push(`HEAD~${i}:refs/heads/a${i}`)
      }
      sh(d, ['push', '-q', '.', ...refs])
      sh(d, ['switch', '-q', 'main'])

      // One sweep, the run's own re-check, whose rows the hook sees.
      const gh = found()
      let rows: Row[] = []
      const annotate = (_repo: unknown, given: Row[]): Row[] => (rows = given)
      const ran = check(saved, {}, { cwd: d, gh, annotate })
      expect(askedCommits(gh)).toHaveLength(COMMIT_LOOKUP_LIMIT)
      const row = rowOf(rows, 'branch', 'zz')
      expect(row?.verdict).toBe('review')
      expect(row?.notes).toContain(
        'Its tip commit was not looked up for a PR: a repository gets at most 50 such lookups.',
      )
      expect(row?.notes.join(' ')).not.toContain('No PR found')
      const said = ran.notes.filter((n) => n.note.includes('not looked up by tip commit'))
      expect(said).toHaveLength(1)
      expect(ran.steps.map((s) => s.row)).not.toContain('branch:zz')
      expect(ran.dropped.map((r) => r.row)).toContain('branch:zz')
    },
    3 * HOOK_TIMEOUT_MS,
  )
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
      user: { login: 'someone' },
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
      author: 'someone',
    })
    // The account was deleted since.
    expect(restPr({ ...pr, user: null })?.author).toBeNull()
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

  test("GitHub: a fork's commit does not find its parent's own PR; a renamed repository's finds its own", () => {
    // The canned PR is `acme/app`'s own, whichever repository is asked.
    const asked = (project: string, opts: Parameters<typeof cannedGh>[1] = {}) => {
      const gh = cannedGh([], { commits: { [sha]: [merged(7, 'feat', sha)] }, ...opts })
      const target = { ...GITHUB, project }
      return githubProvider(new Gh('/', { runner: gh })).prsForCommit!('/', target, sha)?.map(
        (pr) => pr.number,
      )
    }
    expect(asked('someone/app', { fork: 'acme/app' })).toEqual([])
    expect(asked('acme/old-name', { renamed: { 'acme/old-name': 'acme/app' } })).toEqual([7])
    // Merged inside another repository, a fork that shares the commit.
    expect(asked('up/app')).toEqual([])
    expect(asked('Acme/App', { fork: 'up/app' })).toEqual([7])
    // A fork that was renamed: its own PRs have its new name.
    const renamed = { 'acme/old-fork': 'acme/app' }
    expect(asked('acme/old-fork', { fork: 'up/app', renamed })).toEqual([7])
  })

  test('a PR found by commit names the repository asked, as a listing does', () => {
    const pr = merged(7, 'feat', sha)
    const renamed = { 'acme/old-name': 'acme/app' }
    const gh = githubProvider(
      new Gh('/', { runner: cannedGh([pr], { commits: { [sha]: [pr] }, renamed }) }),
    )
    for (const project of ['acme/app', 'acme/old-name']) {
      const found = gh.prsForCommit!('/', { ...GITHUB, project }, sha)
      expect(found?.map((r) => r.repository)).toEqual([`github.com/${project}`])
      const listed = gh.listPrs('/', { ...GITHUB, project })
      expect(Array.isArray(listed) && listed[0]?.repository).toBe(`github.com/${project}`)
    }
    const glab = cannedGlab([{ iid: 3, state: 'merged', source_branch: 'feat', sha }])
    const found = gitlabProvider(glab).prsForCommit!('/', GITLAB, sha)
    expect(found?.map((r) => r.repository)).toEqual(['gitlab.com/acme/app'])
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
