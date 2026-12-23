/**
 * A worktree whose branch has an open PR is `keep` whatever it holds (#1308):
 * its dirty files and commits ahead are risks and notes, not a `review`.
 */

import { afterEach, describe, expect, test } from 'vitest'
import { realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { CommandRunner } from '@osdlc/command-seam'
import { makeBareAndWorker } from '@osdlc/typed-git/testing'

import { cannedGh, sh } from './helpers.ts'
import { check } from '../src/clean.ts'
import { plan } from '../src/plan.ts'
import { renderRepo } from '../src/render.ts'
import type { ProcessProbe } from '../src/processes.ts'
import { sweep, type SweepOptions } from '../src/sweep.ts'
import type { WorktreeRow } from '../src/types.ts'
import { porcelainPath } from '../src/porcelain.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

interface Fixture {
  root: string
  worktree: string
  /** A `gh` that reports open PR #7 for `topic` at its pushed tip. */
  gh: CommandRunner
}

/** A worktree on `topic` with one commit, pushed with an upstream, and an open PR for it. */
function buildFixture(): Fixture {
  const pair = makeBareAndWorker()
  cleanups.push(pair.cleanup)
  const root = pair.worker.dir
  sh(root, ['commit', '--allow-empty', '-m', 'initial'])
  sh(root, ['push', '-q', '-u', 'origin', 'main'])
  const worktree = join(pair.parent, 'wt-topic')
  sh(root, ['worktree', 'add', '-q', '-b', 'topic', worktree, 'main'])
  sh(worktree, ['commit', '--allow-empty', '-m', 'feat: topic'])
  sh(worktree, ['push', '-q', '-u', 'origin', 'topic'])
  const gh = cannedGh([
    {
      number: 7,
      state: 'OPEN',
      headRefName: 'topic',
      headRefOid: sh(worktree, ['rev-parse', 'HEAD']),
    },
  ])
  return { root, worktree: realpathSync(worktree), gh }
}

const options = (fx: Fixture, extra: SweepOptions = {}): SweepOptions => ({
  remotes: [''],
  offline: true,
  provider: 'github',
  gh: fx.gh,
  cwd: fx.root,
  ...extra,
})

function worktreeRow(fx: Fixture, extra: SweepOptions = {}): WorktreeRow {
  const repo = sweep([fx.root], options(fx, extra)).repos[0]!
  expect(repo.error).toBeNull()
  const row = repo.rows.find(
    (r): r is WorktreeRow => r.kind === 'worktree' && r.name === fx.worktree,
  )
  expect(row).toBeDefined()
  return row!
}

describe('a worktree with an open PR (#1308)', () => {
  test('with one untracked file it is keep, and its risks say so', () => {
    const fx = buildFixture()
    writeFileSync(join(fx.worktree, 'scratch.md'), 'a note\n', 'utf-8')
    const row = worktreeRow(fx)
    expect(row.verdict).toBe('keep')
    expect(row.action).toBe('remove')
    expect(row.why).toBe('open PR #7; holds 1 dirty file')
    expect(row.risks).toEqual(['discard-changes', 'confirm-open-pr'])
    expect(row.notes).toEqual([
      `Worktree ${fx.worktree} has open PR #7, and holds 1 dirty file.`,
      'Branch: topic.',
      'Uncommitted: `scratch.md`.',
    ])
  })

  test('with commits ahead of its upstream it is keep, with abandon-unmerged', () => {
    const fx = buildFixture()
    const prHead = sh(fx.worktree, ['rev-parse', 'HEAD'])
    sh(fx.worktree, ['commit', '--allow-empty', '-m', 'wip: not pushed'])
    const row = worktreeRow(fx)
    expect(row.verdict).toBe('keep')
    expect(row.why).toBe('open PR #7; holds 1 commit ahead of origin/topic')
    expect(row.risks).toEqual(['abandon-unmerged', 'confirm-open-pr'])
    const head = sh(fx.worktree, ['rev-parse', 'HEAD'])
    const short = sh(fx.worktree, ['rev-parse', '--short', 'HEAD'])
    expect(row.notes).toEqual([
      `Worktree ${fx.worktree} has open PR #7, and holds 1 commit ahead of origin/topic.`,
      `PR #7's head is ${prHead.slice(0, 12)}, not this HEAD ${head.slice(0, 12)}, so the PR may not hold its latest commits.`,
      'Branch: topic.',
      `Ahead of origin/topic: ${short} wip: not pushed.`,
    ])
  })

  test('commits that landed are not listed as ahead, and carry no abandon-unmerged', () => {
    const fx = buildFixture()
    // A branch with no upstream counts against origin/main, where the same
    // change landed under another commit id.
    sh(fx.worktree, ['branch', '--unset-upstream'])
    writeFileSync(join(fx.worktree, 'change.txt'), 'change\n', 'utf-8')
    sh(fx.worktree, ['add', 'change.txt'])
    sh(fx.worktree, ['commit', '-q', '-m', 'feat: change'])
    sh(fx.root, ['cherry-pick', 'topic'])
    sh(fx.root, ['push', '-q', 'origin', 'main'])
    writeFileSync(join(fx.worktree, 'scratch.md'), 'a note\n', 'utf-8')
    const row = worktreeRow(fx)
    expect(row.verdict).toBe('keep')
    expect(row.risks).toEqual(['discard-changes', 'confirm-open-pr'])
    expect(row.notes.join('\n')).not.toContain('Ahead of')
  })

  test('a long list of files is cut short', () => {
    const fx = buildFixture()
    for (let i = 1; i <= 7; i++) writeFileSync(join(fx.worktree, `f${i}.txt`), 'x\n', 'utf-8')
    const row = worktreeRow(fx)
    expect(row.notes).toContain(
      'Uncommitted: `f1.txt`, `f2.txt`, `f3.txt`, `f4.txt`, `f5.txt`, and 2 more.',
    )
  })

  test('the default report still shows it, with what it holds', () => {
    const fx = buildFixture()
    writeFileSync(join(fx.worktree, 'scratch.md'), 'a note\n', 'utf-8')
    const repo = sweep([fx.root], options(fx)).repos[0]!
    const text = renderRepo(repo)
    expect(text).toContain(
      'open PR #7; holds 1 dirty file; needs --allow discard-changes, confirm-open-pr',
    )
    // A clean worktree with an open PR holds nothing, so it stays out of sight.
    sh(fx.worktree, ['clean', '-qf'])
    expect(renderRepo(sweep([fx.root], options(fx)).repos[0]!)).not.toContain('open PR #7')
  })

  test('with a live process it is blocked', () => {
    const fx = buildFixture()
    writeFileSync(join(fx.worktree, 'scratch.md'), 'a note\n', 'utf-8')
    const probe: ProcessProbe = {
      alive: () => false,
      holders: () => [{ pid: 4242, command: 'node' }],
    }
    const row = worktreeRow(fx, { probe })
    expect(row.verdict).toBe('blocked')
    expect(row.blockers).toEqual(['live-process'])
    expect(row.action).toBeNull()
  })

  test('clean picks it only with every risk allowed', () => {
    const fx = buildFixture()
    writeFileSync(join(fx.worktree, 'scratch.md'), 'a note\n', 'utf-8')
    sh(fx.worktree, ['commit', '--allow-empty', '-m', 'wip: not pushed'])
    const p = plan(sweep([fx.root], options(fx)))
    const id = `worktree:${fx.worktree}`
    const run = (allow: ('discard-changes' | 'abandon-unmerged' | 'confirm-open-pr')[]) =>
      check(p, { pick: [id], allow }, { cwd: fx.root, gh: fx.gh })

    const withoutPr = run(['discard-changes', 'abandon-unmerged'])
    expect(withoutPr.steps.some((s) => s.row === id)).toBe(false)
    expect(withoutPr.dropped).toContainEqual(
      expect.objectContaining({ row: id, reason: 'not-allowed', detail: 'needs confirm-open-pr' }),
    )

    const withoutChanges = run(['abandon-unmerged', 'confirm-open-pr'])
    expect(withoutChanges.dropped).toContainEqual(
      expect.objectContaining({ row: id, reason: 'not-allowed', detail: 'needs discard-changes' }),
    )

    const all = run(['discard-changes', 'abandon-unmerged', 'confirm-open-pr'])
    expect(all.dropped.filter((d) => d.row === id)).toEqual([])
    expect(all.steps.some((s) => s.row === id)).toBe(true)
  })
})

describe('porcelainPath', () => {
  test('reads a plain path, a rename, and a path git quoted', () => {
    expect(porcelainPath('?? scratch.md')).toBe('scratch.md')
    expect(porcelainPath(' M dir/a.ts')).toBe('dir/a.ts')
    expect(porcelainPath('R  a.ts -> b.ts')).toBe('b.ts')
    expect(porcelainPath('R  a.ts -> "b c.ts"')).toBe('b c.ts')
    expect(porcelainPath('R  "a b.ts" -> c.ts')).toBe('c.ts')
    // `git add -N` on the new name: the rename is in the worktree column.
    expect(porcelainPath(' R a.ts -> b.ts')).toBe('b.ts')
    expect(porcelainPath('?? "my notes.md"')).toBe('my notes.md')
    expect(porcelainPath('?? "caf\\303\\251.md"')).toBe('café.md')
    expect(porcelainPath('?? "tab\\there \\"q\\" back\\\\slash"')).toBe('tab\there "q" back\\slash')
    // Not a rename, so an arrow in the name is part of it.
    expect(porcelainPath('?? "x -> y.md"')).toBe('x -> y.md')
    expect(porcelainPath('?? x -> y.md')).toBe('x -> y.md')
  })

  test('agrees with git on a real tree', () => {
    const fx = buildFixture()
    for (const name of ['my notes.md', 'café.md', 'b`t.md']) {
      writeFileSync(join(fx.worktree, name), 'x\n', 'utf-8')
    }
    const row = worktreeRow(fx)
    expect(row.notes).toContain('Uncommitted: `` b`t.md ``, `café.md`, `my notes.md`.')
  })
})
