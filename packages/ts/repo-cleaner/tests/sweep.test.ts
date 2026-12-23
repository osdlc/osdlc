/**
 * The sweep against a real repository on disk.
 *
 * Fixtures rather than mocks: the questions being asked — is this branch an
 * ancestor, does this worktree hold uncommitted work — are git's answers, and
 * a mock would only assert that we know what we already wrote down.
 *
 * Pull requests are looked up only with `remote`, and only the suites that
 * pass a canned `gh` turn it on; they sweep `offline`, as the old default did,
 * so nothing is fetched behind the fixture's back.
 */

import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { type CommandRunner, spawnRunner, withDefaults } from '@osdlc/command-seam'
import { Git, checkoutRoot } from '@osdlc/typed-git'
import { IDENTITY, makeGitFixture, makeOriginAndCheckout } from '@osdlc/typed-git/testing'

import {
  cannedGh,
  cannedGlab,
  commit,
  commitFile,
  git,
  gitDirOf,
  interposedRunner,
  isGetUrlOrigin,
  settleHead,
  sh,
} from './helpers.ts'
import {
  HELD_BY_OPERATION,
  HELD_BY_WORKTREE,
  localDeleteCommand,
  remoteDeleteCommand,
} from '../src/branches.ts'
import { noPromptEnv } from '../src/git-client.ts'
import { type ProcessHolder, type ProcessProbe } from '../src/processes.ts'
import { renderJson, renderRepo, renderScan, renderText } from '../src/render.ts'
import { DEFAULT_MAX_DEPTH, resolveEntries } from '../src/resolve.ts'
import {
  holdFreedBranches,
  inspectWorktree,
  sweep,
  sweepRepo,
  type SweepOptions,
} from '../src/sweep.ts'
import { sweptWith } from '../src/scope.ts'
import {
  KINDS,
  RepoCleanerError,
  totalOf,
  type Bucket,
  type Kind,
  type RepoSweep,
  type Row,
} from '../src/types.ts'
import { DETACHED_IDLE_DAYS, workPhrase, worktreeRemoveCommand } from '../src/worktrees.ts'

/**
 * A repository with one of each interesting condition:
 *   `merged-branch`  merged into main — deletable on ancestry alone
 *   `live-branch`    diverged, no PR — nothing git can conclude
 *   `wt/clean`       a worktree with nothing outstanding
 *   `wt/dirty`       a worktree with an uncommitted file
 *   `wt/ahead`       a clean worktree with a commit not on main
 */
function buildFixture(root: string): void {
  makeGitFixture({ dir: root, initialBranch: 'main' })
  writeFileSync(join(root, 'README.md'), '# fixture\n', 'utf-8')
  commit(root, 'initial commit')

  git(['checkout', '-b', 'merged-branch'], root)
  writeFileSync(join(root, 'merged.txt'), 'merged\n', 'utf-8')
  commit(root, 'feat: merged work')
  git(['checkout', 'main'], root)
  git(['merge', '--no-ff', '-m', 'Merge merged-branch', 'merged-branch'], root)

  git(['checkout', '-b', 'live-branch'], root)
  writeFileSync(join(root, 'live.txt'), 'live\n', 'utf-8')
  commit(root, 'feat: live work')
  git(['checkout', 'main'], root)

  git(['worktree', 'add', '-b', 'wt-clean', join(root, 'wt', 'clean'), 'main'], root)
  git(['worktree', 'add', '-b', 'wt-dirty', join(root, 'wt', 'dirty'), 'main'], root)
  writeFileSync(join(root, 'wt', 'dirty', 'scratch.txt'), 'uncommitted\n', 'utf-8')
  git(['worktree', 'add', '-b', 'wt-ahead', join(root, 'wt', 'ahead'), 'main'], root)
  commit(join(root, 'wt', 'ahead'), 'feat: unpushed work')
}

/**
 * Four git fixtures, two of them with worktrees, is more than vitest's default
 * hook timeout allows for on a cold or loaded machine — and a suite that passes
 * locally and times out in CI is worse than a slow one.
 */
const HOOK_TIMEOUT_MS = 60_000

let root: string
let container: string

beforeAll(() => {
  // realpath: macOS puts the temp dir behind a symlink, and git answers with
  // the resolved path, so an unresolved fixture path matches nothing it says.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-fixture-')))
  buildFixture(root)

  // A container holding two checkouts, plus a directory that is not one.
  container = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-container-')))
  for (const name of ['alpha', 'beta']) {
    const dir = join(container, name)
    mkdirSync(dir, { recursive: true })
    makeGitFixture({ dir, initialBranch: 'main' })
    writeFileSync(join(dir, 'README.md'), `# ${name}\n`, 'utf-8')
    commit(dir, 'initial commit')
  }
  mkdirSync(join(container, 'not-a-repo'), { recursive: true })
}, HOOK_TIMEOUT_MS)

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(container, { recursive: true, force: true })
}, HOOK_TIMEOUT_MS)

type RowOf<K extends Kind> = Extract<Row, { kind: K }>

/** The rows of one kind, by name. */
function rowsOf<K extends Kind>(rows: readonly Row[], kind: K): Map<string, RowOf<K>> {
  return new Map(
    rows.filter((row): row is RowOf<K> => row.kind === kind).map((row) => [row.name, row]),
  )
}

/** Sweep the one repository at `path` and return its sweep. */
function sweepOne(path: string, opts: SweepOptions): RepoSweep {
  const result = sweep([path], opts)
  expect(result.repos).toHaveLength(1)
  return result.repos[0]!
}

/** Assert `fn` throws a {@link RepoCleanerError} with `code`, and return it. */
function refusal(fn: () => unknown, code: RepoCleanerError['code']): RepoCleanerError {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(RepoCleanerError)
  expect((caught as RepoCleanerError).code).toBe(code)
  return caught as RepoCleanerError
}

describe('sweep', () => {
  test('discovers the repository and its default branch', () => {
    const swept = sweepOne(root, { cwd: root })
    expect(swept.error).toBeNull()
    expect(swept.repo?.mainBranch).toBe('main')
    expect(swept.repo?.remote).toBeNull()
    expect(swept.repo?.provider).toBeNull()
  })

  test('a branch merged into main is deletable on ancestry alone', () => {
    const swept = sweepOne(root, { cwd: root })
    const branch = rowsOf(swept.rows, 'branch').get('merged-branch')
    expect(branch?.id).toBe('branch:merged-branch')
    expect(branch?.verdict).toBe('delete')
    expect(branch?.action).toBe('delete')
    expect(branch?.why).toBe('fully merged into main')
    const sha = git(['rev-parse', 'merged-branch'], root)
    expect(branch?.commands).toEqual([`git update-ref -d refs/heads/merged-branch ${sha}`])
    expect(branch?.evidence.ancestorOfRemoteMain).toBe(true)
    // No remote, so the local default branch is the measure.
    expect(branch?.evidence.landedAgainst).toBe('main')
  })

  test('a diverged branch with no other signal is left for a person', () => {
    const swept = sweepOne(root, { cwd: root })
    const branch = rowsOf(swept.rows, 'branch').get('live-branch')
    expect(branch?.verdict).toBe('review')
    // A review row carries the command of its action; it runs only when picked.
    expect(branch?.action).toBe('delete')
    expect(branch?.commands).toEqual([
      localDeleteCommand('live-branch', git(['rev-parse', 'live-branch'], root)),
    ])
    // Notes, not a sentence: a host appends its own before rendering.
    expect(branch!.notes.length).toBeGreaterThan(1)
  })

  test('the default branch and branches held by a worktree are kept', () => {
    const swept = sweepOne(root, { cwd: root })
    const branches = rowsOf(swept.rows, 'branch')
    expect(branches.get('main')?.verdict).toBe('keep')
    expect(branches.get('main')?.why).toBe('default branch')
    expect(branches.get('wt-clean')?.verdict).toBe('keep')
    expect(branches.get('wt-clean')?.why).toBe(
      'checked out in a worktree (handle via that worktree)',
    )
  })

  test('a worktree with uncommitted work is never proposed for deletion outright', () => {
    const swept = sweepOne(root, { cwd: root })
    const path = join(root, 'wt', 'dirty')
    const dirty = rowsOf(swept.rows, 'worktree').get(path)
    expect(dirty?.id).toBe(`worktree:${path}`)
    expect(dirty?.verdict).toBe('review')
    expect(dirty?.evidence.dirtyFiles).toBe(1)
    // Its remove is forced, so it runs only when picked and allowed discard-changes.
    expect(dirty?.action).toBe('remove')
    expect(dirty?.risks).toContain('discard-changes')
    expect(dirty?.commands).toEqual([worktreeRemoveCommand(root, path, { force: true })])
  })

  test("the caller's own worktree is kept", () => {
    const cwd = join(root, 'wt', 'clean')
    const swept = sweepOne(root, { cwd })
    expect(rowsOf(swept.rows, 'worktree').get(cwd)?.why).toBe("current session's worktree")
  })

  test('a caller in a subdirectory whose name starts with `..` is still in its worktree', () => {
    const cwd = join(root, 'wt', 'clean', '..scratch')
    mkdirSync(cwd)
    const swept = sweepOne(root, { cwd })
    expect(rowsOf(swept.rows, 'worktree').get(join(root, 'wt', 'clean'))?.why).toBe(
      "current session's worktree",
    )
  })

  test('a caller who reaches its worktree through a symlink is still in its worktree', () => {
    const link = join(root, 'link-to-clean')
    symlinkSync(join(root, 'wt', 'clean'), link)
    const swept = sweepOne(root, { cwd: link })
    expect(rowsOf(swept.rows, 'worktree').get(join(root, 'wt', 'clean'))?.why).toBe(
      "current session's worktree",
    )
  })

  test('a caller in a sibling whose name extends the worktree name is not in the worktree', () => {
    const cwd = join(root, 'wt', 'clean-old')
    mkdirSync(cwd, { recursive: true })
    const swept = sweepOne(root, { cwd })
    expect(rowsOf(swept.rows, 'worktree').get(join(root, 'wt', 'clean'))?.why).not.toBe(
      "current session's worktree",
    )
  })

  test('a caller who followed a symlink out of its worktree is not in the worktree', () => {
    const outside = join(root, 'outside-dir')
    mkdirSync(outside, { recursive: true })
    const link = join(root, 'wt', 'clean', 'escape-link')
    symlinkSync(outside, link)
    try {
      const swept = sweepOne(root, { cwd: link })
      expect(rowsOf(swept.rows, 'worktree').get(join(root, 'wt', 'clean'))?.why).not.toBe(
        "current session's worktree",
      )
    } finally {
      unlinkSync(link) // an untracked file would make the shared worktree dirty
    }
  })

  test('a caller whose cwd goes up through a symlink is judged by where it really is', () => {
    const clean = join(root, 'wt', 'clean')
    mkdirSync(join(clean, 'deep'), { recursive: true })
    mkdirSync(join(clean, 'sub'), { recursive: true })
    symlinkSync(join(clean, 'deep'), join(root, 'deep-link'))
    // `<root>/sub` (the text-folded answer) does not exist; the real one is `<clean>/sub`.
    const cwd = `${root}/deep-link/../sub`
    const swept = sweepOne(root, { cwd })
    expect(rowsOf(swept.rows, 'worktree').get(clean)?.why).toBe("current session's worktree")
  })

  test('a caller whose cwd no longer exists, below a symlinked parent, is still placed', () => {
    const clean = join(root, 'wt', 'clean')
    const via = join(root, 'link-to-clean-2')
    symlinkSync(clean, via)
    const cwd = join(via, 'gone')
    const swept = sweepOne(root, { cwd })
    expect(rowsOf(swept.rows, 'worktree').get(clean)?.why).toBe("current session's worktree")
  })

  test('a relative cwd that does not exist is placed against the process cwd', () => {
    const clean = join(root, 'wt', 'clean')
    const before = process.cwd()
    process.chdir(join(root, 'wt'))
    try {
      const swept = sweepOne(root, { cwd: join('clean', 'gone') })
      expect(rowsOf(swept.rows, 'worktree').get(clean)?.why).toBe("current session's worktree")
    } finally {
      process.chdir(before)
    }
  })

  test('an empty cwd means the process cwd and pins that worktree', () => {
    const clean = join(root, 'wt', 'clean')
    const before = process.cwd()
    process.chdir(clean)
    try {
      const swept = sweepOne(root, { cwd: '' })
      expect(rowsOf(swept.rows, 'worktree').get(clean)?.why).toBe("current session's worktree")
    } finally {
      process.chdir(before)
    }
  })

  test('each row names the risks its delete carries', () => {
    const swept = sweepOne(root, { cwd: root })
    const branches = rowsOf(swept.rows, 'branch')
    const worktrees = rowsOf(swept.rows, 'worktree')

    expect(branches.get('merged-branch')?.risks).toEqual([])
    const live = branches.get('live-branch')
    expect(live?.risks).toEqual(['abandon-unmerged'])
    expect(live?.evidence.uniqueCommits).toBe(1)

    expect(worktrees.get(join(root, 'wt', 'dirty'))?.risks).toEqual(['discard-changes'])
    expect(worktrees.get(join(root, 'wt', 'dirty'))?.why).toBe('1 dirty file')
    const ahead = worktrees.get(join(root, 'wt', 'ahead'))
    expect(ahead?.risks).toEqual(['abandon-unmerged'])
    expect(ahead?.evidence.uniqueCommits).toBe(1)
    expect(ahead?.why).toBe(`1 commit ahead of ${ahead?.evidence.compareAgainst}`)
    expect(worktrees.get(join(root, 'wt', 'clean'))?.risks).toEqual([])
  })

  test('rows kept for structure are not deletable', () => {
    const swept = sweepOne(root, { cwd: join(root, 'wt', 'clean') })
    const branches = rowsOf(swept.rows, 'branch')
    const worktrees = rowsOf(swept.rows, 'worktree')
    expect(branches.get('main')?.action).toBeNull()
    expect(branches.get('wt-clean')?.action).toBeNull()
    expect(worktrees.get(root)?.action).toBeNull()
    expect(worktrees.get(join(root, 'wt', 'clean'))?.action).toBeNull()
    expect(branches.get('live-branch')!.action).not.toBeNull()
    for (const row of swept.rows.filter((r) => r.action === null)) expect(row.risks).toEqual([])
  })

  test('only selects kinds', () => {
    const swept = sweepOne(root, { cwd: root, only: ['worktree'] })
    expect(new Set(swept.rows.map((row) => row.kind))).toEqual(new Set(['worktree']))
  })

  test('a path that is not a repository is an error row, not a throw', () => {
    // `sweep` resolves a container to the checkouts under it, so the per-repo
    // engine is what meets a path that is no repository.
    const swept = sweepRepo(container, {
      only: ['worktree', 'branch'],
      remotes: [],
      provider: 'none',
      fetch: [],
      cwd: container,
    })
    expect(swept.error).toContain('not a git repository')
    expect(swept.rows).toEqual([])
  })

  test('the sweep mutates nothing', () => {
    const before = git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/'], root)
    const beforeStatus = git(['status', '--porcelain'], root)
    sweep([root], { cwd: root })
    expect(git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/'], root)).toBe(before)
    expect(git(['status', '--porcelain'], root)).toBe(beforeStatus)
  })
})

describe('workPhrase', () => {
  const none = {
    dirtyFiles: 0,
    submoduleDirtyFiles: 0,
    dirtySubmodules: [],
    ahead: 0,
    against: 'origin/main',
    submoduleWork: '',
  }

  test('leaves out a count of zero', () => {
    expect(workPhrase({ ...none, ahead: 1 })).toBe('1 commit ahead of origin/main')
    expect(workPhrase({ ...none, dirtyFiles: 1 })).toBe('1 dirty file')
  })

  test('says one and many', () => {
    expect(workPhrase({ ...none, dirtyFiles: 3, ahead: 2 })).toBe(
      '3 dirty files, 2 commits ahead of origin/main',
    )
  })

  test('names the submodules that hold dirty files', () => {
    const one = { submoduleDirtyFiles: 1, dirtySubmodules: ['sub'] }
    expect(workPhrase({ ...none, ...one })).toBe('1 dirty file in submodule sub')
    expect(workPhrase({ ...none, ...one, dirtyFiles: 2 })).toBe('2 dirty files, 1 in submodule sub')
    expect(
      workPhrase({ ...none, submoduleDirtyFiles: 4, dirtySubmodules: ['a', 'b'], ahead: 1 }),
    ).toBe('4 dirty files in submodules a, b, 1 commit ahead of origin/main')
  })

  test('says a count it could not make is not known', () => {
    expect(workPhrase({ ...none, dirtyFiles: 1, unresolved: 'origin/main' })).toBe(
      '1 dirty file, commits ahead of origin/main not known: origin/main does not resolve',
    )
  })

  test("a submodule's unpushed work alone, and after the counts", () => {
    const submoduleWork = 'submodule sub (1 unpushed commit)'
    expect(workPhrase({ ...none, submoduleWork })).toBe(
      'unpushed work in submodule sub (1 unpushed commit)',
    )
    expect(workPhrase({ ...none, ahead: 2, submoduleWork })).toBe(
      '2 commits ahead of origin/main; unpushed work in submodule sub (1 unpushed commit)',
    )
  })
})

describe('contradictory options', () => {
  const url = 'https://example.invalid/acme/widget.git'

  /** Both `sweptWith` and `sweep` refuse `targets` with `opts` as a conflict, before reading anything. */
  function refusesBoth(targets: string[], opts: SweepOptions): void {
    refusal(() => sweptWith(targets, opts), 'conflict')
    refusal(() => sweep(targets, opts), 'conflict')
  }

  test('offline without remote', () => {
    refusesBoth([root], { cwd: root, offline: true })
  })

  test('a provider without remote is taken: local rows use it too', () => {
    expect(sweptWith([root], { cwd: root })).toMatchObject({ remotes: [], provider: 'auto' })
    for (const provider of ['github', 'none'] as const) {
      expect(sweptWith([root], { cwd: root, provider })).toMatchObject({ remotes: [], provider })
    }
  })

  test('remote with an only that leaves remote out', () => {
    refusesBoth([root], { cwd: root, remotes: [''], only: ['branch'] })
    refusesBoth([root], { cwd: root, remotes: [''], only: ['worktree', 'branch'] })
  })

  test('a URL target mixed with a path target', () => {
    refusesBoth([url, root], { cwd: root })
  })

  test('a URL target with only worktree', () => {
    refusesBoth([url], { cwd: root, only: ['worktree'] })
    refusesBoth([url], { cwd: root, only: ['branch', 'remote'] })
  })

  test('a URL target with branch or offline', () => {
    refusesBoth([url], { cwd: root, branch: 'feature' })
    refusesBoth([url], { cwd: root, offline: true })
  })

  test('branch with two targets', () => {
    refusesBoth([root, join(container, 'alpha')], { cwd: root, branch: 'live-branch' })
  })

  test('branch equal to the default branch', () => {
    const err = refusal(() => sweep([root], { cwd: root, branch: 'main' }), 'conflict')
    expect(err.message).toContain('default branch')
  })

  test('only remote implies remote', () => {
    const asked = { cwd: root, only: ['remote'] as Kind[], provider: 'none' as const }
    expect(sweptWith([root], asked)).toMatchObject({ remotes: [''], only: ['remote'] })
    const swept = sweep([root], asked)
    expect(swept.options.remotes).toEqual([''])
    expect(swept.options.only).toEqual(['remote'])
    expect(swept.repos[0]?.error).toBeNull()
  })
})

describe('inspectWorktree', () => {
  test('returns the worktree row a sweep makes', () => {
    const path = join(root, 'wt', 'dirty')
    const row = inspectWorktree(path, { cwd: root })
    expect(row.kind).toBe('worktree')
    expect(row.id).toBe(`worktree:${path}`)
    expect(row.verdict).toBe('review')
    expect(row.evidence.dirtyFiles).toBe(1)
    expect(row).toEqual(rowsOf(sweepOne(root, { cwd: root }).rows, 'worktree').get(path))
  })

  test('throws not-found for a path that is not a worktree', () => {
    // In the repository, but no worktree of it.
    refusal(() => inspectWorktree(join(root, 'wt'), { cwd: root }), 'not-found')
    // In no repository at all.
    refusal(() => inspectWorktree(join(container, 'not-a-repo'), { cwd: root }), 'not-found')
  })
})

describe('counts', () => {
  test("each repository's counts match its rows, and the sweep's add them up", () => {
    const swept = sweep([root, container], { cwd: root })
    expect(swept.repos).toHaveLength(3)
    for (const repo of swept.repos) {
      for (const kind of KINDS) {
        const rows = repo.rows.filter((r) => r.kind === kind)
        const bucket = repo.counts[kind]
        expect(bucket.total).toBe(rows.length)
        expect(bucket.merged).toBe(rows.filter((r) => r.evidence.merged === true).length)
        expect(bucket.prune).toBe(
          rows.filter((r) => r.verdict === 'delete' && r.action === 'prune').length,
        )
        expect(bucket.delete).toBe(
          rows.filter((r) => r.verdict === 'delete' && r.action !== 'prune').length,
        )
        for (const verdict of ['review', 'blocked', 'keep'] as const) {
          expect(bucket[verdict]).toBe(rows.filter((r) => r.verdict === verdict).length)
        }
        expect(bucket.delete + bucket.prune + bucket.review + bucket.blocked + bucket.keep).toBe(
          bucket.total,
        )
      }
    }
    for (const kind of KINDS) {
      for (const key of Object.keys(swept.counts[kind]) as (keyof Bucket)[]) {
        expect(swept.counts[kind][key]).toBe(
          swept.repos.reduce((n, r) => n + r.counts[kind][key], 0),
        )
      }
    }
    const rootCounts = swept.repos.find((r) => r.repo?.root === root)!.counts
    expect(rootCounts.branch.delete).toBeGreaterThanOrEqual(1)
    expect(rootCounts.worktree.review).toBeGreaterThanOrEqual(2)
    expect(rootCounts.remote.total).toBe(0)
    const json = JSON.parse(renderJson(swept)) as { counts: unknown; totals: Bucket }
    expect(json.counts).toEqual(swept.counts)
    expect(json.totals).toEqual(totalOf(swept.counts))
  })
})

describe('worktree blockers', () => {
  let parent: string
  let wt: (name: string) => string
  let swept: RepoSweep
  let rows: Map<string, RowOf<'worktree'>>
  let checkout: string
  let gh: CommandRunner

  beforeAll(() => {
    parent = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-blockers-')))
    const { checkout: fx } = makeOriginAndCheckout({ parent })
    checkout = fx.dir
    wt = (name) => join(checkout, 'wt', name)
    const tip = fx.commit('main: tracked', {
      'tracked.txt': 'x\n',
      'lib/deep/tracked.txt': 'x\n',
      'swapped.txt': 'x\n',
      '.gitignore': 'ignored/\n',
    })
    git(['push', '-q', 'origin', 'main'], checkout)

    // Each worktree is clean at main's tip with a merged PR, so only its
    // blocker stands between it and removal.
    for (const name of ['locked', 'hidden', 'nested', 'shared']) {
      git(['worktree', 'add', '-q', '-b', `wt-${name}`, wt(name), 'main'], checkout)
    }
    git(['worktree', 'lock', '--reason', 'test', wt('locked')], checkout)
    git(['update-index', '--skip-worktree', 'tracked.txt'], wt('hidden'))
    writeFileSync(join(wt('hidden'), 'tracked.txt'), 'edited\n', 'utf-8')
    git(['init', '-q', join(wt('nested'), 'ignored')], checkout)
    git(['init', '-q', join(wt('nested'), 'untracked/deep/inner')], checkout)
    git(['init', '-q', join(wt('nested'), 'untracked/ignored')], checkout)
    git(['init', '-q', join(wt('nested'), 'lib')], checkout)
    git(['init', '-q', join(wt('nested'), 'lib/deep')], checkout)
    // In the place of a tracked file: git shows ` D swapped.txt`.
    rmSync(join(wt('nested'), 'swapped.txt'))
    git(['init', '-q', join(wt('nested'), 'swapped.txt')], checkout)
    // `-f`: git refuses a branch already checked out elsewhere without it.
    git(['worktree', 'add', '-q', '-f', wt('shared-2'), 'wt-shared'], checkout)
    // `worktree prune` skips a locked entry, so a missing directory is no excuse.
    git(['worktree', 'add', '-q', '-b', 'wt-gone', wt('gone'), 'main'], checkout)
    git(['worktree', 'lock', wt('gone')], checkout)
    rmSync(wt('gone'), { recursive: true, force: true })

    gh = cannedGh(
      ['locked', 'hidden', 'nested', 'shared'].map((name, i) => ({
        number: i + 1,
        state: 'MERGED' as const,
        headRefName: `wt-${name}`,
        headRefOid: tip,
      })),
    )
    // The fixture's remote is a local path, so name the provider: `auto` asks none.
    swept = sweepOne(checkout, {
      cwd: checkout,
      gh,
      provider: 'github',
      remotes: [''],
      offline: true,
    })
    expect(swept.error).toBeNull()
    rows = rowsOf(swept.rows, 'worktree')
  }, HOOK_TIMEOUT_MS)

  afterAll(() => rmSync(parent, { recursive: true, force: true }), HOOK_TIMEOUT_MS)

  const blockersOf = (path: string) => rows.get(path)?.blockers

  test('a locked worktree is held back, with its reason', () => {
    const locked = rows.get(wt('locked'))
    expect(locked?.verdict).toBe('blocked')
    expect(locked?.blockers).toEqual(['locked-worktree'])
    expect(locked?.evidence.lockReason).toBe('test')
    expect(locked?.why).toBe('blocked: locked-worktree')
  })

  test('an edit hidden by skip-worktree is not reported clean', () => {
    const hidden = rows.get(wt('hidden'))
    expect(hidden?.verdict).toBe('blocked')
    expect(hidden?.evidence.dirtyFiles).toBe(0)
    expect(hidden?.blockers).toEqual(['hidden-index-flags'])
    expect(hidden?.evidence.hiddenIndexFlags).toBe(1)
    expect(hidden?.evidence.hiddenIndexPaths).toEqual(['tracked.txt'])
  })

  test('a repository inside an ignored, untracked or tracked directory is found', () => {
    expect(blockersOf(wt('nested'))).toEqual(['nested-repository'])
    expect([...(rows.get(wt('nested'))?.evidence.nestedRepositories ?? [])].sort()).toEqual([
      'ignored/',
      'lib/',
      'lib/deep/',
      'swapped.txt/',
      'untracked/deep/inner/',
      'untracked/ignored/',
    ])
  })

  test('a branch checked out twice blocks both worktrees, each naming the other', () => {
    for (const [self, other] of [
      ['shared', 'shared-2'],
      ['shared-2', 'shared'],
    ] as const) {
      expect(blockersOf(wt(self))).toEqual(['branch-in-other-worktree'])
      expect(rows.get(wt(self))?.evidence.otherWorktrees).toEqual([wt(other)])
    }
  })

  test('a blocked row proposes no command and says what to do', () => {
    for (const name of ['locked', 'hidden', 'nested', 'shared', 'shared-2']) {
      const row = rows.get(wt(name))
      expect(row?.verdict).toBe('blocked')
      expect(row?.commands).toEqual([])
      expect(row?.notes.length).toBe(1)
    }
    expect(rows.get(wt('locked'))?.notes[0]).toContain('git worktree unlock')
  })

  test('a blocked row is not deletable', () => {
    for (const name of ['locked', 'hidden', 'nested', 'shared', 'shared-2', 'gone']) {
      expect(rows.get(wt(name))?.action).toBeNull()
    }
  })

  test('a locked worktree with no directory is held back, not pruned', () => {
    const gone = rows.get(wt('gone'))
    expect(gone?.evidence.onDisk).toBe(false)
    expect(gone?.verdict).toBe('blocked')
    expect(gone?.blockers).toEqual(['locked-worktree'])
    expect(gone?.commands).toEqual([])
  })

  test('the text report prints what to do under a blocked row', () => {
    const text = renderRepo(swept)
    expect(text).toContain('blocked: locked-worktree')
    expect(text).toContain(`git worktree unlock ${wt('locked')}`)
  })

  test('a branch-scoped sweep keeps the branch of a blocked worktree pinned', () => {
    const scoped = (branch: string): RepoSweep =>
      sweepOne(checkout, {
        cwd: checkout,
        gh,
        provider: 'github',
        remotes: [''],
        offline: true,
        branch,
      })
    for (const name of ['locked', 'shared']) {
      const one = scoped(`wt-${name}`)
      expect(one.error).toBeNull()
      const local = rowsOf(one.rows, 'branch').get(`wt-${name}`)
      expect(local).toBeDefined()
      expect(local?.action).toBeNull()
      expect(local?.commands).toEqual([])
    }
    const shared = scoped('wt-shared')
    const worktrees = shared.rows.filter((row) => row.kind === 'worktree')
    expect(worktrees.length).toBeGreaterThan(0)
    for (const row of worktrees) {
      expect(row.blockers).toEqual(['branch-in-other-worktree'])
    }
  })
})

describe('resolveEntries', () => {
  test('a checkout resolves to itself', () => {
    const resolution = resolveEntries([root], { git: new Git(root) })
    expect(resolution.repos).toEqual([root])
    expect(resolution.unresolved).toEqual([])
  })

  test('a container resolves to the checkouts under it', () => {
    const resolution = resolveEntries([container], { git: new Git(container) })
    expect(resolution.repos).toEqual([join(container, 'alpha'), join(container, 'beta')].sort())
  })

  test('a worktree collapses into the repository it belongs to', () => {
    const resolution = resolveEntries([join(root, 'wt', 'clean'), root], { git: new Git(root) })
    expect(resolution.repos).toEqual([root])
  })

  test('an entry that names nothing is reported, not dropped', () => {
    const missing = join(container, 'absent')
    const resolution = resolveEntries([missing, join(container, 'not-a-repo')], {
      git: new Git(container),
    })
    expect(resolution.repos).toEqual([])
    expect(resolution.unresolved).toEqual([
      { entry: missing, reason: 'not a directory' },
      { entry: join(container, 'not-a-repo'), reason: 'no git checkouts under it' },
    ])
  })

  test('reports what the search cost, and nothing for an entry that is a checkout', () => {
    const searched = resolveEntries([container], { git: new Git(container) })
    expect(searched.scan.containers).toBe(1)
    expect(searched.scan.checkoutsFound).toBeGreaterThanOrEqual(2)
    expect(searched.scan.directoriesScanned).toBeGreaterThan(0)

    const direct = resolveEntries([root], { git: new Git(root) })
    expect(direct.scan).toEqual({
      containers: 0,
      directoriesScanned: 0,
      depthLimited: 0,
      checkoutsFound: 0,
    })
  })

  test('no entries means no repositories — nothing fans out on its own', () => {
    expect(resolveEntries([], { git: new Git(root) }).repos).toEqual([])
  })

  describe('maxDepth', () => {
    let deep: string
    // A checkout three levels below `deep` and one four levels below it.
    const three = () => join(deep, 'a', 'b', 'three')
    const four = () => join(deep, 'a', 'b', 'c', 'four')

    beforeAll(() => {
      deep = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-deep-')))
      for (const dir of [three(), four()]) {
        mkdirSync(dir, { recursive: true })
        makeGitFixture({ dir, initialBranch: 'main' })
        writeFileSync(join(dir, 'README.md'), '# deep\n', 'utf-8')
        commit(dir, 'initial commit')
      }
    }, HOOK_TIMEOUT_MS)

    afterAll(() => rmSync(deep, { recursive: true, force: true }), HOOK_TIMEOUT_MS)

    test(`finds a checkout ${DEFAULT_MAX_DEPTH} levels down by default, and counts what it left`, () => {
      expect(DEFAULT_MAX_DEPTH).toBe(3)
      const found = resolveEntries([deep], { git: new Git(deep) })
      expect(found.repos).toEqual([three()])
      expect(found.scan.depthLimited).toBe(1)
      expect(renderScan(found)).toContain('--max-depth looks deeper')
    })

    test('a larger maxDepth finds deeper checkouts', () => {
      const found = resolveEntries([deep], { git: new Git(deep), maxDepth: 4 })
      expect(found.repos).toEqual([three(), four()].sort())
      expect(found.scan.depthLimited).toBe(0)
    })

    test('a smaller one stops sooner', () => {
      const found = resolveEntries([deep], { git: new Git(deep), maxDepth: 2 })
      expect(found.repos).toEqual([])
      expect(found.unresolved).toEqual([{ entry: deep, reason: 'no git checkouts under it' }])
    })

    test('sweep passes it through', () => {
      const result = sweep([deep], { cwd: deep, maxDepth: 4 })
      expect(result.repos.map((r) => r.path).sort()).toEqual([three(), four()].sort())
    })

    test('anything but a whole number, 1 or more, is refused', () => {
      for (const maxDepth of [0, -1, 2.5, Number.NaN]) {
        refusal(() => resolveEntries([deep], { git: new Git(deep), maxDepth }), 'bad-input')
      }
    })
  })
})

describe('no target (#680)', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-bare-')))
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  function checkout(dir: string): string {
    mkdirSync(dir, { recursive: true })
    makeGitFixture({ dir, initialBranch: 'main' })
    writeFileSync(join(dir, 'README.md'), '# fixture\n', 'utf-8')
    commit(dir, 'initial commit')
    return dir
  }
  /** `dir/src/lib`, holding a file `dir`'s checkout tracks. */
  const subdir = (dir: string, depth: string[] = []): string => {
    const inner = join(dir, 'src', 'lib', ...depth)
    mkdirSync(inner, { recursive: true })
    writeFileSync(join(inner, 'index.ts'), 'export {}\n', 'utf-8')
    commit(dir, 'add src')
    return join(dir, 'src', 'lib')
  }
  // `depth` builds a tree below `src/lib`; the directory returned is always `src/lib`.

  test('from a subdirectory of a checkout, sweeps that checkout', () => {
    const app = checkout(join(home, 'app'))
    const result = sweep([], { cwd: subdir(app) })
    expect(result.repos.map((r) => r.repo?.root)).toEqual([app])
    expect(result.unresolved).toEqual([])
  })

  test("from a subdirectory of a linked worktree, sweeps the worktree's repository", () => {
    const app = checkout(join(home, 'wt-app'))
    const wt = join(home, 'wt-app-feature')
    git(['worktree', 'add', '-q', '-b', 'feature', wt, 'main'], app)
    const result = sweep([], { cwd: subdir(wt) })
    expect(result.repos.map((r) => r.repo?.root)).toEqual([app])
  })

  test('a directory of checkouts inside a checkout of its own still sweeps the ones below it', () => {
    // A home directory kept in git, with projects below it.
    const dotfiles = checkout(join(home, 'dotfiles-home'))
    const projects = join(dotfiles, 'Developer')
    const alpha = checkout(join(projects, 'alpha'))
    const beta = checkout(join(projects, 'beta'))
    const result = sweep([], { cwd: projects })
    expect(result.repos.map((r) => r.repo?.root).sort()).toEqual([alpha, beta])
  })

  test('a tracked subdirectory whose tree runs past the search limit still sweeps its checkout', () => {
    const app = checkout(join(home, 'deep-app'))
    const inner = subdir(app, ['a', 'b', 'c', 'd'])
    // The search below src/lib stops at the depth limit, finding nothing.
    expect(resolveEntries([inner], { git: new Git(inner) }).scan.depthLimited).toBeGreaterThan(0)
    const result = sweep([], { cwd: inner })
    expect(result.repos.map((r) => r.repo?.root)).toEqual([app])
  })

  test('a directory its checkout does not track is reported, not widened', () => {
    // A home directory kept in git, whose projects sit past the search limit.
    const dotfiles = checkout(join(home, 'deep-home'))
    const projects = join(dotfiles, 'Developer')
    checkout(join(projects, 'a', 'b', 'c', 'too-deep'))
    const result = sweep([], { cwd: projects })
    expect(result.repos).toEqual([])
    expect(result.scan.depthLimited).toBeGreaterThan(0)
    expect(result.unresolved).toEqual([{ entry: projects, reason: 'no git checkouts under it' }])
  })

  test('checkouts found below that cannot be read are reported, not widened', () => {
    const app = checkout(join(home, 'broken-app'))
    const projects = subdir(app)
    const broken = join(projects, 'broken')
    mkdirSync(broken, { recursive: true })
    writeFileSync(join(broken, '.git'), 'gitdir: /nowhere\n', 'utf-8')
    const result = sweep([], { cwd: projects })
    expect(result.repos).toEqual([])
    expect(result.scan.checkoutsFound).toBe(1)
    expect(result.unresolved).toEqual([{ entry: projects, reason: 'no git checkouts under it' }])
  })

  test('when git cannot read the checkout around, the report says so', () => {
    const fake = join(home, 'fake')
    mkdirSync(fake)
    writeFileSync(join(fake, '.git'), 'gitdir: /nowhere\n', 'utf-8')
    const result = sweep([], { cwd: subdir(fake) })
    expect(result.repos).toEqual([])
    // Not "no git checkouts under it", which would hide why.
    expect(result.unresolved).toEqual([{ entry: fake, reason: 'not a readable git checkout' }])
  })

  test('from a directory in no checkout, searches below it as before', (ctx) => {
    if (checkoutRoot(home) !== null) ctx.skip('the temp directory is inside a git checkout here')
    const empty = join(home, 'empty')
    mkdirSync(empty)
    const result = sweep([], { cwd: empty })
    expect(result.repos).toEqual([])
    expect(result.unresolved).toEqual([{ entry: empty, reason: 'no git checkouts under it' }])
  })

  test('a subdirectory named as a target is read as written: searched, not widened', () => {
    const app = checkout(join(home, 'named'))
    const inner = subdir(app)
    const result = sweep([inner], { cwd: home })
    expect(result.repos).toEqual([])
    expect(result.unresolved).toEqual([{ entry: inner, reason: 'no git checkouts under it' }])
  })
})

describe('duplicate checkouts', () => {
  const remoteUrl = 'https://github.com/acme/dup.git'

  const dupHome = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-dups-')))
  afterAll(() => rmSync(dupHome, { recursive: true, force: true }))

  function clone(name: string): string {
    const dir = join(dupHome, name)
    mkdirSync(dir, { recursive: true })
    makeGitFixture({ dir, initialBranch: 'main' })
    writeFileSync(join(dir, 'README.md'), `# ${name}\n`, 'utf-8')
    commit(dir, 'initial commit')
    git(['remote', 'add', 'origin', remoteUrl], dir)
    return dir
  }

  test('two clones of one remote are reported with both roots', () => {
    const first = clone('dup-one')
    const second = clone('dup-two')
    const result = sweep([dupHome], { cwd: root, provider: 'none' })
    expect(result.duplicates).toEqual([{ slug: 'acme/dup', roots: [first, second] }])
    expect(renderText(result).startsWith('Duplicate checkouts\n  acme/dup\n')).toBe(true)
    const json = JSON.parse(renderJson(result)) as { duplicates: unknown[] }
    expect(json.duplicates).toHaveLength(1)
  })

  test('a clone and its linked worktree are not duplicates', () => {
    const dir = clone('solo')
    git(['worktree', 'add', '-b', 'solo-wt', join(dir, 'wt'), 'main'], dir)
    const result = sweep([dir, join(dir, 'wt')], { cwd: root, provider: 'none' })
    expect(result.duplicates).toEqual([])
    expect(renderText(result)).not.toContain('Duplicate checkouts')
  })

  test('one owner/name on two hosts is not a duplicate', () => {
    const github = clone('host-github')
    const forge = clone('host-forge')
    git(['remote', 'set-url', 'origin', 'git@forge.example:acme/dup.git'], forge)
    const result = sweep([github, forge], { cwd: root, provider: 'none' })
    expect(result.duplicates).toEqual([])
    expect(result.repos.map((r) => r.repo?.slug).sort()).toEqual([
      'acme/dup',
      'forge.example/acme/dup',
    ])
  })
})

describe('rendering', () => {
  test('text names every repository and counts the verdicts', () => {
    const absent = join(container, 'absent')
    const result = sweep([root, container, absent], { cwd: root })
    const text = renderText(result)
    expect(text).toContain(root)
    expect(text).toContain(join(container, 'alpha'))
    expect(text).toContain('merged-branch')
    expect(text).toContain('needs --allow abandon-unmerged (drops 1 commit)')
    expect(text).toContain('unresolved')
    expect(text).toMatch(
      /\d+ to delete, \d+ to review, across 3 repositories \(1 target unresolved\)\./,
    )
    expect(text.endsWith('\n')).toBe(true)
  })

  test('the search is summarised when there was one, and silent when there was not', () => {
    const searched = sweep([container], { cwd: root })
    expect(renderScan(searched)).toMatch(
      /^searched 1 target: \d+ directories read, \d+ checkouts found\./,
    )
    expect(renderText(searched)).toContain('searched 1 target:')

    const direct = sweep([root], { cwd: root })
    expect(renderScan(direct)).toBeNull()
    expect(renderText(direct)).not.toContain('searched')
  })

  test('keep rows are hidden unless asked for', () => {
    const result = sweep([root], { cwd: root })
    expect(renderText(result)).not.toContain('default branch')
    expect(renderText(result, { all: true })).toContain('default branch')
  })

  test('json carries the evidence and the notes', () => {
    const result = sweep([root], { cwd: root })
    const parsed = JSON.parse(renderJson(result)) as {
      repos: Array<{
        rows: Array<{
          id: string
          evidence: Record<string, unknown>
          notes: string[]
        }>
      }>
      totals: Bucket
    }
    const live = parsed.repos[0]!.rows.find((row) => row.id === 'branch:live-branch')!
    expect(live.evidence['ancestorOfRemoteMain']).toBe(false)
    // The notes stay a list, so a program can read them one by one.
    const swept = rowsOf(result.repos[0]!.rows, 'branch').get('live-branch')!
    expect(live.notes).toEqual(swept.notes)
    expect(live.notes.length).toBeGreaterThan(1)
    expect(parsed.totals.delete).toBeGreaterThan(0)
  })
})

// ── ancestry against the remote default ───────────────────────────────────

describe('ancestry against the remote default branch', () => {
  let parent: string

  beforeAll(() => {
    parent = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-remote-main-')))
  }, HOOK_TIMEOUT_MS)

  afterAll(() => rmSync(parent, { recursive: true, force: true }), HOOK_TIMEOUT_MS)

  const branchOff = (checkout: string, name: string): void => {
    git(['checkout', '-q', '-b', name, 'main'], checkout)
    commit(checkout, `${name}: work`)
    git(['checkout', '-q', 'main'], checkout)
  }

  test('a branch merged only into an unpushed local main is not deletable', () => {
    const { checkout } = makeOriginAndCheckout({ parent })
    branchOff(checkout.dir, 'unpushed')
    git(['merge', '-q', '--no-ff', '-m', 'Merge unpushed', 'unpushed'], checkout.dir)
    const swept = sweepOne(checkout.dir, { cwd: checkout.dir })
    const branch = rowsOf(swept.rows, 'branch').get('unpushed')
    expect(branch?.verdict).toBe('review')
    expect(branch?.evidence.ancestorOfRemoteMain).toBe(false)
    expect(branch?.evidence.landedAgainst).toBe('origin/main')
  })

  test('a branch reachable from origin/main is deletable', () => {
    const { origin, checkout } = makeOriginAndCheckout({ parent })
    // The origin is not bare; detach it so a push to its `main` is accepted.
    git(['checkout', '-q', '--detach'], origin.dir)
    branchOff(checkout.dir, 'pushed')
    git(['merge', '-q', '--no-ff', '-m', 'Merge pushed', 'pushed'], checkout.dir)
    git(['push', '-q', 'origin', 'main'], checkout.dir)
    const swept = sweepOne(checkout.dir, { cwd: checkout.dir })
    const branch = rowsOf(swept.rows, 'branch').get('pushed')
    expect(branch?.verdict).toBe('delete')
    expect(branch?.why).toBe('fully merged into origin/main')
    expect(branch?.evidence.landedAgainst).toBe('origin/main')
  })

  test('a missing remote default branch leaves ancestry unknown', () => {
    const { checkout } = makeOriginAndCheckout({ parent })
    branchOff(checkout.dir, 'orphaned')
    git(['update-ref', '-d', 'refs/remotes/origin/main'], checkout.dir)
    const swept = sweepOne(checkout.dir, { cwd: checkout.dir })
    const branch = rowsOf(swept.rows, 'branch').get('orphaned')
    expect(branch?.verdict).toBe('review')
    expect(branch?.evidence.ancestorOfRemoteMain).toBeNull()
    expect(branch?.notes[0]).toContain('was not found')
    // Counted against the local `main` instead, and said so.
    expect(branch?.evidence.uniqueCommits).toBe(1)
    expect(branch?.evidence.uniqueCommitsAgainst).toBe('main')
    expect(branch?.notes[1]).toBe(
      'Counted 1 commit not on the local `main` instead, which may be behind or ahead of `origin/main`.',
    )
    expect(renderRepo(swept)).toContain('drops 1 commit')
  })

  test('with neither origin/main nor a local main, the count is null and the row is still judged (#1303)', () => {
    const { checkout } = makeOriginAndCheckout({ parent })
    branchOff(checkout.dir, 'orphaned')
    git(['checkout', '-q', '--detach'], checkout.dir)
    git(['branch', '-q', '-D', 'main'], checkout.dir)
    git(['update-ref', '-d', 'refs/remotes/origin/main'], checkout.dir)
    const swept = sweepOne(checkout.dir, { cwd: checkout.dir })
    expect(swept.error).toBeNull()
    const branch = rowsOf(swept.rows, 'branch').get('orphaned')
    expect(branch?.verdict).toBe('review')
    expect(branch?.evidence.uniqueCommits).toBeNull()
    expect(branch?.evidence.uniqueCommitsAgainst).toBeUndefined()
    expect(branch?.risks).toEqual(['abandon-unmerged'])
  })

  test('a tag named main does not stand in for the local main (#1303)', () => {
    const { checkout } = makeOriginAndCheckout({ parent })
    branchOff(checkout.dir, 'orphaned')
    git(['update-ref', '-d', 'refs/remotes/origin/main'], checkout.dir)
    // A bare `main` would resolve to this tag first, and count 0.
    git(['tag', 'main', 'orphaned'], checkout.dir)
    const swept = sweepOne(checkout.dir, { cwd: checkout.dir })
    const branch = rowsOf(swept.rows, 'branch').get('orphaned')
    expect(branch?.evidence.uniqueCommits).toBe(1)
    expect(branch?.evidence.uniqueCommitsAgainst).toBe('main')
  })

  test('a clone with no local main counts unique commits against origin/main (#1303)', () => {
    const { checkout } = makeOriginAndCheckout({ parent })
    git(['checkout', '-q', '-b', 'feature', 'main'], checkout.dir)
    commit(checkout.dir, 'feature: one')
    commit(checkout.dir, 'feature: two')
    // The primary checkout is on another branch, and `main` exists only as `origin/main`.
    git(['checkout', '-q', '-b', 'current', 'origin/main'], checkout.dir)
    git(['branch', '-q', '-D', 'main'], checkout.dir)
    const swept = sweepOne(checkout.dir, { cwd: checkout.dir })
    expect(swept.error).toBeNull()
    expect(swept.repo?.mainBranch).toBe('main')
    const feature = rowsOf(swept.rows, 'branch').get('feature')
    expect(feature?.verdict).toBe('review')
    expect(feature?.evidence.landedAgainst).toBe('origin/main')
    expect(feature?.evidence.uniqueCommits).toBe(2)
  })

  test('a local main behind origin/main does not inflate the count (#1303)', () => {
    const { origin, checkout } = makeOriginAndCheckout({ parent })
    git(['checkout', '-q', '--detach'], origin.dir)
    // origin/main moves on by one commit the local main never takes.
    git(['checkout', '-q', '-b', 'upstream-work', 'main'], checkout.dir)
    commit(checkout.dir, 'upstream: landed')
    git(['push', '-q', 'origin', 'upstream-work:main'], checkout.dir)
    // A branch with one commit of its own, on top of origin/main.
    git(['checkout', '-q', '-b', 'feature', 'origin/main'], checkout.dir)
    commit(checkout.dir, 'feature: work')
    git(['checkout', '-q', 'main'], checkout.dir)
    git(['branch', '-q', '-D', 'upstream-work'], checkout.dir)
    const swept = sweepOne(checkout.dir, { cwd: checkout.dir })
    const feature = rowsOf(swept.rows, 'branch').get('feature')
    expect(feature?.verdict).toBe('review')
    expect(feature?.evidence.landedAgainst).toBe('origin/main')
    // Against the stale local main it would read 2.
    expect(feature?.evidence.uniqueCommits).toBe(1)
  })

  test('a slashed default branch name is read whole', () => {
    const { checkout } = makeOriginAndCheckout({ parent })
    git(['push', '-q', 'origin', 'main:release/v2'], checkout.dir)
    git(['fetch', '-q', 'origin'], checkout.dir)
    git(
      ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/release/v2'],
      checkout.dir,
    )
    const swept = sweepOne(checkout.dir, { cwd: checkout.dir })
    expect(swept.error).toBeNull()
    expect(swept.repo?.mainBranch).toBe('release/v2')
  })
})

// ── merged-PR evidence ─────────────────────────────────────────────────────

/**
 * A merged PR counts only when it came from this repository, targeted the
 * default branch, and its head commit is the tip being judged. `gh` is a
 * canned runner over a real clone, so git answers the ancestry questions.
 */
describe('merged-PR evidence', () => {
  let parent: string
  let checkout: string
  let rows: Row[]
  let gh: CommandRunner
  let landedWorktree: string

  /** What every sweep in this suite asks for: remote branches, PRs from the canned `gh`, no fetch. */
  const withPrs = (opts: SweepOptions = {}): SweepOptions => ({
    cwd: checkout,
    gh,
    // The remote is a local path, so name the provider: `auto` asks none.
    provider: 'github',
    remotes: [''],
    offline: true,
    ...opts,
  })

  beforeAll(() => {
    parent = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-prs-')))
    const pair = makeOriginAndCheckout({ parent })
    const fx = pair.checkout
    checkout = fx.dir
    const first = git(['rev-parse', 'HEAD'], checkout)
    fx.commit('main: second', { 'main.txt': 'main\n' })
    git(['push', '-q', 'origin', 'main'], checkout)

    // Each branch is one or two commits off main, never merged into it.
    const branch = (name: string, ...files: string[]): string[] => {
      git(['checkout', '-q', '-b', name, 'main'], checkout)
      const shas = files.map((file) => fx.commit(`${name}: ${file}`, { [file]: `${file}\n` }))
      git(['checkout', '-q', 'main'], checkout)
      return shas
    }
    const [landed] = branch('landed', 'landed.txt')
    const [movedPrHead] = branch('moved', 'moved-1.txt', 'moved-2.txt')
    const [forked] = branch('forked', 'forked.txt')
    const [forkOpen] = branch('fork-open', 'fork-open.txt')
    const [otherBase] = branch('other-base', 'other-base.txt')
    const [openHead] = branch('open', 'open.txt')
    git(['push', '-q', 'origin', 'landed', 'moved', 'open'], checkout)

    // A clean worktree at main's tip whose PR merged at an older commit.
    git(
      ['worktree', 'add', '-q', '-b', 'wt-moved', join(checkout, 'wt', 'moved'), 'main'],
      checkout,
    )

    // A worktree with no upstream whose PR merged at its HEAD, as after a
    // squash merge that deleted the remote branch.
    landedWorktree = join(checkout, 'wt', 'landed')
    git(['worktree', 'add', '-q', '-b', 'wt-landed', landedWorktree, 'main'], checkout)
    writeFileSync(join(landedWorktree, 'wt-landed.txt'), 'landed\n', 'utf-8')
    commit(landedWorktree, 'wt-landed: work')
    const wtLanded = git(['rev-parse', 'HEAD'], landedWorktree)

    gh = cannedGh([
      { number: 1, state: 'MERGED', headRefName: 'landed', headRefOid: landed! },
      { number: 2, state: 'MERGED', headRefName: 'moved', headRefOid: movedPrHead! },
      {
        number: 3,
        state: 'MERGED',
        headRefName: 'forked',
        headRefOid: forked!,
        isCrossRepository: true,
      },
      {
        number: 4,
        state: 'OPEN',
        headRefName: 'fork-open',
        headRefOid: forkOpen!,
        isCrossRepository: true,
      },
      {
        number: 5,
        state: 'MERGED',
        headRefName: 'other-base',
        headRefOid: otherBase!,
        baseRefName: 'release',
      },
      { number: 6, state: 'MERGED', headRefName: 'wt-moved', headRefOid: first },
      { number: 7, state: 'OPEN', headRefName: 'open', headRefOid: openHead! },
      { number: 8, state: 'MERGED', headRefName: 'wt-landed', headRefOid: wtLanded },
    ])
    const swept = sweepOne(checkout, withPrs())
    expect(swept.error).toBeNull()
    rows = swept.rows
  }, HOOK_TIMEOUT_MS)

  afterAll(() => rmSync(parent, { recursive: true, force: true }), HOOK_TIMEOUT_MS)

  test('a same-repo PR into the default branch at the exact tip is landing proof', () => {
    const landed = rowsOf(rows, 'branch').get('landed')
    expect(landed?.verdict).toBe('delete')
    const sha = git(['rev-parse', 'landed'], checkout)
    expect(landed?.commands).toEqual([`git update-ref -d refs/heads/landed ${sha}`])
    expect(landed?.evidence.pr?.proof).toBe('exact-head')
  })

  test('a commit added after the merge leaves the branch for a person', () => {
    const moved = rowsOf(rows, 'branch').get('moved')
    expect(moved?.verdict).toBe('review')
    expect(moved?.evidence.pr?.proof).toBe('head-moved')
    expect(moved?.notes.join(' ')).toContain('head-moved')
  })

  test('a fork PR sharing the branch name is not evidence either way', () => {
    const branches = rowsOf(rows, 'branch')
    expect(branches.get('forked')?.verdict).toBe('review')
    expect(branches.get('forked')?.evidence.pr).toBeUndefined()
    expect(branches.get('fork-open')?.verdict).toBe('review')
  })

  test('a PR merged into another base is not landing proof', () => {
    const other = rowsOf(rows, 'branch').get('other-base')
    expect(other?.verdict).toBe('review')
    expect(other?.evidence.pr?.proof).toBe('other-base')
  })

  test('local-branch evidence carries the full sha', () => {
    const branches = [...rowsOf(rows, 'branch').values()]
    expect(branches.length).toBeGreaterThan(0)
    for (const row of branches) {
      expect(row.evidence.sha).toMatch(/^[0-9a-f]{40}$/)
    }
  })

  test('remote branches judge the PR head against the ls-remote sha', () => {
    const remotes = rowsOf(rows, 'remote')
    const landed = remotes.get('origin/landed')
    expect(landed?.id).toBe('remote:origin/landed')
    expect(landed?.verdict).toBe('delete')
    const sha = git(['rev-parse', 'landed'], checkout)
    expect(landed?.commands).toEqual([
      `git push --force-with-lease=refs/heads/landed:${sha} origin :refs/heads/landed`,
    ])
    const moved = remotes.get('origin/moved')
    expect(moved?.verdict).toBe('review')
    expect(moved?.evidence.pr?.proof).toBe('head-moved')
  })

  test('a clean worktree whose PR head is not its HEAD is left for a person', () => {
    const wt = rowsOf(rows, 'worktree').get(join(checkout, 'wt', 'moved'))
    expect(wt?.verdict).toBe('review')
    expect(wt?.evidence.pr?.proof).toBe('head-moved')
  })

  test('a worktree whose PR merged at HEAD needs nothing, though it is ahead of main', () => {
    const wt = rowsOf(rows, 'worktree').get(landedWorktree)
    expect(wt?.evidence.unpushedCommits).toBeGreaterThan(0)
    expect(wt?.verdict).toBe('delete')
    expect(wt?.risks).toEqual([])
  })

  test('a full sweep frees the branch of a worktree it removes, and no other', () => {
    const branches = rowsOf(rows, 'branch')
    const freed = branches.get('wt-landed')
    expect(freed?.action).not.toBeNull()
    expect(freed?.verdict).toBe('delete')
    expect(freed?.evidence.worktree).toBe(landedWorktree)
    // Its worktree is left for a person, so the branch stays with it.
    expect(branches.get('wt-moved')?.why).toBe(
      'checked out in a worktree (handle via that worktree)',
    )
    expect(branches.get('wt-moved')?.evidence.worktree).toBeUndefined()
  })

  test('without worktrees in scope, a branch checked out in one stays kept', () => {
    const swept = sweepOne(checkout, withPrs({ only: ['branch', 'remote'] }))
    const branch = rowsOf(swept.rows, 'branch').get('wt-landed')
    expect(branch).toBeDefined()
    expect(branch?.action).toBeNull()
    expect(branch?.evidence.worktree).toBeUndefined()
  })

  test('a branch-scoped sweep without worktrees in scope keeps the branch', () => {
    const swept = sweepOne(checkout, withPrs({ branch: 'wt-landed', only: ['branch', 'remote'] }))
    expect(swept.rows.map((row) => [row.id, row.action !== null])).toEqual([
      ['branch:wt-landed', false],
    ])
  })

  test('a freed branch is kept again once a host holds its worktree back', () => {
    const held = holdFreedBranches(
      rows.map((row) =>
        row.kind === 'worktree' && row.name === landedWorktree
          ? { ...row, verdict: 'keep' as const, action: null }
          : row,
      ),
      false,
    )
    const branch = rowsOf(held, 'branch').get('wt-landed')
    expect(branch).toMatchObject({
      verdict: 'keep',
      action: null,
      commands: [],
      risks: [],
      why: 'checked out in a worktree (handle via that worktree)',
    })
    expect(branch?.evidence.worktree).toBeUndefined()
    // Untouched: the worktree still goes, so its branch stays freed.
    expect(rowsOf(holdFreedBranches(rows, false), 'branch').get('wt-landed')?.action).not.toBeNull()
  })

  test('a freed branch is kept again when a host drops its worktree row', () => {
    const held = holdFreedBranches(
      rows.filter((row) => row.id !== `worktree:${landedWorktree}`),
      false,
    )
    expect(rowsOf(held, 'branch').get('wt-landed')?.action).toBeNull()
  })

  test('a worktree a host demotes to review keeps its branch, unless the sweep named it', () => {
    const demoted = rows.map((row) =>
      row.id === `worktree:${landedWorktree}` ? { ...row, verdict: 'review' as const } : row,
    )
    const full = rowsOf(holdFreedBranches(demoted, false), 'branch').get('wt-landed')
    expect(full?.action).toBeNull()
    // A branch-scoped sweep frees the named branch for any deletable worktree.
    const scoped = holdFreedBranches(demoted, true)
    expect(rowsOf(scoped, 'branch').get('wt-landed')?.action).not.toBeNull()
  })

  test('annotate is applied, and a worktree it holds back keeps its branch', () => {
    const seen: string[] = []
    const swept = sweepOne(
      checkout,
      withPrs({
        annotate: (repo, rows) => {
          seen.push(repo.root)
          return rows.map((row) =>
            row.id === `worktree:${landedWorktree}`
              ? {
                  ...row,
                  verdict: 'keep' as const,
                  action: null,
                  notes: [...row.notes, 'held by the host'],
                }
              : row,
          )
        },
      }),
    )
    expect(seen).toEqual([checkout])
    const worktree = rowsOf(swept.rows, 'worktree').get(landedWorktree)
    expect(worktree).toMatchObject({ verdict: 'keep', action: null })
    expect(worktree?.notes).toContain('held by the host')
    const branch = rowsOf(swept.rows, 'branch').get('wt-landed')
    expect(branch).toMatchObject({ verdict: 'keep', action: null, why: HELD_BY_WORKTREE })
    expect(branch?.evidence.worktree).toBeUndefined()
    // The counts are of the annotated rows.
    expect(swept.counts.worktree.keep).toBe(
      swept.rows.filter((r) => r.kind === 'worktree' && r.verdict === 'keep').length,
    )
  })

  test('a branch-scoped sweep reports that branch alone, from inside its worktree', () => {
    const swept = sweepOne(checkout, withPrs({ cwd: landedWorktree, branch: 'wt-landed' }))
    expect(swept.error).toBeNull()
    expect(swept.rows.map((row) => [row.kind, row.name])).toEqual([
      ['worktree', landedWorktree],
      ['branch', 'wt-landed'],
    ])
    for (const row of swept.rows) {
      expect(row.action).not.toBeNull()
      expect(row.verdict).toBe('delete')
      expect(row.risks).toEqual([])
    }
  })

  test('a branch-scoped sweep matches the name exactly and covers the remote', () => {
    const swept = sweepOne(checkout, withPrs({ branch: 'open' }))
    expect(swept.rows.map((row) => row.id)).toEqual(['branch:open', 'remote:origin/open'])
  })

  test('a branch-scoped sweep refuses the default branch', () => {
    const err = refusal(() => sweep([checkout], withPrs({ branch: 'main' })), 'conflict')
    expect(err.message).toContain('default branch')
  })

  test('a branch with an open PR is kept, and its delete needs confirm-open-pr', () => {
    const local = rowsOf(rows, 'branch').get('open')
    expect(local?.verdict).toBe('keep')
    expect(local?.action).toBe('delete')
    expect(local?.risks).toEqual(['abandon-unmerged', 'confirm-open-pr'])
    const remote = rowsOf(rows, 'remote').get('origin/open')
    expect(remote?.verdict).toBe('keep')
    expect(remote?.action).toBe('delete')
    expect(remote?.risks).toEqual(['abandon-unmerged', 'confirm-open-pr'])
    expect(remote?.evidence.uniqueCommits).toBe(
      Number(git(['rev-list', '--count', 'origin/main..open'], checkout)),
    )
    // An exact-head merged PR needs nothing, though the tip is not an ancestor.
    expect(rowsOf(rows, 'remote').get('origin/landed')?.risks).toEqual([])
    expect(rowsOf(rows, 'remote').get('origin/main')?.action).toBeNull()
  })

  // Moves `landed`, so it runs last.
  test('a proposed delete refuses a branch that moved after the sweep', () => {
    const client = new Git(checkout, { env: { ...IDENTITY } })
    const run = (command: string) => client.raw(command.split(' ').slice(1)).exitCode
    const local = rowsOf(rows, 'branch').get('landed')!.commands[0]!
    const remote = rowsOf(rows, 'remote').get('origin/landed')!.commands[0]!

    git(['checkout', '-q', 'landed'], checkout)
    commit(checkout, 'landed: pushed after the sweep')
    git(['push', '-q', 'origin', 'landed'], checkout)
    git(['checkout', '-q', 'main'], checkout)
    const moved = git(['rev-parse', 'landed'], checkout)

    expect(run(local)).not.toBe(0)
    expect(git(['rev-parse', 'landed'], checkout)).toBe(moved)
    expect(run(remote)).not.toBe(0)
    expect(git(['ls-remote', '--heads', 'origin', 'landed'], checkout).startsWith(moved)).toBe(true)

    // The same commands at the current sha go through.
    expect(run(localDeleteCommand('landed', moved))).toBe(0)
    expect(run(remoteDeleteCommand('origin', 'landed', moved))).toBe(0)
    expect(git(['ls-remote', '--heads', 'origin', 'landed'], checkout)).toBe('')
  })
})

describe('fetch', () => {
  let base: string
  let upstream: string

  /** A clone of `upstream` as it stands now. */
  function clone(name: string): string {
    const dir = join(base, name)
    git(['clone', '--quiet', upstream, dir], base)
    return dir
  }

  beforeAll(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-fetch-')))
    upstream = join(base, 'upstream')
    mkdirSync(upstream)
    makeGitFixture({ dir: upstream, initialBranch: 'main' })
    commit(upstream, 'initial commit')
    git(['checkout', '-b', 'feature'], upstream)
    commit(upstream, 'feat: feature work')
    git(['checkout', 'main'], upstream)
  }, HOOK_TIMEOUT_MS)

  afterAll(() => {
    rmSync(base, { recursive: true, force: true })
  }, HOOK_TIMEOUT_MS)

  function remoteFeature(swept: RepoSweep): RowOf<'remote'> | undefined {
    return rowsOf(swept.rows, 'remote').get('origin/feature')
  }

  test(
    'a branch merged on the remote after the last fetch reads merged only when fetched',
    () => {
      const stale = clone('stale')
      git(['merge', '--no-ff', '-m', 'Merge feature', 'feature'], upstream)

      const unfetched = sweepOne(stale, {
        cwd: stale,
        remotes: [''],
        offline: true,
        provider: 'none',
      })
      expect(unfetched.repo?.fetchedRemotes).toEqual([])
      expect(remoteFeature(unfetched)?.verdict).toBe('review')
      expect(renderRepo(unfetched)).toContain('not fetched')

      const fetched = sweepOne(stale, { cwd: stale, remotes: [''], provider: 'none' })
      expect(fetched.error).toBeNull()
      expect(fetched.repo?.fetchedRemotes).toContain('origin')
      expect(remoteFeature(fetched)?.verdict).toBe('delete')
      expect(renderRepo(fetched)).not.toContain('not fetched')
    },
    HOOK_TIMEOUT_MS,
  )

  test(
    'a failed fetch is an error row, and the rest of the fan-out is still swept',
    () => {
      const broken = clone('broken')
      git(['remote', 'set-url', 'origin', join(base, 'gone')], broken)
      const healthy = clone('healthy')

      const result = sweep([broken, healthy], { cwd: base, remotes: [''], provider: 'none' })
      const [bad, good] = result.repos
      expect(bad?.error?.startsWith('fetch of origin failed:')).toBe(true)
      expect(bad?.rows).toEqual([])
      expect(good?.error).toBeNull()
      expect(good?.repo?.fetchedRemotes).toContain('origin')
      expect(good!.rows.length).toBeGreaterThan(0)
    },
    HOOK_TIMEOUT_MS,
  )

  /**
   * A remote `cred::<url>` whose helper asks git for credentials as git's own
   * https transport does, with `git credential fill`, and a git runner that
   * finds the helper on PATH. No server is needed to reach the credential
   * step. The helper records the prompt settings it was run with.
   */
  function credentialRemote(dir: string): { git: CommandRunner; seen: string } {
    const bin = join(base, 'bin')
    const seen = join(base, 'seen')
    mkdirSync(bin, { recursive: true })
    const helper = join(bin, 'git-remote-cred')
    writeFileSync(
      helper,
      [
        '#!/bin/sh',
        `echo "$GIT_TERMINAL_PROMPT $GCM_INTERACTIVE $SSH_ASKPASS_REQUIRE" > '${seen}'`,
        "printf 'protocol=https\\nhost=example.invalid\\n\\n' | git credential fill >/dev/null || exit 1",
        'exit 1',
        '',
      ].join('\n'),
    )
    chmodSync(helper, 0o755)
    git(['remote', 'set-url', 'origin', 'cred::https://example.invalid/repo.git'], dir)
    // An empty helper resets the list, so the machine's own helpers are not asked.
    git(['config', 'credential.helper', ''], dir)
    const runner = withDefaults(spawnRunner('git', { absolutePathOnly: true }), {
      env: { PATH: `${bin}${delimiter}${process.env['PATH'] ?? ''}` },
    })
    return { git: runner, seen }
  }

  test.skipIf(process.platform === 'win32')(
    'a credential helper that blocks fails its repository at the timeout, naming the remote; the rest is swept',
    () => {
      const blocked = clone('blocked')
      const healthy = clone('healthy-after-timeout')
      const { git: runner } = credentialRemote(blocked)
      git(['config', 'credential.helper', '!sleep 10; :'], blocked)

      const started = Date.now()
      const result = sweep([blocked, healthy], {
        cwd: base,
        remotes: [''],
        provider: 'none',
        git: runner,
        fetchTimeoutMs: 1000,
      })
      expect(Date.now() - started).toBeLessThan(8000)
      const [bad, good] = result.repos
      expect(bad?.error).toMatch(/^fetch of origin failed \(timeout\): no answer in 1s/)
      expect(bad?.rows).toEqual([])
      expect(good?.error).toBeNull()
      expect(good?.repo?.fetchedRemotes).toContain('origin')
      expect(good!.rows.length).toBeGreaterThan(0)
    },
    HOOK_TIMEOUT_MS,
  )

  test.skipIf(process.platform === 'win32')(
    'a remote that needs credentials git cannot get without a prompt fails at once with auth',
    () => {
      const locked = clone('locked')
      const { git: runner, seen } = credentialRemote(locked)

      const started = Date.now()
      const swept = sweepOne(locked, {
        cwd: base,
        remotes: [''],
        provider: 'none',
        git: runner,
        fetchTimeoutMs: 30_000,
      })
      expect(Date.now() - started).toBeLessThan(15_000)
      expect(swept.error).toMatch(/^fetch of origin failed \(auth\): could not read Username/)
      expect(swept.error).toContain('terminal prompts disabled')
      const env = noPromptEnv()
      expect(readFileSync(seen, 'utf-8').trim()).toBe(
        `0 never ${env['SSH_ASKPASS_REQUIRE'] ?? process.env['SSH_ASKPASS_REQUIRE'] ?? ''}`.trim(),
      )
    },
    HOOK_TIMEOUT_MS,
  )

  test('a remote that cannot be reached fails with network, naming the remote', () => {
    const offline = clone('unreachable')
    git(['remote', 'set-url', 'origin', 'https://host.invalid/repo.git'], offline)
    // No proxy from the environment: the name must fail to resolve here.
    const runner = withDefaults(spawnRunner('git', { absolutePathOnly: true }), {
      env: { HTTPS_PROXY: undefined, https_proxy: undefined, ALL_PROXY: undefined },
    })
    const swept = sweepOne(offline, { cwd: base, remotes: [''], provider: 'none', git: runner })
    expect(swept.error).toMatch(/^fetch of origin failed \(network\): unable to access/)
  })

  test.skipIf(process.platform === 'win32')(
    "an ssh refusal is auth, with ssh's own line rather than git's generic one",
    () => {
      const denied = clone('denied')
      git(['remote', 'set-url', 'origin', 'ssh://git@example.invalid/repo.git'], denied)
      const ssh = join(base, 'ssh-denies')
      writeFileSync(
        ssh,
        '#!/bin/sh\necho "git@example.invalid: Permission denied (publickey)." >&2\nexit 255\n',
      )
      chmodSync(ssh, 0o755)
      const runner = withDefaults(spawnRunner('git', { absolutePathOnly: true }), {
        env: { GIT_SSH_COMMAND: ssh },
      })
      const swept = sweepOne(denied, { cwd: base, remotes: [''], provider: 'none', git: runner })
      expect(swept.error).toBe(
        'fetch of origin failed (auth): git@example.invalid: Permission denied (publickey).',
      )
    },
    HOOK_TIMEOUT_MS,
  )

  test('ls-remote runs under the same time limit as the fetch', () => {
    const listed = clone('listed')
    const real = spawnRunner('git', { absolutePathOnly: true })
    const limits: Array<number | undefined> = []
    const runner: CommandRunner = {
      run(argv, opts) {
        if (argv.includes('ls-remote')) limits.push(opts?.timeoutMs)
        return real.run(argv, opts)
      },
    }
    const swept = sweepOne(listed, {
      cwd: base,
      remotes: [''],
      provider: 'none',
      git: runner,
      fetchTimeoutMs: 42_000,
    })
    expect(swept.error).toBeNull()
    expect(limits).toEqual([42_000])
  })

  test('a repository with no remote is swept without a fetch', () => {
    const swept = sweepOne(root, { cwd: root, remotes: [''], provider: 'none' })
    expect(swept.error).toBeNull()
    expect(swept.repo?.fetchedRemotes).toEqual([])
  })
})

describe('a clean worktree merged by ancestry alone (#582)', () => {
  let parent: string

  beforeAll(() => {
    parent = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-used-')))
  }, HOOK_TIMEOUT_MS)

  afterAll(() => rmSync(parent, { recursive: true, force: true }), HOOK_TIMEOUT_MS)

  /** A checkout whose origin accepts a push to `main`, and a worktree path under `parent`. */
  function setup(name: string) {
    const { origin, checkout } = makeOriginAndCheckout({ parent })
    git(['checkout', '-q', '--detach'], origin.dir)
    const wt = join(parent, `${name}-${Math.random().toString(36).slice(2, 8)}`)
    return { root: checkout.dir, wt }
  }
  const worktreeRow = (root: string, wt: string): RowOf<'worktree'> | undefined =>
    rowsOf(sweepOne(root, { cwd: root }).rows, 'worktree').get(realpathSync(wt))

  test('a worked-on branch fast-forwarded into main leaves a deletable worktree', () => {
    // The issue's reproduction: a commit on topic, pushed, main fast-forwarded to it.
    const { root, wt } = setup('topic')
    git(['worktree', 'add', '-q', '-b', 'topic', wt], root)
    commit(wt, 'topic')
    git(['push', '-q', '-u', 'origin', 'topic'], wt)
    git(['merge', '-q', '--ff-only', 'topic'], root)
    git(['push', '-q', 'origin', 'main'], root)
    const row = worktreeRow(root, wt)
    expect(row?.verdict).toBe('delete')
    expect(row?.evidence.branchUsed).toBe('commits')
    expect(row?.why).toBe('clean; merged into origin/main, and the branch has commits made on it')
  })

  test('a worktree just made from main stays a review row', () => {
    const { root, wt } = setup('fresh')
    git(['worktree', 'add', '-q', '-b', 'fresh', wt, 'main'], root)
    const row = worktreeRow(root, wt)
    expect(row?.verdict).toBe('review')
    expect(row?.evidence.branchUsed).toBeNull()
  })

  test('one made from origin/main, tracking it, stays a review row too', () => {
    const { root, wt } = setup('tracking')
    git(['worktree', 'add', '-q', '--track', '-b', 'tracking', wt, 'origin/main'], root)
    expect(git(['rev-parse', '--abbrev-ref', 'tracking@{upstream}'], root)).toBe('origin/main')
    expect(worktreeRow(root, wt)?.verdict).toBe('review')
  })

  test('a fresh branch that only fast-forwarded on a pull stays a review row', () => {
    const { root, wt } = setup('pulled')
    git(['worktree', 'add', '-q', '--track', '-b', 'pulled', wt, 'origin/main'], root)
    commit(root, 'main moves on')
    git(['push', '-q', 'origin', 'main'], root)
    git(['pull', '-q', '--ff-only'], wt)
    expect(git(['reflog', 'show', '--format=%gs', 'refs/heads/pulled'], root)).toMatch(
      /^pull.*Fast-forward/m,
    )
    const row = worktreeRow(root, wt)
    expect(row?.verdict).toBe('review')
    expect(row?.evidence.branchUsed).toBeNull()
  })

  test('one tracking local main is not counted as pushed', () => {
    const { root, wt } = setup('local-track')
    git(['worktree', 'add', '-q', '--track', '-b', 'local-track', wt, 'main'], root)
    expect(git(['config', 'branch.local-track.remote'], root)).toBe('.')
    const row = worktreeRow(root, wt)
    expect(row?.verdict).toBe('review')
    expect(row?.evidence.branchUsed).toBeNull()
  })

  test('with no reflog, an upstream of its own is the sign', () => {
    const { root, wt } = setup('pushed')
    git(['worktree', 'add', '-q', '-b', 'pushed', wt], root)
    commit(wt, 'pushed')
    git(['push', '-q', '-u', 'origin', 'pushed'], wt)
    git(['merge', '-q', '--ff-only', 'pushed'], root)
    git(['push', '-q', 'origin', 'main'], root)
    rmSync(join(root, '.git', 'logs', 'refs', 'heads', 'pushed'), { force: true })
    const row = worktreeRow(root, wt)
    expect(row?.verdict).toBe('delete')
    expect(row?.evidence.branchUsed).toBe('upstream')
  })
})

describe('a clean worktree whose HEAD is on a remote branch (#659)', () => {
  let parent: string

  beforeAll(() => {
    parent = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-recoverable-')))
  }, HOOK_TIMEOUT_MS)

  afterAll(() => rmSync(parent, { recursive: true, force: true }), HOOK_TIMEOUT_MS)

  /** A checkout, and a worktree on `topic` with one commit, pushed unless `push` is false, with `-u` unless `upstream` is false. */
  function setup(opts: { upstream?: boolean; push?: boolean } = {}) {
    const { origin, checkout } = makeOriginAndCheckout({ parent })
    git(['checkout', '-q', '--detach'], origin.dir)
    const root = checkout.dir
    const wt = join(parent, `topic-${Math.random().toString(36).slice(2, 8)}`)
    git(['worktree', 'add', '-q', '-b', 'topic', wt], root)
    commit(wt, 'topic')
    if (opts.push !== false) {
      git(['push', '-q', ...(opts.upstream === false ? [] : ['-u']), 'origin', 'topic'], wt)
    }
    return { root, wt }
  }
  const remoteSweep = (root: string, extra: SweepOptions = {}): RepoSweep =>
    sweepOne(root, { cwd: root, remotes: [''], provider: 'none', ...extra })
  const rowAt = (swept: RepoSweep, wt: string): RowOf<'worktree'> | undefined =>
    rowsOf(swept.rows, 'worktree').get(realpathSync(wt))
  const pr = (state: 'OPEN' | 'CLOSED', root: string) =>
    cannedGh([
      { number: 7, state, headRefName: 'topic', headRefOid: git(['rev-parse', 'topic'], root) },
    ])

  test('with a closed PR it is a delete that names the remote branch', () => {
    const { root, wt } = setup()
    const row = rowAt(remoteSweep(root, { provider: 'github', gh: pr('CLOSED', root) }), wt)
    expect(row?.verdict).toBe('delete')
    expect(row?.action).toBe('remove')
    expect(row?.evidence.recoverableFrom).toEqual(['origin/topic'])
    expect(row?.why).toContain('HEAD is on origin/topic')
    expect(row?.risks).toEqual([])
  })

  test('with no PR at all it is a delete', () => {
    const { root, wt } = setup()
    const row = rowAt(remoteSweep(root), wt)
    expect(row?.verdict).toBe('delete')
    expect(row?.evidence.recoverableFrom).toEqual(['origin/topic'])
  })

  test('pushed with no upstream set, it is a delete with no abandon-unmerged', () => {
    const { root, wt } = setup({ upstream: false })
    const row = rowAt(remoteSweep(root), wt)
    expect(row?.verdict).toBe('delete')
    expect(row?.risks).not.toContain('abandon-unmerged')
    expect(row?.evidence.recoverableFrom).toEqual(['origin/topic'])
  })

  test('an open PR still keeps it', () => {
    const { root, wt } = setup()
    const row = rowAt(remoteSweep(root, { provider: 'github', gh: pr('OPEN', root) }), wt)
    expect(row?.verdict).toBe('keep')
  })

  test('a branch with no sign of use keeps its verdict', () => {
    const { root, wt } = setup()
    const fresh = join(parent, `fresh-${Math.random().toString(36).slice(2, 8)}`)
    git(['worktree', 'add', '-q', '--no-track', '-b', 'fresh', fresh, 'origin/topic'], root)
    const row = rowAt(remoteSweep(root), fresh)
    expect(row?.verdict).toBe('review')
    expect(row?.evidence.recoverableFrom).toBeUndefined()
    expect(rowAt(remoteSweep(root), wt)?.verdict).toBe('delete')
  })

  test('a local sweep keeps the verdict and says --remote would check it', () => {
    const { root, wt } = setup()
    const row = rowAt(sweepOne(root, { cwd: root }), wt)
    expect(row?.verdict).toBe('review')
    expect(row?.evidence.recoverableFrom).toBeUndefined()
    expect(row?.notes?.join('\n')).toContain('`--fetch` would check')
  })

  test('a local sweep notes it on an unlanded row too', () => {
    const { root, wt } = setup({ upstream: false })
    const row = rowAt(sweepOne(root, { cwd: root }), wt)
    expect(row?.risks).toContain('abandon-unmerged')
    expect(row?.notes?.join('\n')).toContain('`--fetch` would check')
  })

  test('a dirty worktree keeps its verdict', () => {
    const { root, wt } = setup()
    writeFileSync(join(wt, 'scratch.txt'), 'wip\n', 'utf-8')
    const row = rowAt(remoteSweep(root), wt)
    expect(row?.verdict).toBe('review')
    expect(row?.evidence.recoverableFrom).toBeUndefined()
  })

  test('a HEAD no remote branch holds keeps its verdict', () => {
    const { root, wt } = setup()
    commit(wt, 'unpushed')
    const row = rowAt(remoteSweep(root), wt)
    expect(row?.verdict).toBe('review')
    expect(row?.evidence.recoverableFrom).toBeUndefined()
    expect(row?.risks).toContain('abandon-unmerged')
  })
})

describe('a clean detached worktree (#1307)', () => {
  let parent: string

  beforeAll(() => {
    parent = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-detached-')))
  }, HOOK_TIMEOUT_MS)

  afterAll(() => rmSync(parent, { recursive: true, force: true }), HOOK_TIMEOUT_MS)

  /** Git in `cwd` that dates its commits and reflog entries now, not in 2020 as the fixture does. */
  const today = (cwd: string): Git =>
    new Git(cwd, { env: { ...IDENTITY, GIT_COMMITTER_DATE: new Date().toISOString() } })
  /** A checkout pushed to its origin, and a worktree detached at main, made now when `fresh`. */
  function setup(opts: { fresh?: boolean } = {}) {
    const { origin, checkout } = makeOriginAndCheckout({ parent })
    git(['checkout', '-q', '--detach'], origin.dir)
    const root = checkout.dir
    const wt = join(parent, `snap-${Math.random().toString(36).slice(2, 8)}`)
    const add = ['worktree', 'add', '-q', '--detach', wt, 'main']
    if (opts.fresh === true) today(root).raw(add)
    else {
      git(add, root)
      settleHead(wt)
    }
    return { root, wt }
  }
  /** Moves `wt` to a new commit that only `origin/topic` holds. */
  const detachOnTopic = (wt: string): void => {
    commit(wt, 'topic')
    git(['push', '-q', 'origin', 'HEAD:refs/heads/topic'], wt)
    settleHead(wt)
  }
  const remoteSweep = (root: string, extra: SweepOptions = {}): RepoSweep =>
    sweepOne(root, { cwd: root, remotes: [''], provider: 'none', ...extra })
  const rowAt = (swept: RepoSweep, wt: string): RowOf<'worktree'> | undefined =>
    rowsOf(swept.rows, 'worktree').get(realpathSync(wt))
  /** A probe that reports `holders` in every worktree and calls every lock owner alive. */
  const quietProbe = (holders: ProcessHolder[] = []): ProcessProbe => ({
    alive: () => true,
    holders: () => holders,
  })

  test('at a commit on origin/main, its HEAD still for a week, it is a delete', () => {
    const { root, wt } = setup()
    const row = rowAt(remoteSweep(root), wt)
    expect(row?.evidence.detached).toBe(true)
    expect(row?.evidence.headMovedAt).toBe('2020-01-01T00:00:00.000Z')
    expect(row?.verdict).toBe('delete')
    expect(row?.action).toBe('remove')
    expect(row?.why).toMatch(
      /^clean; detached at a commit on origin\/main, and HEAD has not moved for \d+ days$/,
    )
    expect(row?.risks).toEqual([])
  })

  test('a local sweep judges it against the on-disk origin/main', () => {
    const { root, wt } = setup()
    const row = rowAt(sweepOne(root, { cwd: root }), wt)
    expect(row?.verdict).toBe('delete')
    expect(row?.why).toContain('detached at a commit on origin/main')
  })

  test(`one made less than ${DETACHED_IDLE_DAYS} days ago stays review, as work about to start`, () => {
    const { root, wt } = setup({ fresh: true })
    const row = rowAt(remoteSweep(root), wt)
    expect(row?.verdict).toBe('review')
    expect(row?.risks).toEqual([])
    expect(row?.evidence.headMovedAt).not.toBeNull()
    expect(row?.notes.join('\n')).toContain('its HEAD moved 0 days ago')
  })

  /** The HEAD reflog of the worktree at `wt`. */
  const headLog = (wt: string): string => join(gitDirOf(wt), 'logs', 'HEAD')

  test('one whose HEAD reflog expired, or was never kept, goes by the time of its HEAD file', () => {
    const { root, wt } = setup()
    git(['reflog', 'expire', '--expire=all', 'HEAD'], wt)
    expect(readFileSync(headLog(wt), 'utf-8')).toBe('')
    const expired = rowAt(remoteSweep(root), wt)
    expect(expired?.verdict).toBe('delete')
    expect(expired?.evidence.headMovedAt).toBe('2020-01-01T00:00:00.000Z')
    rmSync(headLog(wt))
    expect(rowAt(remoteSweep(root), wt)?.verdict).toBe('delete')
    settleHead(wt, 0)
    expect(rowAt(remoteSweep(root), wt)?.verdict).toBe('review')
  })

  test(`HEAD has sat still at ${DETACHED_IDLE_DAYS} days, not a minute before`, () => {
    const { root, wt } = setup()
    const minute = 1 / (24 * 60)
    settleHead(wt, DETACHED_IDLE_DAYS - minute)
    const young = rowAt(remoteSweep(root), wt)
    expect(young?.verdict).toBe('review')
    expect(young?.notes.join('\n')).toContain('its HEAD moved 6 days ago')
    settleHead(wt, DETACHED_IDLE_DAYS + minute)
    expect(rowAt(remoteSweep(root), wt)?.verdict).toBe('delete')
  })

  test('a commit made now with an old date is a move made now', () => {
    const { root, wt } = setup()
    // `commit` dates its reflog entry 2020; the HEAD file is written now.
    commit(wt, 'topic')
    git(['push', '-q', 'origin', 'HEAD:refs/heads/topic'], wt)
    expect(readFileSync(headLog(wt), 'utf-8').trimEnd()).toMatch(/> 1577836800 .*topic$/)
    const row = rowAt(remoteSweep(root), wt)
    expect(row?.verdict).toBe('review')
    expect(row?.notes.join('\n')).toContain('its HEAD moved 0 days ago')
  })

  test('the newest reflog entry counts wherever it stands', () => {
    const { root, wt } = setup()
    const now = Math.floor(Date.now() / 1000)
    const [line] = readFileSync(headLog(wt), 'utf-8').split('\n')
    writeFileSync(headLog(wt), `${line!.replace('> 1577836800 ', `> ${now} `)}\n${line}\n`)
    const row = rowAt(remoteSweep(root), wt)
    expect(row?.verdict).toBe('review')
    expect(row?.evidence.headMovedAt).toBe(new Date(now * 1000).toISOString())
  })

  test.each([
    ['in the future', String(Math.floor(Date.now() / 1000) + 400 * 24 * 60 * 60)],
    ['past what a date can hold', '99999999999999999999'],
  ])('a reflog time %s is not idle, and fails nothing', (_name, seconds) => {
    const { root, wt } = setup()
    const log = readFileSync(headLog(wt), 'utf-8')
    writeFileSync(headLog(wt), log.replace('> 1577836800 ', `> ${seconds} `))
    const swept = remoteSweep(root)
    expect(swept.error).toBeNull()
    const row = rowAt(swept, wt)
    expect(row?.verdict).toBe('review')
    expect(row?.risks).toEqual([])
    expect(row?.notes.join('\n')).toContain('in the future')
  })

  test('the ignored files that go with it are named', () => {
    const { root, wt } = setup()
    writeFileSync(join(root, '.git', 'info', 'exclude'), '.env\nbuild/\n')
    writeFileSync(join(wt, '.env'), 'TOKEN=1\n')
    mkdirSync(join(wt, 'build'))
    writeFileSync(join(wt, 'build', 'a.o'), '')
    writeFileSync(join(wt, 'build', 'b.o'), '')
    const row = rowAt(remoteSweep(root), wt)
    expect(row?.verdict).toBe('delete')
    expect(row?.notes).toEqual(['Its ignored files are deleted with it: `.env`, `build/`.'])
  })

  describe('commits its HEAD moved off', () => {
    /** A worktree back at main after a commit, whose sha is `left`. */
    function movedOff() {
      const { root, wt } = setup()
      const left = commitFile(wt, 'only-here.txt', 'x\n', 'experiment')
      sh(wt, ['checkout', '-q', '--detach', 'origin/main'])
      settleHead(wt)
      return { root, wt, left }
    }

    test('that only its reflog holds: review with abandon-unmerged, naming them', () => {
      const { root, wt, left } = movedOff()
      const row = rowAt(remoteSweep(root), wt)
      expect(row?.verdict).toBe('review')
      expect(row?.why).toBe('clean, but only its HEAD reflog holds 1 commit it moved off')
      expect(row?.risks).toEqual(['abandon-unmerged'])
      expect(row?.evidence.reflogOnlyCommits).toEqual([left])
      expect(row?.notes.join('\n')).toContain(`${left.slice(0, 12)} experiment`)
    })

    test.each([
      ['a branch', ['branch', 'kept']],
      ['a tag', ['tag', 'kept']],
      ['a remote branch', ['update-ref', 'refs/remotes/origin/kept']],
    ])('that %s holds are no reason to keep it', (_name, keep) => {
      const { root, wt, left } = movedOff()
      sh(root, [...keep, left])
      const row = rowAt(sweepOne(root, { cwd: root }), wt)
      expect(row?.verdict).toBe('delete')
      expect(row?.evidence.reflogOnlyCommits).toBeUndefined()
    })

    test('whose object is gone, or a reflog that cannot be read: review, not told', () => {
      const { root, wt, left } = movedOff()
      const log = join(gitDirOf(wt), 'logs', 'HEAD')
      const unknown = (): void => {
        const row = rowAt(remoteSweep(root), wt)
        expect(row?.verdict).toBe('review')
        expect(row?.why).toContain('could not be told')
        expect(row?.risks).toEqual(['abandon-unmerged'])
        expect(row?.evidence.reflogOnlyCommits).toBeNull()
      }
      rmSync(join(root, '.git', 'objects', left.slice(0, 2), left.slice(2)))
      unknown()
      writeFileSync(log, 'not a reflog line\n')
      unknown()
      rmSync(log)
      mkdirSync(log)
      unknown()
      // The reftable format keeps no `logs/HEAD`: absent there is not empty.
      rmSync(log, { recursive: true })
      expect(rowAt(remoteSweep(root), wt)?.verdict).toBe('delete')
      mkdirSync(join(gitDirOf(wt), 'reftable'))
      unknown()
    })

    test('a dirty worktree carries that risk beside its own', () => {
      const { root, wt } = movedOff()
      writeFileSync(join(wt, 'scratch.txt'), 'wip\n', 'utf-8')
      const row = rowAt(remoteSweep(root), wt)
      expect(row?.why).toBe('1 dirty file')
      expect(row?.risks).toEqual(['abandon-unmerged', 'discard-changes'])
      expect(row?.notes.join('\n')).toContain('experiment')
    })

    test('a worktree whose directory is gone is not pruned over them', () => {
      const { root, wt } = movedOff()
      const at = realpathSync(wt)
      rmSync(wt, { recursive: true, force: true })
      const row = rowsOf(remoteSweep(root).rows, 'worktree').get(at)
      expect(row?.verdict).toBe('review')
      expect(row?.action).toBe('prune')
      expect(row?.why).toBe('directory gone, but only its HEAD reflog holds 1 commit it moved off')
      expect(row?.risks).toEqual(['abandon-unmerged'])
    })

    test('nor over them when its HEAD is on no ref either, and both are named', () => {
      const { root, wt, left } = movedOff()
      const at = realpathSync(wt)
      const head = commitFile(wt, 'head.txt', 'h\n', 'another experiment')
      rmSync(wt, { recursive: true, force: true })
      const row = rowsOf(remoteSweep(root).rows, 'worktree').get(at)
      expect(row?.verdict).toBe('review')
      expect(row?.notes.join('\n')).toContain(`git branch <name> ${head}`)
      expect(row?.notes.join('\n')).toContain(`${left.slice(0, 12)} experiment`)
    })
  })

  describe('whose own commits landed as other commits', () => {
    /** Two commits on the detached HEAD, cherry-picked onto main, which was pushed. */
    function picked() {
      const { root, wt } = setup()
      for (const n of ['one', 'two']) commitFile(wt, `${n}.txt`, `${n}\n`, n)
      commitFile(root, 'other.txt', 'other\n', 'main moves on')
      sh(root, [
        'cherry-pick',
        `${sh(wt, ['rev-parse', 'HEAD~2'])}..${sh(wt, ['rev-parse', 'HEAD'])}`,
      ])
      sh(root, ['push', '-q', 'origin', 'main'])
      return { root, wt }
    }

    test(`waits ${DETACHED_IDLE_DAYS} days too`, () => {
      const { root, wt } = picked()
      const young = rowAt(remoteSweep(root), wt)
      expect(young?.verdict).toBe('review')
      expect(young?.risks).toEqual([])
      expect(young?.notes.join('\n')).toContain(
        'Detached with its patches on origin/main, but its HEAD moved 0 days ago',
      )
      settleHead(wt)
      const old = rowAt(remoteSweep(root), wt)
      expect(old?.verdict).toBe('delete')
      expect(old?.why).toMatch(
        /^clean; patch-equivalent to commits on origin\/main \(per-commit\); content confirmed by merge-tree, and HEAD has not moved for \d+ days$/,
      )
      expect(old?.risks).toEqual([])
    })

    test('a commit it amended away is still only in the reflog', () => {
      const { root, wt } = setup()
      const first = commitFile(wt, 'one.txt', 'draft\n', 'draft of one')
      writeFileSync(join(wt, 'one.txt'), 'one\n')
      sh(wt, ['commit', '-q', '-a', '--amend', '-m', 'one'])
      commitFile(root, 'other.txt', 'other\n', 'main moves on')
      sh(root, ['cherry-pick', sh(wt, ['rev-parse', 'HEAD'])])
      sh(root, ['push', '-q', 'origin', 'main'])
      settleHead(wt)
      const row = rowAt(remoteSweep(root), wt)
      expect(row?.verdict).toBe('review')
      expect(row?.evidence.reflogOnlyCommits).toEqual([first])
    })
  })

  test('at an older commit on origin/main it is a delete', () => {
    const { root, wt } = setup()
    commit(root, 'main moves on')
    git(['push', '-q', 'origin', 'main'], root)
    const row = rowAt(remoteSweep(root), wt)
    expect(row?.verdict).toBe('delete')
  })

  test('with a dirty file it stays review with discard-changes', () => {
    const { root, wt } = setup()
    writeFileSync(join(wt, 'scratch.txt'), 'wip\n', 'utf-8')
    const row = rowAt(remoteSweep(root), wt)
    expect(row?.verdict).toBe('review')
    expect(row?.risks).toContain('discard-changes')
  })

  test('a HEAD no ref holds stays review with abandon-unmerged', () => {
    const { root, wt } = setup()
    commit(wt, 'snapshot work')
    const row = rowAt(remoteSweep(root), wt)
    expect(row?.verdict).toBe('review')
    expect(row?.risks).toContain('abandon-unmerged')
    expect(row?.evidence.recoverableFrom).toBeUndefined()
  })

  test('a HEAD held only by a fetched remote branch is a delete that names it', () => {
    const { root, wt } = setup()
    detachOnTopic(wt)
    const row = rowAt(remoteSweep(root), wt)
    expect(row?.verdict).toBe('delete')
    expect(row?.evidence.recoverableFrom).toEqual(['origin/topic'])
    expect(row?.why).toMatch(
      /^clean; detached at a commit on origin\/topic, and HEAD has not moved/,
    )
    expect(row?.risks).toEqual([])
    expect(row?.evidence.branchUsed).toBeUndefined()
  })

  test('the same, made just now, stays review', () => {
    const { root, wt } = setup()
    today(wt).raw(['commit', '-q', '--allow-empty', '-m', 'topic'])
    git(['push', '-q', 'origin', 'HEAD:refs/heads/topic'], wt)
    const row = rowAt(remoteSweep(root), wt)
    expect(row?.verdict).toBe('review')
    expect(row?.evidence.recoverableFrom).toEqual(['origin/topic'])
  })

  test('the same in a sweep that did not fetch stays review and says --fetch would check', () => {
    const { root, wt } = setup()
    detachOnTopic(wt)
    const row = rowAt(sweepOne(root, { cwd: root }), wt)
    expect(row?.verdict).toBe('review')
    expect(row?.risks).toContain('abandon-unmerged')
    expect(row?.evidence.recoverableFrom).toBeUndefined()
    expect(row?.notes?.join('\n')).toContain('`--fetch` would check')
  })

  test('a lock keeps it blocked', () => {
    const { root, wt } = setup()
    git(['worktree', 'lock', '--reason', 'snapshot in use', wt], root)
    const row = rowAt(remoteSweep(root, { probe: quietProbe() }), wt)
    expect(row?.verdict).toBe('blocked')
    expect(row?.blockers).toEqual(['locked-worktree'])
  })

  test('a live process keeps it blocked', () => {
    const { root, wt } = setup()
    const probe = quietProbe([{ pid: 4242, command: 'node' }])
    const row = rowAt(remoteSweep(root, { probe }), wt)
    expect(row?.verdict).toBe('blocked')
    expect(row?.blockers).toEqual(['live-process'])
  })
})

describe('a clean worktree with a git operation in progress', () => {
  let parent: string

  beforeAll(() => {
    parent = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-busy-')))
  }, HOOK_TIMEOUT_MS)

  afterAll(() => rmSync(parent, { recursive: true, force: true }), HOOK_TIMEOUT_MS)

  /** A checkout with three commits on main, pushed, and a worktree at `at` of it. */
  function setup(...at: string[]) {
    const { origin, checkout } = makeOriginAndCheckout({ parent })
    git(['checkout', '-q', '--detach'], origin.dir)
    const root = checkout.dir
    for (const n of ['1', '2', '3']) commitFile(root, 'f.txt', `${n}\n`, `f is ${n}`)
    sh(root, ['push', '-q', 'origin', 'main'])
    const wt = join(parent, `busy-${Math.random().toString(36).slice(2, 8)}`)
    sh(root, ['worktree', 'add', '-q', ...at, wt, 'main'])
    return { root, wt: realpathSync(wt) }
  }
  const rowAt = (root: string, wt: string, extra: SweepOptions = {}): RowOf<'worktree'> =>
    rowsOf(sweepOne(root, { cwd: root, ...extra }).rows, 'worktree').get(wt)!

  /** `wt` holds `operation` with a clean tree and an old HEAD: never a `delete`, and the risk is its own. */
  function expectHeld(root: string, wt: string, operation: string, why: string): void {
    settleHead(wt)
    expect(sh(wt, ['status', '--porcelain'])).toBe('')
    const row = rowAt(root, wt)
    expect(row.verdict).toBe('review')
    expect(row.why).toBe(`clean, but ${why}`)
    expect(row.risks).toEqual(['abandon-unmerged'])
    expect(row.evidence.operations).toEqual([operation])
    expect(row.notes.join('\n')).toContain('Finish or abort it')
  }

  test('a rebase whose autostash holds the only copy of an edit is review', () => {
    const { root, wt } = setup('-b', 'topic')
    writeFileSync(join(wt, 'f.txt'), 'only copy\n')
    // Stops after replaying a commit main has: detached at main, the edit stashed.
    git(['rebase', '--autostash', '--exec', 'false', 'HEAD~1'], wt)
    expect(existsSync(join(gitDirOf(wt), 'rebase-merge', 'autostash'))).toBe(true)
    expect(sh(wt, ['rev-parse', 'HEAD'])).toBe(sh(root, ['rev-parse', 'origin/main']))
    expectHeld(root, wt, 'rebase', 'a rebase is in progress')
    // Gone from disk, its git dir still holds the edit.
    rmSync(wt, { recursive: true, force: true })
    const gone = rowAt(root, wt)
    expect([gone.verdict, gone.action, gone.why]).toEqual([
      'review',
      'prune',
      'directory gone, but a rebase is in progress',
    ])
    expect(gone.risks).toEqual(['abandon-unmerged'])
  })

  test('a git am that stopped is review', () => {
    const { root, wt } = setup('--detach')
    const patch = join(gitDirOf(wt), 'old.patch')
    writeFileSync(patch, `${sh(root, ['format-patch', '--stdout', '-1', 'HEAD~1'])}\n`)
    git(['am', patch], wt)
    expectHeld(root, wt, 'am', 'a git am is in progress')
  })

  test('a bisect is review', () => {
    const { root, wt } = setup('--detach')
    sh(wt, ['bisect', 'start', 'HEAD', 'HEAD~2'])
    expectHeld(root, wt, 'bisect', 'a bisect is in progress')
  })

  test.each([
    ['rebase', ['rebase', '--exec', 'false', 'HEAD~1']],
    ['bisect', ['bisect', 'start', 'HEAD', 'HEAD~2']],
  ])('the merged branch a %s will come back to is kept', (_, begin) => {
    const { root, wt } = setup('-b', 'topic')
    git(begin, wt)
    // git lists the worktree as detached, so nothing else ties it to the branch.
    expect(rowAt(root, wt).evidence.branch).toBeNull()
    const branch = rowsOf(sweepOne(root, { cwd: root }).rows, 'branch').get('topic')
    expect(branch).toMatchObject({ verdict: 'keep', action: null, why: HELD_BY_OPERATION })
  })

  test('so is one on a branch, whatever rule says its work landed', () => {
    const { root, wt } = setup('-b', 'topic')
    commitFile(wt, 'g.txt', 'g\n', 'topic work')
    sh(root, ['merge', '-q', '--no-ff', '-m', 'Merge topic', 'topic'])
    sh(root, ['push', '-q', 'origin', 'main'])
    expect(rowAt(root, wt).verdict).toBe('delete')
    // A pick of a commit already there stops with nothing to commit.
    git(['cherry-pick', 'HEAD~1'], wt)
    expect(rowAt(root, wt).evidence.branch).toBe('topic')
    expectHeld(root, wt, 'cherry-pick', 'a cherry-pick is in progress')
  })

  test('a detached worktree whose git dir is not found is review', () => {
    const { root, wt } = setup('--detach')
    settleHead(wt)
    expect(rowAt(root, wt).verdict).toBe('delete')
    // The repository resolves; its worktrees' git dirs, read after the list, do not.
    let listed = false
    const blind = interposedRunner((argv) => {
      if (argv.includes('worktree') && argv.includes('list')) listed = true
      return listed && argv.includes('--git-common-dir')
        ? { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' }
        : undefined
    })
    const row = rowAt(root, wt, { git: blind })
    expect(row.verdict).toBe('review')
    expect(row.risks).toEqual(['abandon-unmerged'])
    expect(row.notes.join('\n')).toContain('Its git dir was not found')
  })
})

describe('a lookup that fails costs its evidence, not the repository (#653, #655)', () => {
  let parent: string
  let checkout: string
  let featureSha: string

  /** Real git that counts its `ls-remote` calls and, when `fail` is set, fails them. */
  function lsRemoteGit(fail: boolean): { runner: CommandRunner; calls: () => number } {
    let calls = 0
    const runner = interposedRunner((argv) => {
      if (!argv.includes('ls-remote')) return undefined
      calls += 1
      return fail ? { exitCode: 128, stdout: '', stderr: 'fatal: unreachable\n' } : undefined
    })
    return { runner, calls: () => calls }
  }

  /** A signed-in `gh` whose `pr list` fails as it does for a repository the account cannot see. */
  const unseeingGh = cannedGh([], {
    listError: "GraphQL: Could not resolve to a Repository with the name 'acme/gone'.\n",
  })

  beforeAll(() => {
    parent = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-lookups-')))
    const pair = makeOriginAndCheckout({ parent })
    checkout = pair.checkout.dir
    git(['branch', 'merged'], checkout)
    git(['push', '-q', 'origin', 'merged'], checkout)
    git(['checkout', '-q', '-b', 'feature'], checkout)
    featureSha = pair.checkout.commit('feature: work', { 'feature.txt': 'feature\n' })
    git(['push', '-q', 'origin', 'feature'], checkout)
    git(['checkout', '-q', '-b', 'live', 'main'], checkout)
    pair.checkout.commit('live: work', { 'live.txt': 'live\n' })
    git(['checkout', '-q', 'main'], checkout)
  }, HOOK_TIMEOUT_MS)

  afterAll(() => {
    rmSync(parent, { recursive: true, force: true })
  }, HOOK_TIMEOUT_MS)

  const sweepHere = (o: Partial<SweepOptions>) =>
    sweepOne(checkout, { cwd: checkout, remotes: [''], offline: true, ...o })

  test('offline reads remote branches from the remote-tracking refs, never the remote', () => {
    const counted = lsRemoteGit(false)
    const before = git(['remote', 'get-url', 'origin'], checkout)
    git(['remote', 'set-url', 'origin', join(parent, 'gone.git')], checkout)
    try {
      const swept = sweepHere({ provider: 'none', git: counted.runner })
      expect(swept.error).toBeNull()
      expect(swept.notes).toEqual([])
      expect(counted.calls()).toBe(0)
      const remotes = rowsOf(swept.rows, 'remote')
      expect(remotes.get('origin/feature')?.evidence.sha).toBe(featureSha)
      // The symbolic `origin/HEAD` is not a branch.
      expect([...remotes.keys()].sort()).toEqual(['origin/feature', 'origin/main', 'origin/merged'])
      expect(rowsOf(swept.rows, 'branch').get('merged')?.verdict).toBe('delete')
    } finally {
      git(['remote', 'set-url', 'origin', before], checkout)
    }
  })

  test('offline with --branch reads only that branch', () => {
    const swept = sweepHere({ provider: 'none', branch: 'feature' })
    expect(swept.rows.filter((r) => r.kind === 'remote').map((r) => r.name)).toEqual([
      'origin/feature',
    ])
  })

  test('a failed ls-remote after a fetch is a note on the rows, not an error', () => {
    const failing = lsRemoteGit(true)
    const swept = sweepHere({ offline: false, provider: 'none', git: failing.runner })
    expect(swept.error).toBeNull()
    expect(swept.repo?.fetchedRemotes).toContain('origin')
    expect(failing.calls()).toBe(1)
    expect(swept.notes).toHaveLength(1)
    expect(swept.notes[0]).toContain('`git ls-remote origin` failed (fatal: unreachable)')
    const feature = rowsOf(swept.rows, 'remote').get('origin/feature')
    expect(feature?.evidence.sha).toBe(featureSha)
    expect(feature?.notes.at(-1)).toContain('`refs/remotes/origin/feature` on disk')
    expect(rowsOf(swept.rows, 'branch').get('merged')?.verdict).toBe('delete')
    expect(renderRepo(swept)).toContain('note: `git ls-remote origin` failed')
  })

  test('a pull request listing that fails leaves the rows on git evidence, with a note', () => {
    const sweepOpts = { provider: 'github', gh: unseeingGh } as const
    const swept = sweepHere(sweepOpts)
    expect(swept.error).toBeNull()
    expect(swept.repo?.provider?.listError).toContain('you cannot see it')
    expect(swept.notes).toHaveLength(1)
    expect(swept.notes[0]).toMatch(
      /^Listing PRs with `gh api` failed \(.*you cannot see it.*\); judged on git evidence alone\. Pass `--provider none` if this remote has no PRs\.$/,
    )
    const branches = rowsOf(swept.rows, 'branch')
    expect(branches.get('merged')?.verdict).toBe('delete')
    expect(branches.get('live')?.verdict).toBe('review')
    // The provider's error text is in the repository note, not on the rows.
    expect(branches.get('live')?.notes).toContain('No PR lookup (`gh api` failed).')
    expect(rowsOf(swept.rows, 'remote').has('origin/feature')).toBe(true)
    expect(renderRepo(swept)).toContain('note: Listing PRs with `gh api` failed')
    expect(
      JSON.parse(
        renderJson(
          sweep([checkout], { cwd: checkout, remotes: [''], offline: true, ...sweepOpts }),
        ),
      ).repos[0].notes,
    ).toEqual(swept.notes)
  })

  test('while the listing has failed, deleting a remote branch needs confirm-open-pr', () => {
    const swept = sweepHere({ provider: 'github', gh: unseeingGh })
    const remotes = rowsOf(swept.rows, 'remote')
    const merged = remotes.get('origin/merged')
    expect(merged?.verdict).toBe('delete')
    expect(merged?.risks).toEqual(['confirm-open-pr'])
    expect(merged?.notes).toContainEqual(expect.stringMatching(/open PR is unknown/))
    expect(remotes.get('origin/feature')?.risks).toContain('confirm-open-pr')
    // A local branch delete leaves any PR alone.
    expect(rowsOf(swept.rows, 'branch').get('merged')?.risks).toEqual([])
    // The default branch is never deleted, so it carries nothing.
    expect(remotes.get('origin/main')?.risks).toEqual([])
  })

  /** Real git, except that `origin` reads as `url`; the remote itself stays the fixture's. */
  const hostedAt = (url: string): CommandRunner =>
    interposedRunner((argv) =>
      isGetUrlOrigin(argv) ? { exitCode: 0, stdout: `${url}\n`, stderr: '' } : undefined,
    )

  test('the --provider none hint follows auto, not only a remote with no host', () => {
    const noteOf = (
      provider: 'auto' | 'github',
      url = 'https://git.example.com/acme/app.git',
    ): string | undefined => sweepHere({ provider, gh: unseeingGh, git: hostedAt(url) }).notes[0]
    const hint = 'Pass `--provider none` if this remote has no PRs.'
    expect(noteOf('auto')).toContain(hint)
    // Named outright for a hosted remote, the provider is the person's choice: no hint.
    expect(noteOf('github')).not.toContain(hint)
    // github.com is a forge: a failed listing there is about access (#653), not the provider.
    expect(noteOf('auto', 'https://github.com/acme/gone.git')).not.toContain(hint)
  })

  test('a fork whose parent is not named is noted as incomplete, and deleting a remote branch needs confirm-open-pr', () => {
    const gh = cannedGh([], { forkWithoutParent: true })
    const swept = sweepHere({
      provider: 'github',
      gh,
      git: hostedAt('https://github.com/me/app.git'),
    })
    expect(swept.error).toBeNull()
    expect(swept.repo?.provider?.listError).toBeUndefined()
    expect(swept.notes).toHaveLength(1)
    expect(swept.notes[0]).toMatch(
      /^The PR listing from `gh api` is incomplete \(the repository is a fork of its parent.*\), so a remote branch with no PR found needs confirm-open-pr to delete\./,
    )
    const lists = gh.calls.filter((argv) => argv[1] === 'list')
    expect(lists.every((argv) => argv.includes('github.com/me/app'))).toBe(true)
    const merged = rowsOf(swept.rows, 'remote').get('origin/merged')
    expect(merged?.verdict).toBe('delete')
    expect(merged?.risks).toEqual(['confirm-open-pr'])
    expect(rowsOf(swept.rows, 'branch').get('merged')?.risks).toEqual([])
  })

  test('in an incomplete listing a merged PR does not rule out an open one', () => {
    const gh = cannedGh(
      [{ number: 5, state: 'MERGED', headRefName: 'merged', headRefOid: 'moved' }],
      { forkWithoutParent: true },
    )
    const swept = sweepHere({
      provider: 'github',
      gh,
      git: hostedAt('https://github.com/me/app.git'),
    })
    const merged = rowsOf(swept.rows, 'remote').get('origin/merged')
    expect(merged?.verdict).toBe('delete')
    expect(merged?.risks).toEqual(['confirm-open-pr'])
  })

  test('a working gh with no PRs says none was found, on both rows', () => {
    const swept = sweepHere({ provider: 'github', gh: cannedGh([]) })
    expect(rowsOf(swept.rows, 'branch').get('live')?.notes).toContain('No PR found via `gh api`.')
    expect(rowsOf(swept.rows, 'remote').get('origin/feature')?.notes).toContain(
      'No PR found via `gh api`.',
    )
  })

  // `auto` asks GitHub for a github.com remote, which is a forge, so its note
  // gives no `--provider none` hint; `--provider github` on the fixture's
  // local-path remote, which names no forge, does.
  const hint = ' Pass `--provider none` if this remote has no PRs.'
  test.each(
    (
      [
        { provider: 'auto', git: hostedAt('https://github.com/acme/app.git'), tail: '' },
        { provider: 'github', git: undefined, tail: hint },
      ] as const
    ).flatMap((p) => [
      {
        ...p,
        missing: 'not installed',
        gh: cannedGh([], { installed: false }),
        why: '`gh` is not installed',
        fix: 'Install `gh`',
      },
      {
        ...p,
        missing: 'not signed in',
        gh: cannedGh([], { authenticated: false }),
        // `gh auth status` fails offline too, so the words allow for both.
        why: `\`gh\` is not signed in, or cannot reach ${p.provider === 'auto' ? 'github.com' : 'its host'}`,
        fix: 'Check `gh auth status`',
      },
    ]),
  )('provider $provider, gh $missing: named as the reason and gates remote deletes', (c) => {
    const sw = sweepHere({ provider: c.provider, gh: c.gh, git: c.git })
    expect(rowsOf(sw.rows, 'branch').get('live')?.notes).toContain(`No PR lookup (${c.why}).`)
    const remotes = rowsOf(sw.rows, 'remote')
    expect(remotes.get('origin/feature')?.notes).toContain(
      `Whether it has an open PR is unknown (${c.why}), so deleting it needs confirm-open-pr.`,
    )
    // Merged by ancestry, so still a delete, but it asks first.
    const merged = remotes.get('origin/merged')
    expect(merged?.verdict).toBe('delete')
    expect(merged?.risks).toContain('confirm-open-pr')
    // Deleting a local branch closes no PR.
    expect(rowsOf(sw.rows, 'branch').get('merged')?.risks ?? []).not.toContain('confirm-open-pr')
    expect(sw.notes).toEqual([
      `Could not check for open PRs: ${c.why}, so deleting a remote branch needs confirm-open-pr. ${c.fix}, or pass \`--allow confirm-open-pr\` once you have checked.${c.tail}`,
    ])
  })

  test('auto asks no provider for a remote that names no host, so nothing is gated', () => {
    // The fixture's remote is a local path: it can have no pull requests.
    const sw = sweepHere({ provider: 'auto', gh: cannedGh([], { installed: false }) })
    expect(rowsOf(sw.rows, 'remote').get('origin/merged')?.risks).not.toContain('confirm-open-pr')
    expect(rowsOf(sw.rows, 'branch').get('live')?.notes).toContain('No PR lookup (no provider).')
    expect(sw.notes).toEqual([])
  })

  test('with no provider, both rows say so rather than that no PR was found', () => {
    const none = sweepHere({ provider: 'none' })
    expect(rowsOf(none.rows, 'branch').get('live')?.notes).toContain('No PR lookup (no provider).')
    expect(rowsOf(none.rows, 'remote').get('origin/feature')?.notes).toContain(
      'No PR lookup (no provider).',
    )
    // `--provider none` says this remote has no forge: nothing to ask about.
    expect(rowsOf(none.rows, 'remote').get('origin/merged')?.risks).not.toContain('confirm-open-pr')
    expect(none.notes).toEqual([])
  })

  test('a glab that is missing gates remote deletes in its own words', () => {
    const gitlab = sweepHere({ provider: 'gitlab', glab: cannedGlab([], { installed: false }) })
    expect(rowsOf(gitlab.rows, 'remote').get('origin/merged')?.risks).toContain('confirm-open-pr')
    expect(gitlab.notes[0]).toMatch(
      /^Could not check for open merge requests: `glab` is not installed, .* Install `glab`,/,
    )
  })

  for (const [gh, how] of [
    [cannedGh([], { installed: false }), 'gh not installed'],
    [cannedGh([], { listError: 'no git remotes found' }), 'a listing that would fail'],
  ] as const) {
    test(`a repository with no remote has no remote branch to gate, so no note (${how})`, () => {
      const dir = join(parent, `no-remote-${how.replace(/ /g, '-')}`)
      mkdirSync(dir)
      makeGitFixture({ dir, initialBranch: 'main' })
      commit(dir, 'initial commit')
      const sw = sweepOne(dir, { cwd: dir, remotes: [''], offline: true, provider: 'github', gh })
      expect(sw.error).toBeNull()
      expect(sw.notes).toEqual([])
    })
  }

  test('another remote named `origin/...` lends origin none of its branches', (ctx) => {
    const nested = join(parent, 'nested')
    mkdirSync(nested)
    const { checkout: dir, origin } = makeOriginAndCheckout({ parent: nested })
    // Older git allows a remote named `origin/mirror`, whose refs sit under
    // refs/remotes/origin/. A git that refuses the name cannot get here.
    const added = new Git(dir.dir).raw(['remote', 'add', 'origin/mirror', origin.dir])
    if (added.exitCode !== 0) {
      ctx.skip(`this git refuses the remote name: ${added.stderr.trim()}`)
      return
    }
    const head = git(['rev-parse', 'HEAD'], dir.dir).trim()
    git(['update-ref', 'refs/remotes/origin/mirror/main', head], dir.dir)
    const sw = sweepOne(dir.dir, { cwd: dir.dir, remotes: [''], offline: true, provider: 'none' })
    expect([...rowsOf(sw.rows, 'remote').keys()].filter((n) => n.includes('mirror'))).toEqual([])
  })

  test('offline, a remote with no tracking refs on disk says so', () => {
    const dir = join(parent, 'never-fetched')
    mkdirSync(dir)
    makeGitFixture({ dir, initialBranch: 'main' })
    commit(dir, 'initial commit')
    git(['remote', 'add', 'origin', join(parent, 'nowhere.git')], dir)
    const sw = sweepOne(dir, { cwd: dir, remotes: [''], offline: true, provider: 'none' })
    expect(sw.notes).toContainEqual(
      expect.stringMatching(/^No remote-tracking refs for `origin` on disk/),
    )
  })
})
