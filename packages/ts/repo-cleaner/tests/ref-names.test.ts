/**
 * Names git can read two ways: a tag named like a branch, a local branch named
 * like the remote default branch (`origin/main`), a remote with a `/` in its
 * name. Each row must be judged, named and deleted by the ref it is for.
 */

import { afterEach, describe, expect, test } from 'vitest'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { makeBareAndWorker } from '@osdlc/typed-git/testing'

import { commitFile, git, newRepo, sh, withRemotes } from './helpers.ts'
import { candidatesOf } from '../src/candidates.ts'
import { check, removeCandidate, run } from '../src/clean.ts'
import { plan } from '../src/plan.ts'
import { sweep, type SweepOptions } from '../src/sweep.ts'
import type { Row, Sweep } from '../src/types.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

/** A checkout on `main` with one commit, pushed to a bare `origin`. */
function buildFixture(): { root: string; parent: string } {
  const pair = makeBareAndWorker()
  cleanups.push(pair.cleanup)
  const root = pair.worker.dir
  commitFile(root, 'README.md', '# fixture\n', 'initial')
  sh(root, ['push', '-q', '-u', 'origin', 'main'])
  return { root, parent: pair.parent }
}

/** `branch` from `main` with one commit of its own; back on `main` after. */
function unmergedBranch(root: string, branch: string): string {
  sh(root, ['checkout', '-q', '-b', branch, 'main'])
  const sha = commitFile(root, `${branch}.txt`, `${branch}\n`, `feat: ${branch}`)
  sh(root, ['checkout', '-q', 'main'])
  return sha
}

const swept = (root: string, opts: SweepOptions = {}): Sweep => {
  const result = sweep([root], { cwd: root, ...opts })
  expect(result.repos[0]!.error).toBeNull()
  return result
}
const rowsOf = (s: Sweep): Map<string, Row> => new Map(s.repos[0]!.rows.map((r) => [r.id, r]))

describe('a tag with a branch’s name', () => {
  test('the branch row keeps its own name, is judged by the branch, and is deleted', () => {
    const { root } = buildFixture()
    sh(root, ['branch', 'done', 'main'])
    // Both tags are at `main`, so `topic` read as the tag would be merged.
    const tip = unmergedBranch(root, 'topic')
    sh(root, ['tag', 'done', 'main'])
    sh(root, ['tag', 'topic', 'main'])

    const s = swept(root)
    const rows = rowsOf(s)
    expect(rows.get('branch:done')).toMatchObject({ verdict: 'delete', risks: [] })
    expect(rows.get('branch:done')!.commands[0]).toContain('refs/heads/done ')
    expect(rows.get('branch:topic')).toMatchObject({
      verdict: 'review',
      risks: ['abandon-unmerged'],
      evidence: { sha: tip, ancestorOfRemoteMain: false },
    })

    const receipt = run(check(plan(s), {}, { cwd: root }), { cwd: root })
    expect(receipt.status).toBe('complete')
    expect(git(['rev-parse', '--verify', 'refs/heads/done'], root)).toBe('')
    expect(sh(root, ['rev-parse', 'refs/heads/topic'])).toBe(tip)
    expect(sh(root, ['rev-parse', 'refs/tags/done'])).toBe(sh(root, ['rev-parse', 'main']))
  })

  test('the default branch, the current one and one in a worktree are still kept', () => {
    const { root, parent } = buildFixture()
    sh(root, ['worktree', 'add', '-q', '-b', 'held', join(parent, 'wt'), 'main'])
    sh(root, ['checkout', '-q', '-b', 'current'])
    for (const name of ['main', 'current', 'held']) sh(root, ['tag', name, 'HEAD'])

    const rows = rowsOf(swept(root))
    expect(rows.get('branch:main')).toMatchObject({ verdict: 'keep', why: 'default branch' })
    expect(rows.get('branch:current')).toMatchObject({ verdict: 'keep', why: 'current HEAD' })
    expect(rows.get('branch:held')).toMatchObject({ verdict: 'keep', action: null })
  })

  test('a gone worktree whose branch was deleted is not held by the tag', () => {
    const { root, parent } = buildFixture()
    const worktree = join(parent, 'wt')
    sh(root, ['worktree', 'add', '-q', '-b', 'topic', worktree, 'main'])
    const path = realpathSync(worktree)
    commitFile(path, 'a.txt', 'a\n', 'feat: a')
    sh(root, ['tag', 'topic', 'main'])
    rmSync(worktree, { recursive: true })
    sh(root, ['update-ref', '-d', 'refs/heads/topic'])

    expect(rowsOf(swept(root)).get(`worktree:${path}`)).toMatchObject({
      verdict: 'review',
      action: 'prune',
      risks: ['abandon-unmerged'],
      evidence: { branchExists: false },
    })
  })
})

describe.each(['branch', 'tag'])('a local %s named like the remote default branch', (kind) => {
  test('rows are judged and archived against the remote-tracking ref', () => {
    const { root, parent } = buildFixture()
    const tip = unmergedBranch(root, 'topic')
    // Git reads `origin/main` as this one before the remote-tracking ref.
    sh(root, [kind, 'origin/main', tip])
    sh(root, ['push', '-q', 'origin', 'topic'])
    const worktree = join(parent, 'wt')
    sh(root, ['worktree', 'add', '-q', '--detach', worktree, tip])

    const s = swept(root, { remotes: [''], provider: 'none' })
    const rows = rowsOf(s)
    const unlanded = {
      verdict: 'review',
      risks: ['abandon-unmerged'],
      evidence: { landedAgainst: 'origin/main', merged: false, uniqueCommits: 1 },
    }
    expect(rows.get('branch:topic')).toMatchObject(unlanded)
    expect(rows.get('remote:origin/topic')).toMatchObject(unlanded)
    // `origin/topic` holds its commit too, so removing it loses nothing.
    expect(rows.get(`worktree:${realpathSync(worktree)}`)).toMatchObject({
      ...unlanded,
      risks: [],
      evidence: { ...unlanded.evidence, recoverableFrom: ['origin/topic'] },
    })

    const archive = {}
    const approval = { pick: ['remote:origin/topic'], allow: ['discard-archived' as const] }
    const preview = check(plan(s), approval, { cwd: root, archive })
    const [step] = run(preview, { cwd: root }).steps
    expect(step).toMatchObject({ action: 'archive', result: 'ok' })
    const base = sh(root, ['rev-parse', 'refs/remotes/origin/main'])
    expect(sh(root, ['rev-parse', `${step!.archive!.sha}^1`])).toBe(base)
    expect(step!.archive!.parents.map((p) => p.sha)).toEqual([tip])
  })
})

test('a patch on a local branch named like the remote default branch has not landed', () => {
  const { root, parent } = buildFixture()
  const tip = unmergedBranch(root, 'topic')
  // The same patch under another commit id, only on the local `origin/main`.
  sh(root, ['checkout', '-q', '-b', 'origin/main', 'main'])
  commitFile(root, 'other.txt', 'other\n', 'other')
  sh(root, ['cherry-pick', tip])
  sh(root, ['checkout', '-q', 'main'])
  const worktree = join(parent, 'wt')
  sh(root, ['worktree', 'add', '-q', '--detach', worktree, tip])
  sh(root, ['push', '-q', 'origin', 'topic'])
  const rows = rowsOf(swept(root, { remotes: [''], provider: 'none' }))
  const ids = ['branch:topic', 'remote:origin/topic', `worktree:${realpathSync(worktree)}`]
  for (const id of ids) {
    expect(rows.get(id)).toMatchObject({ verdict: 'review', evidence: { merged: false } })
  }
})

describe('what HEAD and the default branch are read from', () => {
  test('a checkout on a branch with no commit yet is swept', () => {
    const { root } = buildFixture()
    sh(root, ['branch', 'done', 'main'])
    sh(root, ['checkout', '-q', '--orphan', 'unborn'])
    const s = swept(root)
    expect(s.repos[0]!.repo!.currentBranch).toBe('unborn')
    expect(rowsOf(s).get('branch:done')).toMatchObject({ verdict: 'delete' })
    expect(rowsOf(s).get('branch:main')).toMatchObject({ verdict: 'keep', action: null })
  })

  test('a tag named main is not the default branch', () => {
    const root = newRepo('repo-cleaner-tag-main')
    cleanups.push(() => rmSync(root, { recursive: true, force: true }))
    sh(root, ['branch', '-q', '-m', 'main', 'trunk'])
    sh(root, ['tag', 'main', 'trunk'])
    expect(sweep([root], { cwd: root }).repos[0]!.error).toContain(
      'could not determine the default branch',
    )
  })
})

describe('a symbolic branch', () => {
  test('neither the alias nor the branch it points to is deleted', () => {
    const { root } = buildFixture()
    sh(root, ['branch', 'done', 'main'])
    sh(root, ['branch', 'old', 'main'])
    // Deleting `master` would delete `main`: git follows the alias.
    sh(root, ['symbolic-ref', 'refs/heads/master', 'refs/heads/main'])
    sh(root, ['symbolic-ref', 'refs/heads/alias', 'refs/heads/done'])
    const s = swept(root)
    const rows = rowsOf(s)
    expect(rows.get('branch:master')).toMatchObject({
      verdict: 'keep',
      action: null,
      why: 'an alias of refs/heads/main',
      commands: [],
    })
    expect(rows.get('branch:main')).toMatchObject({ verdict: 'keep', why: 'default branch' })
    expect(rows.get('branch:alias')).toMatchObject({ verdict: 'keep', action: null })
    expect(rows.get('branch:done')).toMatchObject({
      verdict: 'keep',
      action: null,
      why: 'alias is an alias of it',
    })
    const receipt = run(check(plan(s), {}, { cwd: root }), { cwd: root })
    expect(receipt.steps.map((step) => step.command)).toEqual([
      expect.stringContaining('refs/heads/old '),
    ])
    expect(git(['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads'], root)).toBe(
      'alias\ndone\nmain\nmaster',
    )
  })

  test('a branch made an alias after the sweep is refused', () => {
    const { root } = buildFixture()
    sh(root, ['branch', 'old', 'main'])
    const s = swept(root)
    const row = rowsOf(s).get('branch:old')!
    const candidate = candidatesOf(s).find((c) => c.id === row.id)!
    sh(root, ['symbolic-ref', 'refs/heads/old', 'refs/heads/main'])
    const removal = removeCandidate(candidate, { cwd: root })
    expect(removal.ok).toBe(false)
    expect(removal.error).toContain('refused: old is an alias of refs/heads/main')
    expect(git(['rev-parse', '--verify', 'refs/heads/main'], root)).not.toBe('')
  })

  test('on the remote, both are kept too, also when one branch is asked for', () => {
    const fx = withRemotes('repo-cleaner-alias', { origin: {} })
    cleanups.push(fx.cleanup)
    sh(fx.root, ['push', '-q', 'origin', 'main:done', 'main:old'])
    const bare = git(['remote', 'get-url', 'origin'], fx.root)
    sh(bare, ['symbolic-ref', 'refs/heads/master', 'refs/heads/main'])
    sh(bare, ['symbolic-ref', 'refs/heads/alias', 'refs/heads/done'])
    const s = swept(fx.root, { only: ['remote'], provider: 'none' })
    const rows = rowsOf(s)
    for (const name of ['main', 'master', 'done', 'alias']) {
      expect(rows.get(`remote:origin/${name}`)).toMatchObject({ verdict: 'keep', action: null })
    }
    expect(rows.get('remote:origin/old')).toMatchObject({ verdict: 'delete' })
    const one = swept(fx.root, { only: ['remote'], provider: 'none', branch: 'done' })
    expect([...rowsOf(one).values()]).toMatchObject([
      { name: 'origin/done', verdict: 'keep', why: 'alias is an alias of it' },
    ])
    const receipt = run(check(plan(s), {}, { cwd: fx.root }), { cwd: fx.root })
    expect(receipt.status).toBe('complete')
    expect(git(['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads'], bare)).toBe(
      'alias\ndone\nmain\nmaster',
    )
  })
})

test('a delete that took the remote’s default branch along fails, and says how to restore it', () => {
  const fx = withRemotes('repo-cleaner-alias-v0', { origin: {} })
  cleanups.push(fx.cleanup)
  const bare = git(['remote', 'get-url', 'origin'], fx.root)
  sh(bare, ['symbolic-ref', 'refs/heads/master', 'refs/heads/main'])
  // An ordinary branch at the same commit, deleted after `main` is gone.
  sh(fx.root, ['push', '-q', 'origin', 'main:zold'])
  // Protocol v0 reports only HEAD as symbolic.
  sh(fx.root, ['config', 'protocol.version', '0'])
  const main = git(['rev-parse', 'refs/heads/main'], fx.root)
  const s = swept(fx.root, { only: ['remote'], provider: 'none' })
  expect(rowsOf(s).get('remote:origin/master')).toMatchObject({ verdict: 'delete' })
  const receipt = run(check(plan(s), {}, { cwd: fx.root }), { cwd: fx.root })
  expect(receipt.status).toBe('failed')
  expect(receipt.steps.map((step) => [step.row, step.result])).toEqual([
    ['remote:origin/master', 'failed'],
    ['remote:origin/zold', 'ok'],
  ])
  expect(receipt.steps[0]!.error).toContain('the default branch main went from origin with it')
  sh(fx.root, ['push', '-q', 'origin', `${main}:refs/heads/main`])
  expect(git(['rev-parse', 'refs/heads/main'], bare)).toBe(main)
  expect(receipt.steps[0]!.error).toContain(
    `restore it with \`git push origin ${main}:refs/heads/main\``,
  )
})

test('after a check that failed, the next delete is not blamed for the lost default branch', () => {
  const fx = withRemotes('repo-cleaner-alias-lost', { origin: {} })
  cleanups.push(fx.cleanup)
  const bare = git(['remote', 'get-url', 'origin'], fx.root)
  sh(bare, ['symbolic-ref', 'refs/heads/master', 'refs/heads/main'])
  sh(fx.root, ['push', '-q', 'origin', 'main:a', 'main:zold'])
  sh(fx.root, ['config', 'protocol.version', '0'])
  const s = swept(fx.root, { only: ['remote'], provider: 'none' })
  const preview = check(plan(s), {}, { cwd: fx.root })
  // The listing after the push that deletes `master` fails.
  const real = spawnRunner('git', { absolutePathOnly: true })
  let pushed = false
  const runner: CommandRunner = {
    binary: 'git',
    run: (argv, opts) => {
      if (pushed && argv.includes('ls-remote')) {
        pushed = false
        return { exitCode: 128, stdout: '', stderr: 'fatal: unreachable\n' } as ReturnType<
          CommandRunner['run']
        >
      }
      if (argv.includes('push')) pushed = argv.some((arg) => arg === ':refs/heads/master')
      return real.run(argv, opts)
    },
  }
  const receipt = run(preview, { cwd: fx.root, git: runner })
  expect(receipt.steps.map((step) => [step.row, step.result])).toEqual([
    ['remote:origin/a', 'ok'],
    ['remote:origin/master', 'failed'],
    ['remote:origin/zold', 'ok'],
  ])
})

test('the default branch is the remote’s own, whatever the refs on disk say', () => {
  const { root } = buildFixture()
  const bare = git(['remote', 'get-url', 'origin'], root)
  // The remote's default is `trunk`, `alias` points to it, and `main` is an ordinary branch.
  sh(root, ['push', '-q', 'origin', 'main:trunk'])
  sh(bare, ['symbolic-ref', 'HEAD', 'refs/heads/trunk'])
  sh(bare, ['symbolic-ref', 'refs/heads/alias', 'refs/heads/trunk'])
  sh(root, ['config', 'protocol.version', '0'])
  sh(root, ['config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main'])
  // Newer git would move `origin/HEAD` to `trunk` on the fetch.
  sh(root, ['config', 'remote.origin.followRemoteHEAD', 'never'])
  const tip = git(['rev-parse', 'refs/heads/main'], root)
  const s = swept(root, { only: ['remote'], provider: 'none' })
  const receipt = run(check(plan(s), { select: ['remote:origin/alias'] }, { cwd: root }), {
    cwd: root,
  })
  expect(receipt.steps.map((step) => step.result)).toEqual(['failed'])
  expect(receipt.steps[0]!.error).toContain(
    `restore it with \`git push origin ${tip}:refs/heads/trunk\``,
  )
})

test('a default branch someone else deleted meanwhile is not blamed on a delete at another commit', () => {
  const { root } = buildFixture()
  const bare = git(['remote', 'get-url', 'origin'], root)
  sh(root, ['push', '-q', 'origin', 'main:old', 'main:other'])
  commitFile(root, 'more.txt', 'more\n', 'more')
  sh(root, ['push', '-q', 'origin', 'main'])
  const s = swept(root, { only: ['remote'], provider: 'none' })
  const preview = check(plan(s), {}, { cwd: root })
  // `main` goes away on the remote during the first delete's push.
  const real = spawnRunner('git', { absolutePathOnly: true })
  const runner: CommandRunner = {
    binary: 'git',
    run: (argv, opts) => {
      if (argv.includes('push')) git(['update-ref', '-d', 'refs/heads/main'], bare)
      return real.run(argv, opts)
    },
  }
  const receipt = run(preview, { cwd: root, git: runner })
  expect(receipt.steps.map((step) => [step.row, step.result])).toEqual([
    ['remote:origin/old', 'ok'],
    ['remote:origin/other', 'ok'],
  ])
})

test('a merged branch main beside the default branch master is deleted, and is no alias', () => {
  const root = newRepo('repo-cleaner-old-main')
  const bare = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-bare-')))
  cleanups.push(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(bare, { recursive: true, force: true })
  })
  sh(bare, ['init', '-q', '--bare'])
  sh(root, ['branch', '-q', '-m', 'main', 'master'])
  sh(root, ['remote', 'add', 'origin', bare])
  sh(root, ['push', '-q', '-u', 'origin', 'master', 'master:main'])
  // No `origin/HEAD`: the local branch says which is the default.
  sh(root, ['config', 'remote.origin.followRemoteHEAD', 'never'])
  const s = swept(root, { only: ['remote'], provider: 'none' })
  expect(rowsOf(s).get('remote:origin/main')).toMatchObject({ verdict: 'delete' })
  const receipt = run(check(plan(s), {}, { cwd: root }), { cwd: root })
  expect(receipt.steps.map((step) => [step.row, step.result, step.error])).toEqual([
    ['remote:origin/main', 'ok', null],
  ])
})

describe('a remote with a `/` in its name', () => {
  test('a bare --spare name spares its branch too', () => {
    const fx = withRemotes('repo-cleaner-slash', { 'team/mirror': {} })
    cleanups.push(fx.cleanup)
    sh(fx.root, ['branch', 'topic', 'main'])
    sh(fx.root, ['push', '-q', 'team/mirror', 'topic'])
    const s = swept(fx.root, { only: ['remote'], provider: 'none' })
    expect(rowsOf(s).get('remote:team/mirror/topic')).toMatchObject({ verdict: 'delete' })

    for (const spare of ['topic', 'top*']) {
      const preview = check(plan(s), { spare: [spare] }, { cwd: fx.root })
      expect(preview.steps).toEqual([])
    }
  })

  test('a name both remotes could mean is spared', () => {
    const fx = withRemotes('repo-cleaner-nested', { origin: {}, 'origin/mirror': {} })
    cleanups.push(fx.cleanup)
    sh(fx.root, ['push', '-q', 'origin/mirror', 'main:topic'])
    // Offline: a fetch of `origin` prunes what it reads as its own stale `mirror/*`.
    const s = swept(fx.root, { only: ['remote'], remotes: ['*'], provider: 'none', offline: true })
    expect(rowsOf(s).get('remote:origin/mirror/topic')).toMatchObject({ verdict: 'delete' })
    for (const spare of ['topic', 'mirror/topic']) {
      expect(check(plan(s), { spare: [spare] }, { cwd: fx.root }).steps).toEqual([])
    }
  })
})
