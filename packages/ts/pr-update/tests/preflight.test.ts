/**
 * `preflight`: the checks before any PR is listed, here for a remote name that
 * git would read as an option.
 */

import { afterEach, describe, expect, test } from 'vitest'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { makeGitFixture } from '@osdlc/typed-git/testing'

import { preflight } from '../src/preflight.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

describe('preflight', () => {
  test('a remote name that starts with - is an exit failure, not a crash', () => {
    const fx = makeGitFixture()
    cleanups.push(() => fx.cleanup())
    fx.git.remoteAdd('origin', 'https://github.com/acme/widgets.git')
    const calls: string[][] = []
    const real = spawnRunner('git')
    const git: CommandRunner = {
      run: (argv, opts) => {
        calls.push([...argv])
        return real.run(argv, opts)
      },
    }
    const check = (remote: string) =>
      preflight({
        cwd: fx.dir,
        git,
        remote,
        repoGiven: false,
        override: null,
        which: () => '/bin/x',
      })

    for (const remote of ['-x', '--all']) {
      expect(check(remote)).toMatchObject({
        kind: 'exit',
        message: expect.stringContaining(JSON.stringify(remote)),
      })
    }
    // Only origin's read for the code host ran; the name never reached git.
    expect(calls.filter((a) => a.includes('get-url') && !a.includes('origin'))).toEqual([])
    expect(check('origin')).toBeNull()
    expect(check('upstream')).toMatchObject({ kind: 'no-remote' })
  })
})
