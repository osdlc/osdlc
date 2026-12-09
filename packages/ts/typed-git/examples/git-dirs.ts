// Find a linked worktree's git directory, common directory and main checkout by reading files only.
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { checkoutRoot, resolveGitDirs } from '@osdlc/typed-git'
import { makeGitFixture } from '@osdlc/typed-git/testing'

export function run(): void {
  const fx = makeGitFixture()
  const parent = mkdtempSync(join(tmpdir(), 'typed-git-example-dirs-'))
  try {
    fx.commit('first', { 'src/a.ts': 'export {}\n' })
    const wt = join(parent, 'feature')
    fx.git.worktreeAdd(wt, { branch: 'feature' })

    // From a path inside the worktree: find its root, then read its .git link.
    const root = checkoutRoot(join(wt, 'src', 'a.ts'))!
    const dirs = resolveGitDirs(root)!
    assert.equal(dirs.linked, true)
    assert.equal(dirs.backLinkMatches, true)
    // Compared as real paths: git writes the long form of a Windows 8.3 short
    // name, which `realpathSync.native` gives too and `realpathSync` does not.
    const real = (p: string) => realpathSync.native(p)
    assert.equal(real(dirs.gitDir), real(fx.git.at(wt).gitDir()!))
    assert.equal(real(dirs.commonDir), real(join(fx.dir, '.git')))
    assert.equal(real(dirs.mainCheckout!), real(fx.dir))

    // The main checkout is its own.
    assert.equal(resolveGitDirs(fx.dir)!.linked, false)
    assert.equal(resolveGitDirs(parent), null)
  } finally {
    rmSync(parent, { recursive: true, force: true })
    fx.cleanup()
  }
}
