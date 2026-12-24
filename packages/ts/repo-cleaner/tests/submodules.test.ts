/**
 * Worktrees with submodules: the sweep reads each submodule, and `apply`
 * removes a clean one with `--force`, which plain `git worktree remove` needs
 * for any worktree with a checked-out submodule.
 *
 * Fixture: a superproject `worker` (remote `store.git`) whose `main` records a
 * submodule `sub` (remote `sub/store.git`), which records a submodule `inner`
 * of its own (remote `inner/store.git`). A linked worktree `wt` on `feat`
 * checks both out; `feat` is merged into `main` and pushed, so the worktree
 * is otherwise safe to delete.
 */

import { afterEach, describe, expect, test } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Git } from '@osdlc/typed-git'
import { makeBareAndWorker } from '@osdlc/typed-git/testing'

import { sh } from './helpers.ts'
import type { Approval } from '../src/approval.ts'
import { worktreeStamp } from '../src/archive.ts'
import { candidatesOf } from '../src/candidates.ts'
import {
  archiveCandidates,
  check,
  removeCandidate,
  run as runPreview,
  type RunOptions,
} from '../src/clean.ts'
import { plan as makePlan, type Plan } from '../src/plan.ts'
import type { Receipt } from '../src/receipt.ts'
import { inspectSubmodules, submoduleHazards, worktreeGitDirs } from '../src/submodules.ts'
import { inspectWorktree, sweep } from '../src/sweep.ts'
import type { Kind, Sweep, WorktreeRow } from '../src/types.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

/** Submodule clones from a path need `file` transport, which git disables by default. */
const FILE = ['-c', 'protocol.file.allow=always']

interface Fixture {
  root: string
  worktree: string
  /** The worktree's private git dir, where its submodules keep theirs. */
  gitDir: string
}

/** A bare remote and a worker pushed to it, with one commit. */
function pushedRepo(): { worker: string; bare: string } {
  const pair = makeBareAndWorker()
  cleanups.push(pair.cleanup)
  sh(pair.worker.dir, ['commit', '--allow-empty', '-m', 'initial'])
  sh(pair.worker.dir, ['push', '-q', '-u', 'origin', 'main'])
  return { worker: realpathSync(pair.worker.dir), bare: realpathSync(pair.bare.dir) }
}

/**
 * `checkout: false` leaves the worktree's submodules uninitialized, as
 * `git worktree add` without `--recurse-submodules` does: an empty directory each.
 * `path` is where the submodule goes, `sub` by default.
 */
function buildFixture(opts: { nested?: boolean; checkout?: boolean; path?: string } = {}): Fixture {
  const sub = pushedRepo()
  if (opts.nested === true) {
    const inner = pushedRepo()
    sh(sub.worker, [...FILE, 'submodule', 'add', '-q', inner.bare, 'inner'])
    sh(sub.worker, ['commit', '-q', '-m', 'add inner'])
    sh(sub.worker, ['push', '-q', 'origin', 'main'])
  }
  const top = pushedRepo()
  const root = top.worker
  sh(root, [...FILE, 'submodule', 'add', '-q', sub.bare, opts.path ?? 'sub'])
  sh(root, ['commit', '-q', '-m', 'add sub'])
  sh(root, ['push', '-q', 'origin', 'main'])

  const worktree = join(root, '..', 'wt')
  sh(root, ['worktree', 'add', '-q', '-b', 'feat', worktree, 'main'])
  const wt = realpathSync(worktree)
  if (opts.checkout !== false) {
    sh(wt, [...FILE, 'submodule', 'update', '-q', '--init', '--recursive'])
  }
  sh(wt, ['commit', '--allow-empty', '-m', 'feat: work'])
  sh(root, ['merge', '-q', '--no-ff', '-m', 'Merge feat', 'feat'])
  sh(root, ['push', '-q', 'origin', 'main'])
  const gitDir = new Git(wt).gitDir()!
  return { root, worktree: wt, gitDir }
}

function worktreeRow(fx: Fixture): WorktreeRow {
  const { rows } = sweep([fx.root], { cwd: fx.root, only: ['worktree'] }).repos[0]!
  return rows.find((r): r is WorktreeRow => r.kind === 'worktree' && r.name === fx.worktree)!
}

function planOf(
  fx: Fixture,
  only: Kind[] = ['worktree'],
): {
  plan: Plan
  swept: Sweep
} {
  const swept = sweep([fx.root], { cwd: fx.root, only })
  return { plan: makePlan(swept), swept }
}

const wtId = (fx: Fixture): string => `worktree:${fx.worktree}`

/**
 * Check the plan with the worktree picked, then run it. `checkWith` is the
 * sweep the check reads instead of sweeping again, as a preview straight after
 * a sweep does; the run always sweeps again.
 */
function run(
  fx: Fixture,
  plan: Plan,
  opts: Partial<RunOptions> & { checkWith?: Sweep } = {},
  allow: Approval['allow'] = [],
  select: string[] = [wtId(fx)],
): Receipt {
  const { checkWith, ...runOpts } = opts
  const preview = check(plan, { select, allow }, { cwd: fx.root, sweep: checkWith })
  return runPreview(preview, { cwd: fx.root, source: 'plan.json', ...runOpts })
}

describe('inspectSubmodules', () => {
  test('a clean, pushed submodule needs the force and loses nothing', () => {
    const fx = buildFixture()
    const report = inspectSubmodules(new Git(fx.root), fx.worktree)
    expect(report.forceRequired).toBe(true)
    expect(report.submodules).toMatchObject([
      { path: 'sub', populated: true, dirtyFiles: 0, unpushedCommits: 0, stashes: 0, error: null },
    ])
    expect(report.submodules[0]!.gitDir).toBe(join(fx.gitDir, 'modules', 'sub'))
    expect(submoduleHazards(report)).toEqual([])
  })

  test('a worktree without submodules reports none and needs no force', () => {
    const fx = buildFixture()
    const plain = join(fx.root, '..', 'plain')
    sh(fx.root, ['worktree', 'add', '-q', '--detach', plain, 'main~2'])
    const report = inspectSubmodules(new Git(fx.root), realpathSync(plain))
    expect(report).toMatchObject({ submodules: [], forceRequired: false })
  })

  test('reads nested submodules through their parents', () => {
    const fx = buildFixture({ nested: true })
    const inner = join(fx.worktree, 'sub', 'inner')
    sh(inner, ['commit', '--allow-empty', '-m', 'local only'])
    const report = inspectSubmodules(new Git(fx.root), fx.worktree)
    expect(report.submodules.map((s) => s.path)).toEqual(['sub', 'sub/inner'])
    expect(report.unpushed.map((s) => [s.path, s.unpushedCommits])).toEqual([['sub/inner', 1]])
    // The new inner commit shows in `sub` as a changed gitlink.
    expect(report.dirty.map((s) => s.path)).toEqual(['sub'])
  })

  test('counts a stash, which lives in the worktree-private git dir', () => {
    const fx = buildFixture()
    const sub = join(fx.worktree, 'sub')
    writeFileSync(join(sub, 'scratch.txt'), 'wip\n')
    sh(sub, ['stash', 'push', '-q', '--include-untracked'])
    const report = inspectSubmodules(new Git(fx.root), fx.worktree)
    expect(report.unpushed).toMatchObject([{ path: 'sub', stashes: 1, unpushedCommits: 0 }])
    expect(submoduleHazards(report, { discard: true })).toEqual([
      'submodule sub (1 stash) holds work no remote has',
    ])
  })

  test('finds the git dir a deinit leaves behind, and the work in it', () => {
    const fx = buildFixture()
    sh(join(fx.worktree, 'sub'), ['commit', '--allow-empty', '-m', 'local only'])
    sh(fx.worktree, ['submodule', 'deinit', '-q', '-f', 'sub'])
    const report = inspectSubmodules(new Git(fx.root), fx.worktree)
    expect(report.forceRequired).toBe(true)
    expect(report.submodules).toMatchObject([
      { path: 'sub', populated: false, recorded: expect.any(String) },
      { path: 'sub', populated: false, recorded: null, unpushedCommits: 1 },
    ])
  })

  test('reads a gone worktree through its git dir', () => {
    const fx = buildFixture()
    sh(join(fx.worktree, 'sub'), ['commit', '--allow-empty', '-m', 'local only'])
    rmSync(fx.worktree, { recursive: true, force: true })
    const common = new Git(fx.root).gitCommonDir()!
    expect(worktreeGitDirs(common).get(fx.worktree)).toBe(fx.gitDir)
    const report = inspectSubmodules(new Git(fx.root), fx.worktree, { gitDir: fx.gitDir })
    expect(report.unpushed).toMatchObject([{ path: 'sub', unpushedCommits: 1 }])
  })
})

describe('sweeping a worktree with submodules', () => {
  test('clean and pushed: safe to delete, removed with --force', () => {
    const fx = buildFixture()
    const row = worktreeRow(fx)
    expect(row.verdict).toBe('delete')
    expect(row.action).toBe('remove')
    expect(row.evidence.forcedForSubmodules).toBe(true)
    expect(row.why).toMatch(/submodules are clean and pushed, so the remove is forced/)
    expect(row.commands).toEqual([`git -C ${fx.root} worktree remove --force ${fx.worktree}`])
    expect(row.evidence.submodules).toMatchObject([
      { path: 'sub', populated: true, dirtyFiles: 0, unpushedCommits: 0 },
    ])
  })

  test("an unpushed submodule commit needs abandon-unmerged, as the worktree's own would", () => {
    const fx = buildFixture()
    sh(join(fx.worktree, 'sub'), ['commit', '--allow-empty', '-m', 'local only'])
    const row = worktreeRow(fx)
    expect(row.verdict).toBe('review')
    expect(row.action).toBe('remove')
    expect(row.blockers).toEqual([])
    // The new commit also moves the gitlink, which the superproject shows as a change.
    expect(row.risks).toEqual(['abandon-unmerged', 'discard-changes'])
    expect(row.why).toMatch(/unpushed work in submodule sub \(1 unpushed commit\)/)
  })

  test('a submodule stash needs abandon-unmerged alone', () => {
    const fx = buildFixture()
    const sub = join(fx.worktree, 'sub')
    writeFileSync(join(sub, 'scratch.txt'), 'wip\n')
    sh(sub, ['stash', 'push', '-q', '--include-untracked'])
    const row = worktreeRow(fx)
    expect(row.risks).toEqual(['abandon-unmerged'])
    expect(row.why).toMatch(/sub \(1 stash\)/)
  })

  test('a dirty submodule needs discard-changes', () => {
    const fx = buildFixture()
    writeFileSync(join(fx.worktree, 'sub', 'scratch.txt'), 'wip\n')
    const row = worktreeRow(fx)
    expect(row.verdict).toBe('review')
    expect(row.risks).toEqual(['discard-changes'])
    expect(row.evidence.submoduleDirtyFiles).toBe(1)
    expect(row.why).toBe('1 dirty file, 1 in submodule sub')
  })

  test('hidden index flags inside a submodule block, as in the worktree itself', () => {
    const fx = buildFixture()
    const sub = join(fx.worktree, 'sub')
    writeFileSync(join(sub, 'tracked.txt'), 'x\n')
    sh(sub, ['add', 'tracked.txt'])
    sh(sub, ['commit', '-q', '-m', 'tracked'])
    sh(sub, ['push', '-q', 'origin', 'HEAD:refs/heads/tracked'])
    sh(sub, ['fetch', '-q', 'origin'])
    sh(sub, ['update-index', '--skip-worktree', 'tracked.txt'])
    const row = worktreeRow(fx)
    expect(row.verdict).toBe('blocked')
    expect(row.blockers).toContain('hidden-index-flags')
    expect(row.evidence.hiddenIndexPaths).toEqual(['sub/tracked.txt'])
  })

  test('a repository in a tracked directory of a submodule blocks', () => {
    const fx = buildFixture()
    const sub = join(fx.worktree, 'sub')
    mkdirSync(join(sub, 'lib'))
    writeFileSync(join(sub, 'lib', 'x.txt'), 'x\n')
    sh(sub, ['add', 'lib/x.txt'])
    sh(sub, ['commit', '-q', '-m', 'lib'])
    sh(sub, ['push', '-q', 'origin', 'HEAD:main'])
    sh(sub, ['init', '-q', 'lib'])
    expect(worktreeRow(fx)).toMatchObject({
      verdict: 'blocked',
      blockers: ['nested-repository'],
      evidence: { nestedRepositories: ['sub/lib/'] },
    })
  })

  test('files where a submodule is not checked out need discard-changes', () => {
    const fx = buildFixture({ checkout: false })
    const dir = join(fx.worktree, 'sub')
    expect(worktreeRow(fx)).toMatchObject({ verdict: 'delete', risks: [] })
    mkdirSync(join(dir, 'notes', 'empty'), { recursive: true })
    expect(worktreeRow(fx)).toMatchObject({ verdict: 'delete', risks: [] })
    symlinkSync(fx.root, join(dir, 'notes', 'link'))
    expect(sh(fx.worktree, ['status', '--porcelain'])).toBe('')
    expect(worktreeRow(fx)).toMatchObject({
      verdict: 'review',
      risks: ['discard-changes'],
      evidence: { submoduleDirtyFiles: 1 },
      notes: expect.arrayContaining([
        'Submodule sub is not checked out, but its directory holds 1 file; git status does not show it.',
      ]) as unknown,
    })
    // Not dropped into an archive either, which holds nothing of a submodule.
    const { plan } = planOf(fx)
    const archived = check(
      plan,
      { select: [wtId(fx)], allow: ['discard-archived'] },
      { cwd: fx.root, archive: {} },
    )
    expect(archived.dropped).toMatchObject([{ detail: 'needs discard-changes' }])
    expect(run(fx, plan, {}, ['discard-changes']).status).toBe('complete')
    expect(existsSync(fx.worktree)).toBe(false)
  })

  test('a repository where a submodule is not checked out blocks', () => {
    const fx = buildFixture({ checkout: false })
    sh(fx.root, ['init', '-q', join(fx.worktree, 'sub', 'deep', 'inner')])
    expect(worktreeRow(fx)).toMatchObject({
      verdict: 'blocked',
      blockers: ['nested-repository'],
      evidence: { nestedRepositories: ['sub/deep/inner/'] },
    })
  })

  test.skipIf(process.getuid?.() === 0)(
    'a directory that cannot be read where a submodule is not checked out blocks',
    () => {
      const fx = buildFixture({ checkout: false })
      const dir = join(fx.worktree, 'sub', 'closed')
      mkdirSync(dir)
      chmodSync(dir, 0)
      try {
        expect(worktreeRow(fx)).toMatchObject({
          verdict: 'blocked',
          blockers: ['submodule-unreadable'],
        })
      } finally {
        chmodSync(dir, 0o700)
      }
    },
  )

  test('files behind a link in the place of a parent directory are not the worktree’s', () => {
    const fx = buildFixture({ checkout: false, path: 'vendor/sub' })
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-elsewhere-')))
    cleanups.push(() => rmSync(elsewhere, { recursive: true, force: true }))
    mkdirSync(join(elsewhere, 'sub'))
    writeFileSync(join(elsewhere, 'sub', 'a.txt'), 'x\n')
    rmSync(join(fx.worktree, 'vendor'), { recursive: true })
    symlinkSync(elsewhere, join(fx.worktree, 'vendor'))
    expect(worktreeRow(fx).evidence.submoduleDirtyFiles).toBe(0)
  })

  test.each(['renamed', 'intent to add', 'renamed from', 'in conflict', 'a submodule in HEAD'])(
    'a repository in the place of a tracked file blocks, whatever change git shows (%s)',
    (how) => {
      const fx = buildFixture({ checkout: false })
      const at = fx.worktree
      writeFileSync(join(at, 'f.txt'), 'a line\nand another\n')
      sh(at, ['add', 'f.txt'])
      sh(at, ['commit', '-q', '-m', 'f'])
      let path = 'f.txt'
      if (how === 'renamed') {
        path = 'g.txt'
        sh(at, ['mv', 'f.txt', path])
      } else if (how === 'intent to add') {
        path = 'i.txt'
        writeFileSync(join(at, path), 'new\n')
        sh(at, ['add', '-N', path])
      } else if (how === 'renamed from') {
        renameSync(join(at, path), join(at, 'm.txt'))
        sh(at, ['add', '-N', 'm.txt'])
      } else if (how === 'in conflict') {
        sh(at, ['branch', 'other'])
        writeFileSync(join(at, path), 'ours\n')
        sh(at, ['commit', '-qam', 'ours'])
        sh(at, ['checkout', '-q', 'other'])
        writeFileSync(join(at, path), 'theirs\n')
        sh(at, ['commit', '-qam', 'theirs'])
        expect(() => sh(at, ['merge', '-q', 'feat'])).toThrow()
      } else {
        path = 'sub'
        const blob = sh(at, ['rev-parse', 'HEAD:f.txt']).trim()
        sh(at, ['update-index', '--force-remove', path])
        sh(at, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`])
      }
      rmSync(join(at, path), { recursive: true, force: true })
      sh(at, ['init', '-q', path])
      sh(join(at, path), ['commit', '-q', '--allow-empty', '-m', 'only here'])
      const row = worktreeRow(fx)
      expect(row.blockers).toContain('nested-repository')
      expect(row.evidence.nestedRepositories).toEqual([`${path}/`])
    },
  )

  test('a submodule with a staged change or in conflict is no nested repository', () => {
    const fx = buildFixture()
    const at = join(fx.worktree, 'sub')
    const point = (from: string, message: string): void => {
      sh(at, ['checkout', '-q', from])
      sh(at, ['commit', '-q', '--allow-empty', '-m', message])
      sh(fx.worktree, ['commit', '-qam', message])
    }
    const start = sh(at, ['rev-parse', 'HEAD']).trim()
    sh(fx.worktree, ['branch', 'other'])
    point(start, 'ours')
    sh(fx.worktree, ['checkout', '-q', 'other'])
    point(start, 'theirs')
    expect(() => sh(fx.worktree, ['merge', '-q', 'feat'])).toThrow()
    expect(sh(fx.worktree, ['status', '--porcelain'])).toContain('UU sub')
    expect(worktreeRow(fx).blockers).not.toContain('nested-repository')
  })

  test('a directory replaced by a link to a repository does not block', () => {
    const fx = buildFixture()
    mkdirSync(join(fx.worktree, 'lib'))
    writeFileSync(join(fx.worktree, 'lib', 'x.txt'), 'x\n')
    sh(fx.worktree, ['add', 'lib/x.txt'])
    rmSync(join(fx.worktree, 'lib'), { recursive: true })
    symlinkSync(fx.root, join(fx.worktree, 'lib'))
    expect(worktreeRow(fx)).toMatchObject({ verdict: 'review', blockers: [] })
  })

  test('a gone worktree whose git dir keeps unpushed submodule work needs abandon-unmerged', () => {
    const fx = buildFixture()
    sh(join(fx.worktree, 'sub'), ['commit', '--allow-empty', '-m', 'local only'])
    rmSync(fx.worktree, { recursive: true, force: true })
    const row = worktreeRow(fx)
    expect(row.evidence.onDisk).toBe(false)
    expect(row.verdict).toBe('review')
    expect(row.action).toBe('prune')
    expect(row.risks).toEqual(['abandon-unmerged'])
    expect(row.commands).toEqual([`git -C ${fx.root} worktree remove ${fx.worktree}`])
  })
})

describe('a worktree git cannot read', () => {
  /** Each way to break the fixture's worktree, and the blocker it gets. */
  const BREAKS: [string, string, (fx: Fixture) => void][] = [
    [
      "a submodule's git dir is lost",
      'submodule-unreadable',
      (fx) => rmSync(join(fx.gitDir, 'modules', 'sub'), { recursive: true }),
    ],
    [
      "a nested submodule's git dir is lost",
      'submodule-unreadable',
      (fx) => rmSync(join(fx.gitDir, 'modules', 'sub', 'modules', 'inner'), { recursive: true }),
    ],
    [
      "a submodule's .git is an empty directory",
      'submodule-unreadable',
      (fx) => emptyDotGit(join(fx.worktree, 'sub')),
    ],
    [
      'its index is damaged',
      'worktree-unreadable',
      (fx) => writeFileSync(join(fx.gitDir, 'index'), 'junk\n'),
    ],
    [
      'its .git names a git dir that is gone',
      'worktree-unreadable',
      (fx) => writeFileSync(join(fx.worktree, '.git'), 'gitdir: /nowhere\n'),
    ],
  ]

  /** Where git finds this, it reads the repository around `dir`, if there is one. */
  function emptyDotGit(dir: string): void {
    rmSync(join(dir, '.git'), { recursive: true })
    mkdirSync(join(dir, '.git'))
  }

  /** The fixture, with a second merged worktree on `fine` beside the first. */
  function twoWorktrees(): { fx: Fixture; fine: string } {
    const fx = buildFixture({ nested: true })
    const fine = join(fx.root, '..', 'fine')
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'fine', fine, 'main'])
    sh(fine, ['commit', '--allow-empty', '-m', 'feat: fine'])
    sh(fx.root, ['merge', '-q', '--no-ff', '-m', 'Merge fine', 'fine'])
    sh(fx.root, ['push', '-q', 'origin', 'main'])
    return { fx, fine: realpathSync(fine) }
  }

  test.each(BREAKS)('is blocked, and the others are judged: %s', (_what, blocker, breakIt) => {
    const { fx, fine } = twoWorktrees()
    expect(worktreeRow(fx).verdict).toBe('delete')
    breakIt(fx)
    const repo = sweep([fx.root], { cwd: fx.root, only: ['worktree', 'branch'] }).repos[0]!
    expect(repo.error).toBeNull()
    const rowOf = (id: string) => repo.rows.find((r) => r.id === id)
    const row = rowOf(wtId(fx)) as WorktreeRow
    expect(row).toMatchObject({ verdict: 'blocked', action: null, blockers: [blocker] })
    expect(row.commands).toEqual([])
    expect(row.notes).toEqual([expect.stringMatching(/^Could not read /)])
    // Not 0, which would say that it is clean.
    expect(row.evidence).not.toHaveProperty('dirtyFiles')
    expect(row.evidence).not.toHaveProperty('unpushedCommits')
    // Newer git (2.56) words a `.git` file that leads nowhere as a gitfile that does not point to a repository.
    expect(row.evidence.readError).toMatch(
      /not (a|recognized as a) git repository|not point to a valid repository|index file/,
    )
    expect(rowOf('branch:feat')).toMatchObject({ verdict: 'keep' })
    expect(rowOf(`worktree:${fine}`)).toMatchObject({ verdict: 'delete', blockers: [] })
    expect(rowOf('branch:fine')).toMatchObject({ verdict: 'delete' })
  })

  test('a worktree inside the main checkout is not judged by the files of that checkout', () => {
    const { fx } = twoWorktrees()
    const inside = join(fx.root, 'inside')
    writeFileSync(join(fx.root, '.git', 'info', 'exclude'), 'inside\n')
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'inside', inside, 'main'])
    writeFileSync(join(inside, 'new.txt'), 'only here\n')
    emptyDotGit(inside)
    expect(sh(inside, ['status', '--porcelain'])).toBe('')
    const { rows } = sweep([fx.root], { cwd: fx.root, only: ['worktree'] }).repos[0]!
    expect(rows.find((r) => r.name === inside)).toMatchObject({
      verdict: 'blocked',
      blockers: ['worktree-unreadable'],
      evidence: { readError: 'its .git is not a git repository' },
    })
    // Older git (2.43) passes over a link that leads round in a circle, too; 2.56 fails on it.
    rmSync(join(inside, '.git'), { recursive: true })
    symlinkSync('.git', join(inside, '.git'))
    expect(inspectSubmodules(new Git(fx.root), inside).error).toMatch(
      /^its \.git is not a git repository$|error reading /,
    )
  })

  test('a submodule that keeps its git dir in its checkout is read as any other', () => {
    const fx = buildFixture()
    const sub = join(fx.worktree, 'sub')
    rmSync(join(sub, '.git'))
    renameSync(join(fx.gitDir, 'modules', 'sub'), join(sub, '.git'))
    sh(fx.root, ['config', '-f', join(sub, '.git', 'config'), '--unset', 'core.worktree'])
    expect(worktreeRow(fx)).toMatchObject({ verdict: 'delete', blockers: [] })
    emptyDotGit(sub)
    expect(worktreeRow(fx).blockers).toEqual(['submodule-unreadable'])
  })

  test.skipIf(process.getuid?.() === 0 || process.platform === 'win32')(
    'one whose directory may not be entered is not taken for a gone one',
    () => {
      const { fx, fine } = twoWorktrees()
      chmodSync(fx.worktree, 0)
      try {
        const { rows } = sweep([fx.root], { cwd: fx.root }).repos[0]!
        const rowOf = (id: string) => rows.find((r) => r.id === id)
        expect(rowOf(wtId(fx))).toMatchObject({
          verdict: 'blocked',
          action: null,
          blockers: ['worktree-unreadable'],
          evidence: { onDisk: true, directoryLeft: false },
        })
        expect(rowOf('branch:feat')).toMatchObject({ verdict: 'keep' })
        expect(rowOf(`worktree:${fine}`)).toMatchObject({ verdict: 'delete' })
      } finally {
        chmodSync(fx.worktree, 0o700)
      }
    },
  )

  test('a lock on it is still reported', () => {
    const { fx } = twoWorktrees()
    sh(fx.root, ['worktree', 'lock', '--reason', 'mine', fx.worktree])
    writeFileSync(join(fx.gitDir, 'index'), 'junk\n')
    expect(worktreeRow(fx).blockers).toEqual(['locked-worktree', 'worktree-unreadable'])
  })

  test.each(BREAKS)('broken after the plan, only its row is dropped: %s', (_what, _b, breakIt) => {
    const { fx, fine } = twoWorktrees()
    const { plan } = planOf(fx)
    breakIt(fx)
    const everything = ['abandon-unmerged' as const, 'discard-changes' as const]
    const receipt = run(fx, plan, {}, everything, [wtId(fx), `worktree:${fine}`])
    expect(receipt.dropped.map((d) => d.row)).toEqual([wtId(fx)])
    expect(receipt.steps).toMatchObject([{ action: 'remove-worktree', result: 'ok' }])
    expect(existsSync(fx.worktree)).toBe(true)
    expect(existsSync(fine)).toBe(false)
  })

  test.each(BREAKS)('broken right before its remove, it is refused: %s', (_what, _b, breakIt) => {
    const { fx } = twoWorktrees()
    const { plan } = planOf(fx)
    const receipt = run(fx, plan, { onStep: () => breakIt(fx) }, ['discard-changes'])
    expect(receipt.steps).toMatchObject([{ action: 'remove-worktree', result: 'failed' }])
    expect(receipt.steps[0]!.error).toMatch(/^refused: could not read /)
    expect(existsSync(join(fx.worktree, 'sub'))).toBe(true)
  })
})

describe('a submodule whose directory is missing', () => {
  /** The fixture with `sub` never checked out in the worktree, and its empty directory removed. */
  function missingFixture(): Fixture {
    const fx = buildFixture({ checkout: false })
    rmdirSync(join(fx.worktree, 'sub'))
    expect(new Git(fx.worktree).statusPorcelain()).toEqual([' D sub'])
    return fx
  }

  test('is not a dirty file: the worktree is judged as clean, and a note names it', () => {
    const fx = missingFixture()
    const row = worktreeRow(fx)
    expect(row.evidence.dirtyFiles).toBe(0)
    expect(row.evidence.missingSubmodules).toEqual(['sub'])
    expect(row.verdict).toBe('delete')
    expect(row.why).toMatch(/; submodule sub is not checked out, so the remove is forced$/)
    expect(row.risks).toEqual([])
    expect(row.notes).toEqual([
      'Submodule sub is not checked out (its directory is missing); not counted as a dirty file.',
    ])
    expect(new Git(fx.root).try.worktreeRemove(fx.worktree).ok).toBe(false)
    expect(row.commands).toEqual([`git -C ${fx.root} worktree remove --force ${fx.worktree}`])
  })

  test('a run removes the worktree with no grant', () => {
    const fx = missingFixture()
    const { plan } = planOf(fx)
    const receipt = run(fx, plan)
    expect(receipt.status).toBe('complete')
    expect(existsSync(fx.worktree)).toBe(false)
  })

  test('with a stray file too, the notes list the file and not the submodule', () => {
    const fx = buildFixture({ checkout: false, path: 'deps/café lib' })
    rmdirSync(join(fx.worktree, 'deps', 'café lib'))
    writeFileSync(join(fx.worktree, 'scratch.md'), 'a note\n', 'utf-8')
    const row = worktreeRow(fx)
    expect(row.evidence.dirtyFiles).toBe(1)
    expect(row.evidence.missingSubmodules).toEqual(['deps/café lib'])
    expect(row.notes).toContain('Uncommitted: `scratch.md`.')
    expect(row.notes.filter((n) => n.startsWith('Uncommitted:'))).toHaveLength(1)
  })

  test('a path git quotes in its status is matched too', () => {
    const fx = buildFixture({ checkout: false, path: 'deps/café lib' })
    rmdirSync(join(fx.worktree, 'deps', 'café lib'))
    expect(new Git(fx.worktree).statusPorcelain()).toEqual([' D "deps/caf\\303\\251 lib"'])
    const row = worktreeRow(fx)
    expect(row.evidence.dirtyFiles).toBe(0)
    expect(row.evidence.missingSubmodules).toEqual(['deps/café lib'])
    expect(row.verdict).toBe('delete')
  })

  test('a nested one is not a dirty file of its parent submodule either', () => {
    const fx = buildFixture({ nested: true })
    rmSync(join(fx.worktree, 'sub', 'inner'), { recursive: true, force: true })
    // The parent shows ` D inner`, and the worktree ` M sub`.
    expect(new Git(fx.worktree).statusPorcelain()).toEqual([' M sub'])
    const row = worktreeRow(fx)
    expect(row.evidence.dirtyFiles).toBe(0)
    expect(row.evidence.submoduleDirtyFiles).toBe(0)
    expect(row.evidence.missingSubmodules).toEqual(['sub/inner'])
    expect(row.verdict).toBe('delete')
    expect(row.risks).toEqual([])
    const receipt = run(fx, planOf(fx).plan)
    expect(receipt.status).toBe('complete')
    expect(existsSync(fx.worktree)).toBe(false)
  })

  test('a nested one beside a modified file still leaves its parent dirty', () => {
    const fx = buildFixture({ nested: true })
    rmSync(join(fx.worktree, 'sub', 'inner'), { recursive: true, force: true })
    writeFileSync(join(fx.worktree, 'sub', 'scratch.txt'), 'wip\n')
    const row = worktreeRow(fx)
    expect(row.evidence.dirtyFiles).toBe(1)
    expect(row.evidence.submoduleDirtyFiles).toBe(1)
    expect(row.evidence.missingSubmodules).toEqual(['sub/inner'])
    expect(row.risks).toEqual(['discard-changes'])
  })

  test('a directory removed after the plan drops the row, whose remove was not forced', () => {
    const fx = buildFixture({ checkout: false })
    const { plan, swept } = planOf(fx)
    expect(swept.repos[0]!.rows.find((r) => r.id === wtId(fx))?.commands).toEqual([
      `git -C ${fx.root} worktree remove ${fx.worktree}`,
    ])
    rmdirSync(join(fx.worktree, 'sub'))
    const receipt = run(fx, plan)
    expect(receipt.dropped).toMatchObject([{ row: wtId(fx), reason: 'changed' }])
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('an archive snapshot keeps it as HEAD has it', () => {
    const fx = missingFixture()
    writeFileSync(join(fx.worktree, 'new.txt'), 'wip\n')
    const tree = worktreeStamp(new Git(fx.worktree), {}, true).split(':')[1]!
    expect(sh(fx.root, ['ls-tree', '--name-only', tree])).toBe('.gitmodules\nnew.txt\nsub')
  })

  test('a different commit staged for it is still dirty', () => {
    const fx = missingFixture()
    const other = sh(fx.root, ['-C', 'sub', 'commit-tree', '-m', 'other', 'HEAD^{tree}'])
    sh(fx.worktree, ['update-index', '--cacheinfo', `160000,${other},sub`])
    const row = worktreeRow(fx)
    expect(row.evidence.dirtyFiles).toBe(1)
    expect(row.evidence.missingSubmodules).toBeUndefined()
    expect(row.verdict).toBe('review')
    expect(row.risks).toEqual(['discard-changes'])
  })

  test('a directory replaced by a regular file is still dirty', () => {
    const fx = missingFixture()
    writeFileSync(join(fx.worktree, 'sub'), 'not a submodule\n')
    const row = worktreeRow(fx)
    expect(row.evidence.dirtyFiles).toBe(1)
    expect(row.evidence.missingSubmodules).toBeUndefined()
    expect(row.verdict).toBe('review')
    expect(row.risks).toEqual(['discard-changes'])
  })
})

describe('inspectWorktree', () => {
  test('judges one worktree as the sweep does, its submodules included', () => {
    const fx = buildFixture({ nested: true })
    sh(join(fx.worktree, 'sub', 'inner'), ['commit', '--allow-empty', '-m', 'local only'])
    const row = inspectWorktree(fx.worktree, { cwd: fx.root })
    expect(row.kind).toBe('worktree')
    expect(row.id).toBe(wtId(fx))
    expect(row.evidence.forcedForSubmodules).toBe(true)
    expect(row.evidence.submodules).toMatchObject([
      { path: 'sub', populated: true, dirtyFiles: 1, unpushedCommits: 0, stashes: 0 },
      { path: 'sub/inner', populated: true, dirtyFiles: 0, unpushedCommits: 1, stashes: 0 },
    ])
    expect(row.evidence.submoduleDirtyFiles).toBe(1)
    expect(row.verdict).toBe('review')
    expect(row.risks).toEqual(['abandon-unmerged', 'discard-changes'])
    expect(row).toEqual(worktreeRow(fx))
  })

  test('takes a path relative to cwd', () => {
    const fx = buildFixture()
    const row = inspectWorktree('../wt', { cwd: fx.root })
    expect(row.id).toBe(wtId(fx))
    expect(row.evidence.submodules).toMatchObject([
      { path: 'sub', populated: true, dirtyFiles: 0, unpushedCommits: 0, stashes: 0 },
    ])
  })

  test('a path in no repository is not-found', () => {
    const fx = buildFixture()
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-outside-')))
    cleanups.push(() => rmSync(outside, { recursive: true, force: true }))
    expect(() => inspectWorktree(outside, { cwd: fx.root })).toThrow(
      expect.objectContaining({ code: 'not-found' }),
    )
  })
})

describe('running a worktree with submodules', () => {
  test('removes a clean one, which plain `worktree remove` refuses', () => {
    const fx = buildFixture()
    const plain = new Git(fx.root).try.worktreeRemove(fx.worktree)
    expect(plain.ok).toBe(false)

    const { plan } = planOf(fx)
    const receipt = run(fx, plan)
    expect(receipt.status).toBe('complete')
    expect(receipt.steps[0]).toMatchObject({
      action: 'remove-worktree',
      command: `git -C ${fx.root} worktree remove --force ${fx.worktree}`,
      result: 'ok',
    })
    expect(existsSync(fx.worktree)).toBe(false)
    // The superproject's own submodule git dir is untouched.
    expect(existsSync(join(fx.root, '.git', 'modules', 'sub'))).toBe(true)
  })

  test('removes a dirty one with the discard-changes grant', () => {
    const fx = buildFixture()
    writeFileSync(join(fx.worktree, 'sub', 'scratch.txt'), 'wip\n')
    const { plan } = planOf(fx)
    const receipt = run(fx, plan, {}, ['discard-changes'])
    expect(receipt.status).toBe('complete')
    expect(existsSync(fx.worktree)).toBe(false)
  })

  test('drops the row when a submodule changed after the plan, grant or not', () => {
    const fx = buildFixture()
    const { plan } = planOf(fx)
    sh(join(fx.worktree, 'sub'), ['commit', '--allow-empty', '-m', 'late'])
    const receipt = run(fx, plan, {}, ['abandon-unmerged', 'discard-changes'])
    expect(receipt.dropped).toMatchObject([{ row: wtId(fx), reason: 'changed' }])
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('without abandon-unmerged, a row with unpushed submodule work is dropped', () => {
    const fx = buildFixture()
    sh(join(fx.worktree, 'sub'), ['commit', '--allow-empty', '-m', 'local only'])
    const { plan } = planOf(fx)
    const receipt = run(fx, plan, {}, ['discard-changes'])
    expect(receipt.dropped).toMatchObject([
      { row: wtId(fx), reason: 'not-allowed', detail: 'needs abandon-unmerged' },
    ])
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('with abandon-unmerged, removes a worktree and its unpushed submodule work', () => {
    const fx = buildFixture({ nested: true })
    sh(join(fx.worktree, 'sub', 'inner'), ['commit', '--allow-empty', '-m', 'local only'])
    const { plan } = planOf(fx)
    const receipt = run(fx, plan, {}, [
      { risk: 'abandon-unmerged', row: wtId(fx) },
      { risk: 'discard-changes', row: wtId(fx) },
    ])
    expect(receipt.status).toBe('complete')
    expect(existsSync(fx.worktree)).toBe(false)
    expect(existsSync(fx.gitDir)).toBe(false)
  })

  test('refuses the forced remove when a submodule gained work after the re-check', () => {
    const fx = buildFixture()
    const { plan, swept } = planOf(fx)
    // Checked against the earlier sweep, as a preview does; the work lands
    // after the run's own re-sweep, just before the remove.
    const receipt = run(fx, plan, {
      checkWith: swept,
      onStep: (_i, _n, step) => {
        if (step.action === 'remove-worktree') {
          sh(join(fx.worktree, 'sub'), ['commit', '--allow-empty', '-m', 'late'])
        }
      },
    })
    expect(receipt.status).toBe('failed')
    expect(receipt.steps[0]!.error).toMatch(/refused: .*sub \(1 unpushed commit\)/)
    expect(existsSync(join(fx.worktree, 'sub'))).toBe(true)
  })

  test.each([
    ['a file where a submodule is not checked out', 'have uncommitted changes'],
    ['a repository in a tracked directory', 'holds nested repositories (lib/)'],
    ['a hidden index flag', 'hides edits behind index flags'],
  ])('refuses the plain remove after the re-check for %s', (what, why) => {
    const fx = buildFixture({ checkout: false })
    mkdirSync(join(fx.worktree, 'lib'))
    writeFileSync(join(fx.worktree, 'lib', 'x.txt'), 'x\n')
    sh(fx.worktree, ['add', 'lib/x.txt'])
    sh(fx.worktree, ['commit', '-q', '-m', 'lib'])
    sh(fx.root, ['merge', '-q', 'feat'])
    sh(fx.root, ['push', '-q', 'origin', 'main'])
    const { plan } = planOf(fx)
    const receipt = run(fx, plan, {
      onStep: () => {
        if (what.startsWith('a file')) writeFileSync(join(fx.worktree, 'sub', 'a.txt'), 'x\n')
        else if (what.startsWith('a repo')) sh(fx.worktree, ['init', '-q', 'lib'])
        else sh(fx.worktree, ['update-index', '--skip-worktree', 'lib/x.txt'])
      },
    })
    expect(receipt.steps[0]).toMatchObject({ action: 'remove-worktree', result: 'failed' })
    expect(receipt.steps[0]!.command).not.toContain('--force')
    expect(receipt.steps[0]!.error).toContain(why)
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test.each([
    ['a file', 'have uncommitted changes'],
    ['a stash', '1 stash'],
  ])('refuses the remove for %s made in a submodule after the archive', (what, why) => {
    const fx = buildFixture()
    // Work of the worktree's own, which the archive holds: files or a commit.
    writeFileSync(join(fx.worktree, 'new.txt'), 'new\n')
    if (what === 'a stash') {
      sh(fx.worktree, ['add', 'new.txt'])
      sh(fx.worktree, ['commit', '-q', '-m', 'new'])
    }
    const at = join(fx.worktree, 'sub')
    const preview = check(
      planOf(fx).plan,
      { pick: [wtId(fx)], allow: ['discard-archived'] },
      { cwd: fx.root, archive: {} },
    )
    const receipt = runPreview(preview, {
      cwd: fx.root,
      onStepDone: (_i, _n, step) => {
        if (step.action !== 'archive') return
        writeFileSync(join(at, 'late.txt'), 'late\n')
        if (what === 'a stash') sh(at, ['stash', 'push', '-q', '--include-untracked'])
      },
    })
    expect(receipt.steps.map((s) => [s.action, s.result])).toEqual([
      ['archive', 'ok'],
      ['remove-worktree', 'failed'],
    ])
    expect(receipt.steps[1]!.error).toContain(why)
    expect(existsSync(at)).toBe(true)
  })

  test('removeCandidate refuses a stash made in a submodule after the archive, unless allowed by name', () => {
    const fx = buildFixture()
    writeFileSync(join(fx.worktree, 'new.txt'), 'new\n')
    sh(fx.worktree, ['add', 'new.txt'])
    sh(fx.worktree, ['commit', '-q', '-m', 'new'])
    const c = candidatesOf(planOf(fx).swept).find((one) => one.id === wtId(fx))!
    const opts = { cwd: fx.root, allow: ['discard-archived' as const] }
    const archived = archiveCandidates([c], { ...opts, archive: {} })
    writeFileSync(join(fx.worktree, 'sub', 'late.txt'), 'late\n')
    // Made after the candidate was judged again, just before its remove.
    const late = {
      run: (argv: readonly string[]) => {
        sh(join(fx.worktree, 'sub'), ['stash', 'push', '-q', '--include-untracked'])
        return { exitCode: 0, stdout: `4\t${argv.at(-1)!}\n`, stderr: '' }
      },
    }
    const out = removeCandidate(c, { ...opts, archived, du: late })
    expect(out.ok).toBe(false)
    expect(out.error).toContain('1 stash')
    expect(existsSync(join(fx.worktree, 'sub'))).toBe(true)
    const named = removeCandidate(c, { ...opts, allow: ['abandon-unmerged'], archived })
    expect(named).toMatchObject({ ok: true, error: null })
  })

  test('refuses the forced remove when the worktree itself got dirty after the re-check', () => {
    const fx = buildFixture()
    const { plan, swept } = planOf(fx)
    const receipt = run(fx, plan, {
      checkWith: swept,
      onStep: (_i, _n, step) => {
        if (step.action === 'remove-worktree') writeFileSync(join(fx.worktree, 'new.txt'), 'late\n')
      },
    })
    expect(receipt.status).toBe('failed')
    expect(receipt.steps[0]!.error).toMatch(/refused: .*1 modified or untracked file/)
    expect(existsSync(join(fx.worktree, 'new.txt'))).toBe(true)
  })

  test('a run that does not select a gone worktree leaves it, and its submodule work, alone', () => {
    const fx = buildFixture()
    sh(join(fx.worktree, 'sub'), ['commit', '--allow-empty', '-m', 'local only'])
    rmSync(fx.worktree, { recursive: true, force: true })
    sh(fx.root, ['branch', 'merged-x', 'main'])
    sh(fx.root, ['push', '-q', 'origin', 'merged-x'])
    const { plan } = planOf(fx, ['branch'])
    const receipt = run(fx, plan, {}, [], ['branch:merged-x'])
    expect(receipt.status).toBe('complete')
    expect(receipt.steps.map((s) => s.action)).toEqual(['delete-branch'])
    expect(existsSync(join(fx.gitDir, 'modules', 'sub'))).toBe(true)
    expect(sh(fx.root, ['worktree', 'list'])).toContain(fx.worktree)
  })

  test('prunes a gone worktree and its submodule work under abandon-unmerged', () => {
    const fx = buildFixture()
    sh(join(fx.worktree, 'sub'), ['commit', '--allow-empty', '-m', 'local only'])
    rmSync(fx.worktree, { recursive: true, force: true })
    const { plan } = planOf(fx)
    const receipt = run(fx, plan, {}, ['abandon-unmerged'])
    expect(receipt.status).toBe('complete')
    expect(existsSync(fx.gitDir)).toBe(false)
  })
})
