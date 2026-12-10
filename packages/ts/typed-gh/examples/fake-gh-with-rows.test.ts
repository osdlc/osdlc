/**
 * Fake gh in a test with `@osdlc/typed-gh/testing`. Each builder returns a row
 * the real parser accepts, so a row is never dropped for a missing field.
 *
 * Most calls go through GitHub's API (`gh api graphql`), so hand the rows to
 * `fakeGitHub`: it answers those calls in GitHub's shape. A call it does not
 * answer, such as `gh issue list`, goes to the fallback, which can answer
 * with `ghResult` and the same rows.
 */

import { expect, test } from 'vitest'

import { Gh } from '@osdlc/typed-gh'
import { fakeGitHub, ghResult, issueRow, prRow, repoRow } from '@osdlc/typed-gh/testing'

test('answer gh with built rows', () => {
  const github = fakeGitHub(
    {
      prs: [prRow({ number: 7, headRefName: 'task/foo' }), prRow({ number: 8 })],
      repos: [repoRow({ nameWithOwner: 'acme/widgets' })],
    },
    (argv) => (argv[0] === 'issue' ? ghResult([issueRow({ number: 3 })]) : undefined),
  )
  const gh = new Gh('/repo', { runner: github.runner })

  expect(gh.openPrFor('task/foo')?.number).toBe(7)
  expect(gh.repoList('acme').rows.map((r) => r.name)).toEqual(['widgets'])
  expect(gh.issueList().rows.map((i) => i.number)).toEqual([3])
  expect(github.calls.map((c) => c.operation)).toEqual([
    // gh is asked which repository the clone is, then GitHub for its PRs.
    undefined,
    'PullRequestList',
    'RepositoryList',
    undefined,
  ])
})
