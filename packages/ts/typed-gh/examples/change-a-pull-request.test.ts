/**
 * Open a pull request, then edit it: retitle it, rewrite its body, comment,
 * bring its branch up to date, and mark it ready for review.
 *
 * Opening it, updating its branch and changing its draft state go through
 * GitHub's API (`gh api graphql`), as gh's own commands do in its current
 * release, so they behave the same on every gh from 2.4.0. The edits and the
 * comment are gh's `pr edit` and `pr comment`. A fake GitHub answers the API
 * calls and records them; the other calls are answered by `fallback`.
 */

import { expect, test } from 'vitest'

import { Gh, type CreatePrOptions } from '@osdlc/typed-gh'
import { fakeGitHub, prRow } from '@osdlc/typed-gh/testing'

test('open a pull request and change it', () => {
  const edits: string[][] = []
  const github = fakeGitHub({ prs: [prRow({ number: 8 })] }, (argv) => {
    edits.push(argv)
    return { exitCode: 0, stdout: 'https://github.com/octo-org/hello-world/pull/9\n', stderr: '' }
  })
  const gh = new Gh('/repo', { runner: github.runner })

  const options: CreatePrOptions = {
    head: 'feature/retries',
    base: 'main',
    title: 'Add retries',
    body: 'Retries the fetch.',
    draft: true,
  }
  const url = gh.createPr(options)
  gh.editPr(9, { title: 'Add retries to fetch' })
  gh.editPrBody(9, 'Retries the fetch three times.')
  const comment = gh.prComment(9, 'Rebased onto main.')
  gh.prUpdateBranch(9, 'rebase')
  gh.prSetDraft(9, false)

  expect(url).toBe('https://github.com/octo-org/hello-world/pull/9')
  expect(comment).toBe('https://github.com/octo-org/hello-world/pull/9')
  expect(edits).toEqual([
    ['pr', 'edit', '9', '--title', 'Add retries to fetch'],
    ['pr', 'edit', '9', '--body', 'Retries the fetch three times.'],
    ['pr', 'comment', '9', '--body', 'Rebased onto main.'],
  ])
  // The new PR's head is not behind its base, so there was no update to send.
  expect(github.writes().map((c) => c.operation)).toEqual(['PullRequestCreate', 'PullRequestDraft'])
  expect(github.prs()[0]).toMatchObject({ number: 9, isDraft: false, title: 'Add retries' })
})

test('convert a pull request back to a draft', () => {
  const github = fakeGitHub({ prs: [prRow({ number: 9 })] })

  new Gh('/repo', { runner: github.runner }).prSetDraft(9, true)

  expect(github.writes().map((c) => [c.operation, c.variables])).toEqual([
    ['PullRequestDraft', { id: 'PR_9' }],
  ])
  expect(github.prs()[0]?.isDraft).toBe(true)
})
