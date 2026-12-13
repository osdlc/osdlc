/**
 * A revision that is also a path name: a branch `next` beside a folder `next/`.
 *
 * git reads a bare `next` in `log next` as either, and refuses with "ambiguous
 * argument 'next': both revision and filename". Every verb that passes a
 * revision to a command that also takes paths fences it with `--`, so the
 * name is read as the revision. These run on real git, on both clients.
 */

import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { AsyncGit, cliBackend, type Git } from '../src/index.ts'
import { IDENTITY, makeGitFixture, type GitFixture } from '../src/testing.ts'

let fx: GitFixture
let first: string
let second: string

beforeAll(() => {
  fx = makeGitFixture()
  first = fx.commit('first', { 'a.md': 'one\nTODO first\n' })
  fx.git.rawChecked(['branch', 'next'])
  second = fx.commit('second', { 'next/b.md': 'two\n', 'a.md': 'one\nTODO second\n' })
})

afterAll(() => fx.cleanup())

describe('a branch named like a folder', () => {
  test('git itself refuses the bare name, so the fence is needed', () => {
    const r = fx.git.raw(['log', '-1', '--format=%s', 'next'])
    expect(r.exitCode).toBe(128)
    expect(r.stderr).toContain('ambiguous argument')
  })

  test.each([
    ['sync', () => fx.git],
    ['async', () => new AsyncGit(fx.dir, { backend: cliBackend({ env: { ...IDENTITY } }) })],
  ] as const)('%s client reads `next` as the branch', async (_, make) => {
    const git = make() as Git | AsyncGit
    expect(await git.logSubject('next')).toBe('first')
    expect(await git.logLines({ rev: 'next', format: '%s' })).toEqual(['first'])
    expect(await git.log({ range: 'next..HEAD', format: '%s' })).toBe('second\n')
    expect(await git.log({ rev: 'HEAD', notRefs: ['next'], format: '%s' })).toBe('second\n')
    expect(await git.diffNameOnly({ rangeArgs: ['next', 'HEAD'] })).toEqual(['a.md', 'next/b.md'])
    expect(await git.diffNameOnly({ rangeArgs: ['next'], paths: ['next'] })).toEqual(['next/b.md'])
    expect(await git.diffStat({ rangeArgs: ['next', 'HEAD'] })).toContain('2 files changed')
    expect(await git.diffNameStatus({ range: 'next' })).toEqual([
      { status: 'M', path: 'a.md' },
      { status: 'A', path: 'next/b.md' },
    ])
    expect(await git.diffText('next', { paths: ['next'] })).toContain('+++ b/next/b.md')
    expect(await git.diffTree('next', { root: true })).toEqual([{ status: 'A', path: 'a.md' }])
    expect(await git.diffTreeNumstat('next', { root: true })).toEqual([
      { path: 'a.md', linesAdded: 2, linesDeleted: 0 },
    ])
    expect(await git.grep('TODO', { rev: 'next' })).toEqual(['next:a.md:TODO first'])
    expect(await git.aheadBehind('next', 'HEAD')).toEqual({ ahead: 1, behind: 0 })
    // These commands take no paths and never read a revision as one.
    expect(await git.mergeBase('next', 'HEAD')).toBe(first)
    expect(await git.isAncestor('next', 'HEAD')).toBe(true)
    expect(await git.cherry('next')).toHaveLength(1)
    expect(await git.objectExists('next')).toBe(true)
  })

  test('resetHard moves to the branch, not a path', () => {
    const other = makeGitFixture()
    try {
      other.commit('first', { 'a.md': 'one\n' })
      other.git.rawChecked(['branch', 'next'])
      other.commit('second', { 'next/b.md': 'two\n' })
      other.git.resetHard('next')
      expect(other.git.resolveRef('HEAD')).toBe(other.git.resolveRef('refs/heads/next'))
    } finally {
      other.cleanup()
    }
    expect(fx.git.resolveRef('HEAD')).toBe(second)
  })
})
