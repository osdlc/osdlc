/**
 * GitHub works out whether a pull request can merge when it is first asked,
 * and answers `UNKNOWN` until it has. `prViewSettled` asks again.
 */

import { expect, test } from 'vitest'

import { Gh, type CommandRunner, type MergeStateStatus } from '@osdlc/typed-gh'
import { fakeGitHub, prRow, type FakeGitHub } from '@osdlc/typed-gh/testing'

/** A runner that answers each ask from the next fake GitHub. The last one repeats. */
function replaying(states: FakeGitHub[]) {
  let asked = 0
  const runner: CommandRunner = {
    run(argv) {
      const github = states[Math.min(asked, states.length - 1)]!
      asked += 1
      return github.answer(argv)!
    },
  }
  return { runner, asked: () => asked }
}

const computing = fakeGitHub({
  prs: [prRow({ number: 7, mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' })],
})
const settled = fakeGitHub({ prs: [prRow({ number: 7 })] })

test('ask again while GitHub is still computing', () => {
  const { runner, asked } = replaying([computing, settled])
  const gh = new Gh({ repo: 'octo-org/hello-world', runner })

  const pr = gh.prViewSettled(7, { attempts: 3, sleep: () => {} })

  const status: MergeStateStatus | undefined = pr?.mergeStateStatus
  expect(status).toBe('CLEAN')
  expect(asked()).toBe(2)
})

test('UNKNOWN can still be the final answer, so handle it', () => {
  const { runner, asked } = replaying([computing])
  const gh = new Gh({ repo: 'octo-org/hello-world', runner })

  const pr = gh.prViewSettled(7, { attempts: 2, sleep: () => {} })

  expect(pr?.mergeable).toBe('UNKNOWN')
  expect(asked()).toBe(2)
})
