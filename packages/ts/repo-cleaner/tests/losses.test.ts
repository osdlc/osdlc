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

describe('a gone worktree whose HEAD is on no ref', () => {
  /** A detached worktree at `wt` with one commit of its own, then its folder removed; its HEAD. */
  function goneDetached(dir: string, wt: string): string {
    sh(dir, ['worktree', 'add', '-q', '--detach', wt, 'main'])
    const head = commitFile(wt, 'only-here.txt', 'x\n', 'work on no branch')
    rmSync(wt, { recursive: true, force: true })
    return head
  }

  test('its prune needs abandon-unmerged: the commit would be left unreachable', () => {
    const { dir, parent } = repo()
    const wt = join(parent, 'wt-gonedet')
    const head = goneDetached(dir, wt)
    const row = worktreeRow(dir, wt)
    expect(row.action).toBe('prune')
    expect(row.verdict).toBe('review')
    expect(row.risks).toEqual(['abandon-unmerged'])
    expect(row.evidence.headOnRef).toBe(false)
    expect(row.why).toBe(
      `directory gone, but its HEAD ${head.slice(0, 12)} is on no branch, tag or remote branch`,
    )
  })

  test('a branch, a tag or a remote branch that holds the HEAD makes the prune safe', () => {
    for (const keep of [
      ['branch', 'kept'],
      ['tag', 'kept'],
    ]) {
      const { dir, parent } = repo()
      const wt = join(parent, 'wt-gonedet')
      const head = goneDetached(dir, wt)
      sh(dir, [...keep, head])
      const row = worktreeRow(dir, wt)
      expect(row.verdict).toBe('delete')
      expect(row.risks).toEqual([])
      expect(row.evidence.headOnRef).toBe(true)
    }
    const { dir, parent } = repo()
    const wt = join(parent, 'wt-gonedet')
    const head = goneDetached(dir, wt)
    sh(dir, ['update-ref', 'refs/remotes/origin/kept', head])
    expect(worktreeRow(dir, wt).verdict).toBe('delete')
  })

  test('a HEAD at a commit main has is safe to prune, as before', () => {
    const { dir, parent } = repo()
    const wt = join(parent, 'wt-gone')
    sh(dir, ['worktree', 'add', '-q', '--detach', wt, 'main'])
    rmSync(wt, { recursive: true, force: true })
    expect(worktreeRow(dir, wt)).toMatchObject({ verdict: 'delete', risks: [] })
  })

  test('a HEAD that cannot be read is held the same way', () => {
    const { dir, parent } = repo()
    const wt = join(parent, 'wt-gonedet')
    goneDetached(dir, wt)
    // The commit's object is gone: nothing can say which ref holds it.
    const admin = join(dir, '.git', 'worktrees', 'wt-gonedet')
    writeFileSync(join(admin, 'HEAD'), `${'0'.repeat(39)}1\n`)
    const row = worktreeRow(dir, wt)
    expect(row.verdict).toBe('review')
    expect(row.risks).toEqual(['abandon-unmerged'])
    expect(row.evidence.headOnRef).toBeNull()
  })
})

describe('a gone worktree whose branch was deleted', () => {
  test('says its commit is not known, and names no restore command that cannot work', () => {
    const { dir, parent } = repo()
    const wt = join(parent, 'wt-brdel')
    sh(dir, ['worktree', 'add', '-q', '-b', 'brdel', wt, 'main'])
    commitFile(wt, 'only-here.txt', 'x\n', 'work on a branch then deleted')
    rmSync(wt, { recursive: true, force: true })
    sh(dir, ['update-ref', '-d', 'refs/heads/brdel'])
    const row = worktreeRow(dir, wt)
    expect(row).toMatchObject({ verdict: 'review', action: 'prune', risks: ['abandon-unmerged'] })
    expect(row.evidence.headOnRef).toBeNull()
    expect(row.why).toBe(
      'directory gone, but its last commit is not known (branch `brdel` no longer exists)',
    )
    const notes = row.notes.join('\n')
    expect(notes).not.toMatch(/0{12}/)
    expect(notes).not.toMatch(/git branch <name> [0-9a-f]/)
    expect(notes).toContain('fsck --lost-found')
    expect(notes).toContain(join('.git', 'worktrees', 'wt-brdel', 'logs', 'HEAD'))
  })
})

describe('commits ahead of a base that does not resolve', () => {
  test('are not known, not none: the remove needs abandon-unmerged', () => {
    const { dir, parent } = repo()
    // A remote that was never fetched: origin/main names nothing.
    sh(dir, ['remote', 'add', 'origin', join(parent, 'nowhere.git')])
    const wt = join(parent, 'wt-det')
    sh(dir, ['worktree', 'add', '-q', '--detach', wt, 'main'])
    commitFile(wt, 'only-here.txt', 'x\n', 'work on no branch')
    const row = worktreeRow(dir, wt)
    expect(row.verdict).toBe('review')
    expect(row.risks).toEqual(['abandon-unmerged'])
    expect(row.evidence.aheadUnknown).toBe(true)
    expect(row.why).toBe('commits ahead of origin/main not known: origin/main does not resolve')
  })

  test('a HEAD that does not resolve, its branch deleted, is not known either', () => {
    const { dir, parent } = repo()
    const wt = join(parent, 'wt-brgone')
    sh(dir, ['worktree', 'add', '-q', '-b', 'brgone', wt, 'main'])
    sh(dir, ['update-ref', '-d', 'refs/heads/brgone'])
    const row = worktreeRow(dir, wt)
    expect(row.verdict).toBe('review')
    expect(row.risks).toContain('abandon-unmerged')
    expect(row.evidence.aheadUnknown).toBe(true)
    expect(row.why).toContain('commits ahead of main not known: HEAD does not resolve')
  })

  test('a base that resolves counts them as before', () => {
    const { dir, parent } = repo()
    const wt = join(parent, 'wt-det')
    sh(dir, ['worktree', 'add', '-q', '--detach', wt, 'main'])
    commitFile(wt, 'only-here.txt', 'x\n', 'work on no branch')
    const row = worktreeRow(dir, wt)
    expect(row.evidence.aheadUnknown).toBeUndefined()
    expect(row.why).toBe('1 commit ahead of main')
  })
})
