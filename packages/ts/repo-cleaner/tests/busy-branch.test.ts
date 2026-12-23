/**
 * A branch in the middle of a rebase or a bisect: git shows its worktree as
 * detached and the branch as free, but it is in use there. A sweep keeps it,
 * and a run refuses to delete it when the operation starts after the check.
 */

import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import { HELD_BY_OPERATION } from '../src/branches.ts'
import { candidatesOf } from '../src/candidates.ts'
import { check, removeCandidate, run } from '../src/clean.ts'
import { plan } from '../src/plan.ts'
import { sweep } from '../src/sweep.ts'
import { commitFile, git, newRepo, sh } from './helpers.ts'

const idle = { alive: () => false, holders: () => [] }

/** `topic` and `main` both change `f.txt`, so a rebase of one on the other stops on a conflict. */
function conflicting(): string {
  const root = newRepo('rc-busy')
  commitFile(root, 'f.txt', 'one\n', 'start f')
  sh(root, ['switch', '-q', '-c', 'topic'])
  commitFile(root, 'f.txt', 'topic\n', 'topic changes f')
  sh(root, ['switch', '-q', 'main'])
  commitFile(root, 'f.txt', 'main\n', 'main changes f')
  return root
}

/** Starts a rebase of `topic` that stops: in a new linked worktree, or in the main checkout. */
const PLACES = {
  'a linked worktree': (root: string): string => {
    const wt = `${root}-wt`
    sh(root, ['worktree', 'add', '-q', wt, 'topic'])
    git(['rebase', 'main'], wt)
    return wt
  },
  'the main checkout': (root: string): string => {
    sh(root, ['switch', '-q', 'topic'])
    git(['rebase', 'main'], root)
    return root
  },
}

/** The branch survived, and the rebase that uses it can still be finished. */
function finishes(at: string): void {
  commitFile(at, 'f.txt', 'both\n', 'topic changes f')
  sh(at, ['rebase', '--continue'])
  expect(sh(at, ['branch', '--show-current'])).toBe('topic')
}

describe.each(Object.entries(PLACES))('a rebase in progress in %s', (_, startRebase) => {
  test('every sweep keeps its branch, and a pick by name or age does not run it', () => {
    const root = conflicting()
    const at = startRebase(root)
    for (const opts of [{}, { only: ['branch'] as const }, { branch: 'topic' }]) {
      const swept = sweep([root], { cwd: root, probe: idle, ...opts })
      const row = swept.repos[0]!.rows.find((r) => r.id === 'branch:topic')
      expect(row).toMatchObject({ verdict: 'keep', action: null, why: HELD_BY_OPERATION })
      expect(candidatesOf(swept).map((c) => c.id)).not.toContain('branch:topic')
    }
    const p = plan(sweep([root], { cwd: root, probe: idle }))
    const preview = check(
      p,
      { pick: ['branch:topic'], allow: ['abandon-unmerged'] },
      { cwd: root, probe: idle },
    )
    expect(preview.steps.map((s) => s.row)).not.toContain('branch:topic')
    expect(preview.dropped).toContainEqual(
      expect.objectContaining({ row: 'branch:topic', reason: 'keep', detail: HELD_BY_OPERATION }),
    )
    finishes(at)
  })

  test('one that starts after the check is refused at the delete', () => {
    const root = conflicting()
    const swept = sweep([root], { cwd: root, probe: idle })
    const candidate = candidatesOf(swept).find((c) => c.id === 'branch:topic')!
    const preview = check(
      plan(swept),
      { pick: ['branch:topic'], allow: ['abandon-unmerged'] },
      { cwd: root, probe: idle },
    )
    let at = ''
    const receipt = run(preview, {
      cwd: root,
      probe: idle,
      onStart: () => {
        at = startRebase(root)
      },
    })
    expect(receipt.steps).toMatchObject([
      {
        row: 'branch:topic',
        action: 'delete-branch',
        result: 'failed',
        error: `refused: an unfinished rebase or bisect in ${at} holds it`,
      },
    ])
    expect(removeCandidate(candidate, { cwd: root, allow: ['abandon-unmerged'] }).reason).toEqual({
      code: 'checked-out-elsewhere',
      path: at,
    })
    finishes(at)
  })
})

test('a bisect keeps the branch it started from, whatever becomes of its worktree', () => {
  const root = conflicting()
  const wt = join(root, '..', `${root.split('/').at(-1)}-bisect`)
  sh(root, ['branch', 'done', 'main'])
  sh(root, ['worktree', 'add', '-q', wt, 'done'])
  // Started, with no commit named yet: the branch is still checked out there.
  sh(wt, ['bisect', 'start'])
  const branchRow = (): unknown =>
    sweep([root], { cwd: root, probe: idle, branch: 'done' }).repos[0]!.rows.find(
      (r) => r.id === 'branch:done',
    )
  expect(branchRow()).toMatchObject({ verdict: 'keep', action: null })
  sh(wt, ['bisect', 'bad', 'HEAD'])
  sh(wt, ['bisect', 'good', 'HEAD~2'])
  expect(branchRow()).toMatchObject({ verdict: 'keep', action: null, why: HELD_BY_OPERATION })
})
