/**
 * The calls that go through `gh api`: where they are sent when no repository
 * is named, and the checks gh's own commands make before they change a pull
 * request, which these calls make the same way on every gh.
 */

import { describe, expect, test } from 'vitest'

import { Gh, type CommandResult, type CommandRunner } from '../src/index.ts'
import { fakeGitHub, prRow, repoRow, type FakeGitHub } from '../src/testing.ts'
import { client, documentOf, operations } from './github.ts'

const ok = (body: unknown): CommandResult => ({
  exitCode: 0,
  stdout: JSON.stringify(body),
  stderr: '',
})

/** A runner that answers from `github`, except where `override` answers first. */
function overriding(
  github: FakeGitHub,
  override: (argv: string[], document: string) => CommandResult | undefined,
): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = []
  return {
    calls,
    runner: {
      run(argv, opts) {
        calls.push([...argv])
        const document = argv.find((a) => a.startsWith('query='))?.slice('query='.length) ?? ''
        return override(argv, document) ?? github.answer(argv, opts.input)!
      },
    },
  }
}

describe('with no repository named, a call goes to the clone', () => {
  test("its repository and host come from gh's repo view, port and all", () => {
    const github = fakeGitHub({
      repo: repoRow({
        nameWithOwner: 'acme/widgets',
        url: 'https://ghe.acme.com:8443/acme/widgets',
      }),
      prs: [prRow({ number: 3 })],
    })
    const gh = new Gh('/clone', { runner: github.runner })
    expect(gh.prView(3)?.number).toBe(3)
    expect(github.calls.map((c) => [c.argv.slice(0, 2), c.env?.['GH_HOST']])).toEqual([
      [['repo', 'view'], undefined],
      [['api', 'graphql'], 'ghe.acme.com:8443'],
    ])
    expect(github.calls[1]?.variables).toMatchObject({ owner: 'acme', name: 'widgets' })
  })

  test('a hostname with no repository does not move the call off the clone host', () => {
    const github = fakeGitHub({ prs: [prRow({ number: 3 })] })
    new Gh('/clone', { runner: github.runner, hostname: 'ghe.acme.com' }).prView(3)
    expect(github.calls[1]?.env?.['GH_HOST']).toBe('github.com')
  })

  test('outside a clone, the failure is gh’s own and the query is not sent', () => {
    const runner: CommandRunner = {
      run: () => ({
        exitCode: 1,
        stdout: '',
        stderr: 'fatal: not a git repository (or any of the parent directories): .git',
      }),
    }
    const gh = new Gh('/tmp', { runner })
    expect(() => gh.prList()).toThrow(/not a git repository/)
  })

  test('an answer that names no repository, or no URL, cannot be read', () => {
    for (const body of [{}, { nameWithOwner: 'acme/widgets' }, { nameWithOwner: 'x', url: 'u' }]) {
      const gh = new Gh('/clone', { runner: { run: () => ok(body) } })
      expect(() => gh.labelList()).toThrow(/could not be read/)
    }
  })
})

describe('prUpdateBranch, as gh pr update-branch', () => {
  test("a fork's head is compared as owner:branch", () => {
    const { gh, github } = client({
      prs: [
        prRow({
          number: 4,
          headRefName: 'fix',
          isCrossRepository: true,
          headRepositoryOwner: { id: 'U_1', login: 'someone' },
          mergeStateStatus: 'BEHIND',
        }),
      ],
    })
    gh.prUpdateBranch(4)
    const compare = github.calls.find((c) => c.operation === 'ComparePullRequestBaseBranchWith')
    expect(compare?.variables['headRef']).toBe('someone:fix')
  })

  test("a conflict GitHub meets while updating throws gh's message", () => {
    const github = fakeGitHub({ prs: [prRow({ number: 4, mergeStateStatus: 'BEHIND' })] })
    const { runner } = overriding(github, (_argv, document) =>
      document.startsWith('mutation')
        ? {
            exitCode: 1,
            stdout: '',
            stderr:
              'GraphQL: There is a merge conflict between base and head (updatePullRequestBranch)',
          }
        : undefined,
    )
    expect(() => new Gh('/repo', { runner }).prUpdateBranch(4)).toThrow(
      'Cannot update PR branch due to conflicts',
    )
  })

  test('any other failure of the update throws as it came', () => {
    const github = fakeGitHub({ prs: [prRow({ number: 4, mergeStateStatus: 'BEHIND' })] })
    const { runner } = overriding(github, (_argv, document) =>
      document.startsWith('mutation')
        ? { exitCode: 1, stdout: '', stderr: 'GraphQL: Head branch was modified' }
        : undefined,
    )
    expect(() => new Gh('/repo', { runner }).prUpdateBranch(4)).toThrow(/Head branch was modified/)
  })

  test('a number that is not a positive integer, or an unknown style, throws RangeError', () => {
    const { gh, github } = client()
    expect(() => gh.prUpdateBranch(0)).toThrow(RangeError)
    expect(() => gh.prUpdateBranch(4, 'squash' as 'merge')).toThrow(RangeError)
    expect(github.calls).toEqual([])
  })
})

test.each(['boom', { message: 'boom' }])('errors that are no list fail a read: %j', (errors) => {
  const github = fakeGitHub({ prs: [prRow({ number: 5 })] })
  const { runner } = overriding(github, (argv) =>
    argv[1] === 'graphql' ? ok({ ...JSON.parse(github.answer(argv)!.stdout), errors }) : undefined,
  )
  const read = new Gh('/repo', { runner }).try.prView(5)
  expect(read.ok === false && read.error.kind).toBe('unreadable')
})

describe('prMerge, as gh pr merge', () => {
  test('an already merged PR is left as it is, and the call succeeds', () => {
    const { gh, github } = client({ prs: [prRow({ number: 5, state: 'MERGED' })] })
    gh.prMerge(5, { method: 'merge', headSha: 'x' })
    expect(github.writes()).toEqual([])
  })

  test('a PR already in the merge queue is left as it is', () => {
    const github = fakeGitHub({ prs: [prRow({ number: 5 })] })
    const { runner } = overriding(github, (argv, document) => {
      if (!document.includes('isInMergeQueue') || document.includes('__type')) return undefined
      const answer = JSON.parse(github.answer(argv)!.stdout) as {
        data: { repository: { pullRequest: Record<string, unknown> } }
      }
      answer.data.repository.pullRequest['isInMergeQueue'] = true
      return ok(answer)
    })
    new Gh('/repo', { runner }).prMerge(5, { method: 'merge', headSha: 'x' })
    expect(github.writes()).toEqual([])
  })

  test('a server whose schema has no merge queue is asked once, and not about one', () => {
    const github = fakeGitHub({ prs: [prRow({ number: 5, headRefOid: 'h' })] })
    const { runner, calls } = overriding(github, (argv, document) => {
      if (!document.includes('__type')) return undefined
      const answer = JSON.parse(github.answer(argv)!.stdout) as Record<string, unknown>
      ;(answer['data'] as Record<string, unknown>)['__type'] = { fields: [{ name: 'id' }] }
      return ok(answer)
    })
    new Gh('/repo', { runner }).prMerge(5, { method: 'rebase', headSha: 'h' })
    const documents = calls.map((argv) => argv.at(-1) ?? '')
    expect(documents.filter((d) => d.includes('isInMergeQueue'))).toEqual([])
    expect(documents.at(-1)).toContain('mergePullRequest(input:')
  })

  test.each([
    ['BEHIND', 'the head branch is not up to date with the base branch'],
    ['DIRTY', 'the merge commit cannot be cleanly created'],
  ] as const)("a %s PR throws gh's message", (status, reason) => {
    const { gh, github } = client({ prs: [prRow({ number: 5, mergeStateStatus: status })] })
    expect(() => gh.prMerge(5, { method: 'squash', headSha: 'x' })).toThrow(
      `Pull request octo-org/hello-world#5 is not mergeable: ${reason}.`,
    )
    expect(github.writes()).toEqual([])
  })

  test('a missing PR is not found', () => {
    const { gh } = client()
    expect(() => gh.prMerge(5, { method: 'squash', headSha: 'x' })).toThrow(
      /no such pull request, issue or repository/,
    )
  })
})

describe('createLabel and editLabel, as gh label create --force and gh label edit', () => {
  test('an existing label is updated with only what was given', () => {
    const { gh, github } = client({
      labels: [{ name: 'p1', color: '000000', description: 'keep me' }],
    })
    gh.createLabel({ name: 'P1', color: 'ff0000', description: '' })
    expect(github.writes().at(-1)?.variables).toEqual({ color: 'ff0000' })
    expect(github.labels()).toEqual([{ name: 'p1', color: 'ff0000', description: 'keep me' }])
  })

  test('another failure of the create throws, and nothing is patched', () => {
    const github = fakeGitHub()
    const { runner } = overriding(github, () => ({
      exitCode: 1,
      stdout: '{"message":"Must have admin rights to Repository."}',
      stderr: 'gh: Must have admin rights to Repository. (HTTP 403)',
    }))
    const gh = new Gh({ repo: 'octo-org/hello-world', runner })
    expect(() => gh.createLabel({ name: 'x', color: 'fff', description: '' })).toThrow(
      /not signed in/,
    )
    expect(github.labels()).toEqual([])
  })

  test('a label name is escaped in the path', () => {
    const { gh, github } = client({ labels: [{ name: 'a b/c', color: '000000', description: '' }] })
    gh.editLabel('a b/c', { color: 'ffffff' })
    expect(github.writes()[0]?.operation).toBe('PATCH repos/octo-org/hello-world/labels/a%20b%2Fc')
  })
})

describe('search values', () => {
  test('an author with a space or a quote is quoted, as gh quotes it', () => {
    const { gh, github } = client()
    gh.prList({ author: 'some one' })
    gh.prList({ author: 'app/dependabot' })
    expect(
      github.calls.filter((c) => c.operation === 'PullRequestSearch').map((c) => c.variables['q']),
    ).toEqual([
      'author:"some one" repo:octo-org/hello-world state:open type:pr',
      'author:app/dependabot repo:octo-org/hello-world state:open type:pr',
    ])
  })

  test('merged is is:merged, closed is state:closed, all has neither', () => {
    const { gh, github } = client()
    for (const state of ['merged', 'closed', 'all'] as const) gh.prList({ search: 'x', state })
    expect(
      github.calls.filter((c) => c.operation === 'PullRequestSearch').map((c) => c.variables['q']),
    ).toEqual([
      '( x ) is:merged repo:octo-org/hello-world type:pr',
      '( x ) repo:octo-org/hello-world state:closed type:pr',
      '( x ) repo:octo-org/hello-world type:pr',
    ])
  })

  test('the repository list states each state as gh sends it', () => {
    const { gh, github } = client()
    for (const state of ['open', 'closed', 'merged', 'all'] as const) gh.prList({ state })
    expect(operations(github)).toEqual(Array(4).fill('PullRequestList'))
    expect(
      github.calls
        .filter((c) => c.operation)
        .map((c) => /states:\[[A-Z,]+\]/.exec(documentOf(c))?.[0]),
    ).toEqual([
      'states:[OPEN]',
      'states:[CLOSED,MERGED]',
      'states:[MERGED]',
      'states:[OPEN,CLOSED,MERGED]',
    ])
  })
})
