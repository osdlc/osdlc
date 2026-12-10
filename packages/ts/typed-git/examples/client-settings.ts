// Settings a client carries to every call: environment entries (set or removed), -c config, a timeout.
import assert from 'node:assert/strict'

import { AsyncGit, cliBackend, Git } from '@osdlc/typed-git'
import { makeGitFixture } from '@osdlc/typed-git/testing'

export async function run(): Promise<void> {
  const fx = makeGitFixture()
  try {
    fx.git.configSet('example.who', 'repository')

    const git = new Git(fx.dir, {
      // `undefined` removes a variable, such as the GIT_DIR a hook exports.
      env: { GIT_DIR: undefined },
      // `-c example.who=client` before every command.
      config: [['example.who', 'client']],
      timeoutMs: 30_000,
    })
    assert.equal(git.configGet('example.who'), 'client')
    // A call's entries come after the client's, so they win.
    assert.equal(git.configGet('example.who', { config: [['example.who', 'call']] }), 'call')

    const asyncGit = new AsyncGit(fx.dir, {
      backend: cliBackend({ config: [['example.who', 'client']], processGroup: true }),
    })
    assert.equal(await asyncGit.configGet('example.who'), 'client')
  } finally {
    fx.cleanup()
  }
}
