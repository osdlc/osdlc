/**
 * `AsyncGh` has the same methods as `Gh`, and returns Promises. Use it to ask
 * about many branches at once without blocking the event loop. Queries take
 * `AsyncCallOptions`: a timeout and an `AbortSignal`.
 */

import { expect, test } from 'vitest'

import { AsyncGh, type AsyncCallOptions, type PullRequest } from '@osdlc/typed-gh'
import { fakeGitHub, prRow } from '@osdlc/typed-gh/testing'

test('find the open pull request for each branch at once', async () => {
  const github = fakeGitHub({ prs: [prRow({ number: 1, headRefName: 'feature/a' })] })
  const gh = new AsyncGh('/repo', { runner: github.asyncRunner })
  const call: AsyncCallOptions = { timeoutMs: 10_000, signal: new AbortController().signal }

  const prs: (PullRequest | null)[] = await Promise.all(
    ['feature/a', 'feature/b'].map((branch) => gh.openPrFor(branch, { limit: 3, ...call })),
  )

  expect(prs.map((pr) => pr?.number ?? null)).toEqual([1, null])
})
