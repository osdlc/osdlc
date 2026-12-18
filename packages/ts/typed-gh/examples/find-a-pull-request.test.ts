/**
 * Turn what a person typed into one pull request. `parsePrRef` reads the text
 * and starts no process. `prFind` reads it and runs the lookup it needs.
 */

import { expect, test } from 'vitest'

import { Gh, parsePrRef, type PrRef } from '@osdlc/typed-gh'
import { fakeGitHub, prRow } from '@osdlc/typed-gh/testing'

test('read a number, a qualified number, a URL or a branch', () => {
  const ref: PrRef | null = parsePrRef('#42')

  expect(ref).toEqual({ kind: 'number', number: 42, repo: null, orBranch: null })
  expect(parsePrRef('acme/widgets#42')).toMatchObject({
    kind: 'number',
    repo: { owner: 'acme', repo: 'widgets' },
  })
  expect(parsePrRef('https://github.com/acme/widgets/pull/42')).toMatchObject({
    kind: 'url',
    number: 42,
  })
  expect(parsePrRef('feature/login')).toEqual({ kind: 'branch', name: 'feature/login' })
  expect(parsePrRef('not a branch')).toBeNull()
})

test('find the pull request for a branch, even after it merged', () => {
  const github = fakeGitHub({
    prs: [prRow({ number: 9, state: 'MERGED', headRefName: 'feature/login' })],
  })
  const gh = new Gh('/repo', { runner: github.runner })

  const pr = gh.prFind('feature/login')

  expect(pr?.number).toBe(9)
  expect(pr?.state).toBe('MERGED')
  // One list of the branch's pull requests, in every state.
  expect(github.calls.at(-1)?.variables).toMatchObject({ head: 'feature/login' })
})
