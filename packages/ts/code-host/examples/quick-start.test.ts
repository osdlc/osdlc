/**
 * The README's quick start, through the package name only, with fake runners
 * so nothing touches the network or spawns `gh` or `git`.
 */

import type { CommandResult, CommandRunner } from '@osdlc/command-seam'
import { expect, test } from 'vitest'

import { parsePrInput, selectCodeHost } from '@osdlc/code-host'
import { fakeGitHub, prRow, repoRow } from '@osdlc/typed-gh/testing'
import { unwrap } from '@osdlc/result'

const ok = (stdout: string): CommandResult => ({ exitCode: 0, stdout, stderr: '' })

/** A `git` that has one remote, `origin`. */
const git: CommandRunner = {
  run: (argv) =>
    argv[0] === 'remote' && argv[1] === 'get-url'
      ? ok('https://github.com/acme/widgets.git\n')
      : ok(''),
}

/** The one page of a pull request with no activity. */
const NO_ACTIVITY = {
  data: {
    repository: {
      pullRequest: { timelineItems: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] } },
    },
  },
}

/**
 * A `gh` on a fake GitHub that holds one pull request, #42. `fakeGitHub` answers the PR read;
 * the activity read and the comment POST, which it leaves alone, are answered here.
 */
function fakeGh(): { runner: CommandRunner; calls: string[][] } {
  const github = fakeGitHub(
    {
      repo: repoRow({ nameWithOwner: 'acme/widgets', url: 'https://github.com/acme/widgets' }),
      prs: [
        prRow({
          number: 42,
          title: 'Add the widget',
          url: 'https://github.com/acme/widgets/pull/42',
          headRefName: 'task/widget',
        }),
      ],
    },
    (argv) => {
      if (argv.includes('POST')) {
        return ok(JSON.stringify({ id: 7, created_at: '2026-10-20T00:00:00Z' }))
      }
      if (argv[1] === 'graphql') return ok(JSON.stringify(NO_ACTIVITY))
      return undefined
    },
  )
  return {
    runner: github.runner,
    get calls() {
      return github.calls.map((c) => c.argv)
    },
  }
}

test('pick the adapter from origin, read a PR, post a comment', () => {
  const gh = fakeGh()
  const host = unwrap(selectCodeHost('/repo', { git, gh: gh.runner }))
  expect(host.name).toBe('github')

  const pr = unwrap(host.getPr(42, { since: null }))
  expect(pr?.title).toBe('Add the widget')
  expect(pr?.mergeable).toBe('mergeable')

  const posted = host.postComment(42, 'Rebased onto main.')
  expect(posted).toEqual({ id: '7', createdAt: '2026-10-20T00:00:00Z' })
  const post = gh.calls.find((argv) => argv.includes('POST'))
  expect(post).toContain('body=Rebased onto main.')
})

test('a PR argument is a number, #n, owner/repo#n or a URL', () => {
  expect(parsePrInput('42')).toEqual({ kind: 'number', number: 42 })
  expect(parsePrInput('https://github.com/acme/widgets/pull/42')).toMatchObject({
    kind: 'url',
    ref: { owner: 'acme', repo: 'widgets', number: 42 },
  })
})
