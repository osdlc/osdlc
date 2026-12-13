/**
 * `worktreeOwner`: who owns a worktree, read from its records, and the
 * difference between a record that names no owner and one that cannot be read.
 */

import { afterEach, describe, expect, test } from 'vitest'

import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveGitDirs } from '@osdlc/typed-git'
import { makeGitFixture } from '@osdlc/typed-git/testing'

import { worktreeOwner } from '../src/run-trees.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

/** A repository with one commit and a linked worktree of it, and the worktree's record. */
function linked(): { common: string; tree: string; record: string; scratch: string } {
  const fx = makeGitFixture()
  cleanups.push(() => fx.cleanup())
  fx.commit('one', { 'a.md': 'a\n' })
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'pr-update-owner-')))
  cleanups.push(() => rmSync(scratch, { recursive: true, force: true }))
  const tree = join(scratch, 'wt')
  fx.git.worktreeAdd(tree, { detach: true })
  const dirs = resolveGitDirs(tree)!
  return { common: dirs.commonDir, tree, record: dirs.gitDir, scratch }
}

describe('worktreeOwner', () => {
  test('a record that names this tree back gives its owner; one that names another does not', () => {
    const { common, tree, record, scratch } = linked()
    expect(worktreeOwner(tree)).toEqual({ common })
    writeFileSync(join(record, 'gitdir'), `${join(scratch, 'elsewhere', '.git')}\n`)
    expect(worktreeOwner(tree)).toBeNull()
  })

  // A symbolic-link loop fails with ELOOP even as root, unlike a mode bit.
  test.skipIf(process.platform === 'win32')(
    'throws when the record names a path that cannot be resolved, rather than answering no owner',
    () => {
      const { tree, record, scratch } = linked()
      const loop = join(scratch, 'loop')
      symlinkSync(loop, loop)
      writeFileSync(join(record, 'gitdir'), `${join(loop, '.git')}\n`)
      expect(() => worktreeOwner(tree)).toThrow(expect.objectContaining({ code: 'ELOOP' }))
    },
  )
})
