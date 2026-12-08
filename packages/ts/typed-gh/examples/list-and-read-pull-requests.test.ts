/**
 * List the open pull requests of a repository, read one in full, and read
 * just its body. A fake GitHub answers the calls, so the example needs no
 * GitHub and no login.
 */

import { expect, test } from 'vitest'

import {
  Gh,
  PR_FIELDS,
  PR_LIST_FIELDS,
  PR_VIEW_FIELDS,
  type PrListOptions,
  type PullRequest,
} from '@osdlc/typed-gh'
import { checkRunRow, fakeGitHub, prRow } from '@osdlc/typed-gh/testing'

const github = fakeGitHub({
  prs: [
    prRow({
      number: 7,
      title: 'Fix the parser',
      body: 'Closes the parser bug.',
      headRefOid: 'abc1234',
      statusCheckRollup: [checkRunRow()],
    }),
    prRow({ number: 6, baseRefName: 'release' }),
  ],
})

test('list the open pull requests into the main branch', () => {
  const gh = new Gh('/repo', { runner: github.runner })

  const filter: PrListOptions = { state: 'open', base: 'main' }
  const prs: PullRequest[] = gh.prList(filter).rows

  expect(prs.map((pr) => [pr.number, pr.baseRefName, pr.mergeable])).toEqual([
    [7, 'main', 'MERGEABLE'],
  ])
  // The smaller field set: enough to triage, and cheap to ask for. The body
  // and the checks are not in it.
  expect(PR_LIST_FIELDS).not.toContain('body')
  expect(prs[0]?.body).toBe('')
  expect(prs[0]?.checks).toEqual([])
})

test('read one pull request in full', () => {
  const pr = new Gh('/repo', { runner: github.runner }).prView(7)

  expect(pr?.title).toBe('Fix the parser')
  // The full field set adds the body, comments, reviews and checks.
  expect(PR_VIEW_FIELDS).toContain('statusCheckRollup')
  expect(pr?.checks.map((c) => c.verdict)).toEqual(['success'])
})

test('ask for only the fields you need', () => {
  const pr = new Gh('/repo', { runner: github.runner }).prView(7, { fields: ['headRefOid'] })

  expect(pr?.headRefOid).toBe('abc1234')
  // `number` is always asked for, so a subset never reads as "no such pull
  // request". A field not asked for reads as not known.
  expect(pr?.number).toBe(7)
  expect(pr?.title).toBe('')
  // A field PullRequest does not read is refused before gh runs.
  expect(PR_FIELDS).not.toContain('assignees')
  expect(() =>
    new Gh('/repo', { runner: github.runner }).prView(7, { fields: ['assignees'] }),
  ).toThrow(RangeError)
})

test('read just the body', () => {
  const runner = { run: () => ({ exitCode: 0, stdout: 'Closes the parser bug.\n', stderr: '' }) }

  expect(new Gh('/repo', { runner }).prBody(7)).toBe('Closes the parser bug.')
})
