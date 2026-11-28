/**
 * Work a remove or a prune would lose, which the sweep must see and hold:
 * untracked files the user's status config hides, the commit a gone detached
 * worktree leaves on no ref, and commits ahead of a base that does not resolve.
 */

import { afterEach, describe, expect, test } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { makeGitFixture } from '@osdlc/typed-git/testing'

import { commitFile, sh } from './helpers.ts'
import { sweep } from '../src/sweep.ts'
import type { Row } from '../src/types.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

/** A repository at `<parent>/repo` with one commit on `main`; its worktrees go in `parent`, which is removed after the test. */
function repo(): { dir: string; parent: string } {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-losses-')))
  cleanups.push(() => rmSync(parent, { recursive: true, force: true }))
  const dir = join(parent, 'repo')
  mkdirSync(dir)
  makeGitFixture({ dir, initialBranch: 'main' })
  commitFile(dir, 'README.md', '# fixture\n', 'initial commit')
  return { dir, parent }
}

/** The worktree row at `path` in a sweep of `dir`. */
function worktreeRow(dir: string, path: string): Extract<Row, { kind: 'worktree' }> {
  const swept = sweep([dir], { cwd: dir })
  const row = swept.repos[0]!.rows.find((r) => r.kind === 'worktree' && r.name === path)
  expect(row, path).toBeDefined()
  return row as Extract<Row, { kind: 'worktree' }>
}

describe('untracked files a status config hides', () => {
  test('status.showUntrackedFiles=no still counts them, so the remove needs discard-changes', () => {
    const { dir, parent } = repo()
    sh(dir, ['config', 'status.showUntrackedFiles', 'no'])
    const wt = join(parent, 'wt-hid')
    sh(dir, ['worktree', 'add', '-q', '-b', 'hid', wt, 'main'])
    writeFileSync(join(wt, 'secret.txt'), 'kept nowhere else\n')
    const row = worktreeRow(dir, wt)
    expect(row.verdict).toBe('review')
    expect(row.risks).toEqual(['discard-changes'])
    expect(row.why).toBe('1 dirty file')
  })
})
