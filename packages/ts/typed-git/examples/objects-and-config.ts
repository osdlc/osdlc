// Hash a file, find the empty tree, read config by pattern, count commits and read the reflog.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { emptyTreeId } from '@osdlc/typed-git'
import { makeGitFixture } from '@osdlc/typed-git/testing'

export function run(): void {
  const fx = makeGitFixture()
  try {
    const git = fx.git
    fx.commit('one', { 'a.md': 'a\n' })
    fx.commit('two', { 'a.md': 'b\n' })

    writeFileSync(join(fx.dir, 'data.bin'), Buffer.from([0, 1, 2]))
    const id = git.hashObjectFile('data.bin', { noFilters: true })
    assert.equal(git.objectExists(id), false)

    // The empty tree exists in every repository without being written.
    const empty = emptyTreeId(git.objectFormat())
    assert.equal(git.hashObject('', { type: 'tree' }), empty)

    git.configAdd('example.url', 'https://a.example')
    git.configAdd('example.url', 'https://b.example')
    assert.deepEqual(git.configGetRegexp('^example\\.'), [
      { key: 'example.url', value: 'https://a.example' },
      { key: 'example.url', value: 'https://b.example' },
    ])
    assert.equal(git.configUnsetAll('example.url'), true)

    assert.equal(git.revListCount({ rev: 'HEAD' }), 2)
    assert.deepEqual(
      git.reflog('HEAD').map((e) => e.message),
      ['commit: two', 'commit (initial): one'],
    )
  } finally {
    fx.cleanup()
  }
}
