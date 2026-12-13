// Operations built from several verbs: a cache clone at a tag, a revert of one commit's paths, worktrees.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Git, gitInstall } from '@osdlc/typed-git'
import { makeGitFixture } from '@osdlc/typed-git/testing'

export function run(): void {
  const fx = makeGitFixture()
  const cache = mkdtempSync(join(tmpdir(), 'typed-git-example-cache-'))
  try {
    const v1 = fx.commit('one', { 'a.md': 'one\n' })
    fx.git.raw(['tag', 'v1'])
    const bad = fx.commit('two', { 'a.md': 'two\n' })

    // Clone at a tag, then refresh the same folder to a branch.
    const git = new Git(cache)
    assert.deepEqual(git.cachedCheckout(`file://${fx.dir}`, 'repo', 'v1'), {
      sha: v1,
      cloned: true,
    })
    assert.deepEqual(git.cachedCheckout(`file://${fx.dir}`, 'repo', 'main'), {
      sha: bad,
      cloned: false,
    })

    // Revert one commit and commit the result; nothing else may be staged.
    const reverted = fx.git.revertOnly(bad, 'Revert "two"')
    assert.equal(reverted, fx.git.resolveRef('HEAD'))
    assert.equal(readFileSync(join(fx.dir, 'a.md'), 'utf8'), 'one\n')
    assert.deepEqual(fx.git.commitPaths('HEAD'), ['a.md'])

    // A worktree under a base folder, checked, then discarded.
    const wt = fx.git.worktreeCreate('.worktrees', 'job-1', 'job-1')
    assert.equal(fx.git.worktreeIsHealthy(wt), true)
    fx.git.worktreeDiscard(wt)
    assert.equal(fx.git.worktreeIsHealthy(wt), false)

    // The git the default runner spawns.
    assert.notEqual(gitInstall(), null)
  } finally {
    rmSync(cache, { recursive: true, force: true })
    fx.cleanup()
  }
}
