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
import type { ProcessProbe } from '../src/processes.ts'
import { sweep, type SweepOptions } from '../src/sweep.ts'
import type { WorktreeRow } from '../src/types.ts'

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
    expect(row.why).toBe('open PR #7')
    expect(row.risks).toEqual(['discard-changes', 'confirm-open-pr'])
    expect(row.notes).toEqual([
      `Worktree ${fx.worktree} has open PR #7, and holds 1 dirty file.`,
      'Uncommitted: `scratch.md`.',
    ])
  })

  test('with commits ahead of its upstream it is keep, with abandon-unmerged', () => {
    const fx = buildFixture()
    sh(fx.worktree, ['commit', '--allow-empty', '-m', 'wip: not pushed'])
    const row = worktreeRow(fx)
    expect(row.verdict).toBe('keep')
    expect(row.why).toBe('open PR #7')
    expect(row.risks).toEqual(['abandon-unmerged', 'confirm-open-pr'])
    const sha = sh(fx.worktree, ['rev-parse', '--short', 'HEAD'])
    expect(row.notes).toEqual([
      `Worktree ${fx.worktree} has open PR #7, and holds 1 commit ahead of origin/topic.`,
      `Ahead of origin/topic: ${sha} wip: not pushed.`,
    ])
  })

  test('a long list of files is cut short', () => {
    const fx = buildFixture()
    for (let i = 1; i <= 7; i++) writeFileSync(join(fx.worktree, `f${i}.txt`), 'x\n', 'utf-8')
    const row = worktreeRow(fx)
    expect(row.notes[1]).toBe(
      'Uncommitted: `f1.txt`, `f2.txt`, `f3.txt`, `f4.txt`, `f5.txt`, and 2 more.',
    )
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

    // Not picked, it is left alone like any `keep` row.
    const unpicked = check(p, {}, { cwd: fx.root, gh: fx.gh })
    expect(unpicked.steps.some((s) => s.row === id)).toBe(false)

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
