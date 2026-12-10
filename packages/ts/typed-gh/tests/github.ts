/**
 * Shared by the tests: a client on `fakeGitHub`, and readers for the calls
 * it was given.
 */

import { AsyncGh, Gh, type CommandResult, type CommandRunner } from '../src/index.ts'
import {
  fakeGitHub,
  type FakeGitHub,
  type FakeGitHubCall,
  type FakeGitHubData,
} from '../src/testing.ts'

/** Sync and async clients on one fake GitHub, rooted at `/repo`, a clone of its repository. */
export function client(
  data: FakeGitHubData = {},
  fallback?: (argv: string[], input: string | undefined) => CommandResult | undefined,
): { github: FakeGitHub; gh: Gh; agh: AsyncGh } {
  const github = fakeGitHub(data, fallback)
  return {
    github,
    gh: new Gh('/repo', { runner: github.runner }),
    agh: new AsyncGh('/repo', { runner: github.asyncRunner }),
  }
}

/** The GraphQL document a call sent, or `''`. */
export function documentOf(call: FakeGitHubCall | undefined): string {
  const q = call?.argv.find((a) => a.startsWith('query='))
  return q === undefined ? '' : q.slice('query='.length)
}

/** The calls that went to the API: every call but gh's own commands, such as the clone lookup. */
export function apiCalls(github: FakeGitHub): FakeGitHubCall[] {
  return github.calls.filter((c) => c.operation !== undefined)
}

/** The operations of the API calls, in order. */
export function operations(github: FakeGitHub): (string | undefined)[] {
  return apiCalls(github).map((c) => c.operation)
}

/**
 * A runner that answers each API call from the next of `fakes` (the last one
 * repeats) and the clone lookup from the first, recording argv.
 */
export function inTurn(...fakes: FakeGitHub[]): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = []
  let i = 0
  return {
    calls,
    runner: {
      run(argv) {
        calls.push([...argv])
        if (argv[0] !== 'api') return fakes[0]!.answer(argv)!
        const fake = fakes[Math.min(i, fakes.length - 1)]!
        i += 1
        return fake.answer(argv)!
      },
    },
  }
}
