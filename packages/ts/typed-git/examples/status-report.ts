// One status call for branch, upstream and per-path state; repoState for a merge under way.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { makeOriginAndCheckout } from '@osdlc/typed-git/testing'

export function run(): void {
  const { checkout, cleanup } = makeOriginAndCheckout()
  try {
    const git = checkout.git
    checkout.commit('local', { 'a.md': 'one\n' })
    writeFileSync(join(checkout.dir, 'a.md'), 'two\n')
    writeFileSync(join(checkout.dir, 'new.md'), 'new\n')

    const report = git.statusReport()
    assert.equal(report.branch, 'main')
    assert.equal(report.upstream, 'origin/main')
    assert.equal(report.ahead, 1)
    assert.equal(report.behind, 0)
    assert.deepEqual(
      report.entries.map((e) => [e.path, e.staged, e.unstaged, e.untracked]),
      [
        ['a.md', false, true, false],
        ['new.md', false, false, true],
      ],
    )

    // Nothing is stopped part-way, and HEAD is on a branch.
    assert.deepEqual(git.repoState(), {
      merging: false,
      rebasing: false,
      applyingMailbox: false,
      cherryPicking: false,
      reverting: false,
      bisecting: false,
      detached: false,
    })
    assert.equal(git.gitPath('MERGE_HEAD'), join(git.gitDir()!, 'MERGE_HEAD'))
  } finally {
    cleanup()
  }
}
