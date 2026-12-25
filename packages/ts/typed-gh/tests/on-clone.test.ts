/**
 * The clients' single `gh api` calls in a clone. A call about the clone's
 * repository first asks gh which repository and host that is, and then goes
 * there. One that names a repository or a host, or nothing of the clone, runs
 * gh once.
 */

import { FailureError } from '@osdlc/result'
import { describe, expect, test } from 'vitest'

import {
  AsyncGh,
  Gh,
  fromTarget,
  type AsyncCommandRunner,
  type CommandResult,
  type CommandRunner,
  type GhTarget,
} from '../src/index.ts'

const ok = (stdout: string): CommandResult => ({ exitCode: 0, stdout, stderr: '' })
const HOST = 'ghe.acme.com:8443'
const CLONE = ok(
  JSON.stringify({ nameWithOwner: 'acme/widgets', url: `https://${HOST}/acme/widgets` }),
)
const LOOKUP = ['repo', 'view', '--json', 'nameWithOwner,url']
const isLookup = (argv: readonly string[]) => argv[0] === 'repo'

interface Run {
  argv: string[]
  host: string | undefined
}

/** Both clients in a clone, on a gh that answers the lookup with `lookup` and the rest with `answer`. */
function clone(answer: CommandResult, lookup = CLONE, target: GhTarget = {}) {
  const runs: Run[] = []
  const run: CommandRunner['run'] = (argv, opts) => {
    runs.push({ argv: [...argv], host: opts.env?.['GH_HOST'] })
    return isLookup(argv) ? lookup : answer
  }
  const runner: AsyncCommandRunner = { run: async (argv, opts) => run(argv, opts) }
  return {
    gh: new Gh('/clone', { runner: { run }, ...target }),
    agh: new AsyncGh('/clone', { runner, ...target }),
    runs,
  }
}

const REVIEW = { commitId: 'abc', body: 'b', comments: [] }
const THREADS = ok(
  '{"data":{"repository":{"pullRequest":{"reviewThreads":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}}',
)
const ACTIVITY = ok(
  '{"data":{"repository":{"pullRequest":{"timelineItems":{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[]},"reviewThreads":{"totalCount":0,"nodes":[]}}}}}',
)
const QUERY = 'query($owner: String!) { repositoryOwner(login: $owner) { login } }'

/** Each call about the clone's repository: gh's answer, and an argument that names the repository. */
const CALLS: [string, (c: Gh | AsyncGh) => unknown, CommandResult, string][] = [
  ['api', (c) => c.api('repos/{owner}/{repo}/pulls'), ok('[]'), 'repos/acme/widgets/pulls'],
  ['api, older form', (c) => c.api('repos/:owner/:repo'), ok('{}'), 'repos/acme/widgets'],
  [
    'api with a branch, which gh fills',
    (c) => c.api('repos/{owner}/{repo}/branches/{branch}'),
    ok('{}'),
    'repos/acme/widgets/branches/{branch}',
  ],
  [
    'graphql',
    (c) => c.graphql(QUERY, { owner: fromTarget('owner') }),
    ok('{"data":{}}'),
    'owner=acme',
  ],
  ['prActivity', (c) => c.prActivity(7), ACTIVITY, 'name=widgets'],
  ['prReviewThreads', (c) => c.prReviewThreads(7), THREADS, 'name=widgets'],
  [
    'createReview',
    (c) => c.createReview(7, REVIEW),
    ok('{}'),
    'repos/acme/widgets/pulls/7/reviews',
  ],
  [
    'issueCommentEdit',
    (c) => c.issueCommentEdit('12', 'b'),
    ok('{}'),
    'repos/acme/widgets/issues/comments/12',
  ],
]

describe("a call about the clone's repository", () => {
  test.each(CALLS)("%s goes to the clone's host", async (_name, call, answer, names) => {
    const f = clone(answer)
    await call(f.gh)
    await call(f.agh)
    expect(f.runs).toHaveLength(4)
    for (const [lookup, sent] of [f.runs.slice(0, 2), f.runs.slice(2)]) {
      expect(lookup).toEqual({ argv: LOOKUP, host: undefined })
      expect(sent!.host).toBe(HOST)
      expect(sent!.argv).toContain(names)
    }
  })

  test.each(CALLS)('%s runs gh once with a repo, or a host, named', async (_name, call, answer) => {
    if (!_name.includes('older') && !_name.includes('branch')) {
      const named = clone(answer, CLONE, { repo: 'o/r' })
      await call(named.gh)
      expect(named.runs.map((r) => r.host)).toEqual([undefined])
    }
    const hosted = clone(answer, CLONE, { hostname: 'h.io' })
    await call(hosted.gh)
    await call(hosted.agh)
    expect(hosted.runs.map((r) => r.host)).toEqual(['h.io', 'h.io'])
  })
})

test('the options of api reach the call sent after the lookup', () => {
  const f = clone(ok('HTTP/2.0 200 OK\nEtag: W/"b"\n\n[]'))
  f.gh.api('repos/{owner}/{repo}/pulls', { etag: 'W/"a"' })
  f.gh.api('repos/{owner}/{repo}/pulls', { includeHeaders: true })
  f.gh.api('repos/{owner}/{repo}/pulls', { paginate: true })
  const [conditional, headers, paged] = f.runs.filter((r) => !isLookup(r.argv))
  expect(conditional!.argv).toContain('If-None-Match: W/"a"')
  expect(headers!.argv).toContain('-i')
  expect(paged!.argv).toContain('--paginate')
})

test('a repository gh names is used as it is, even one a caller could not name', async () => {
  const lookup = ok('{"nameWithOwner":"acme/-tools","url":"https://github.com/acme/-tools"}')
  for (const [name, call, answer] of CALLS) {
    const f = clone(answer, lookup)
    await call(f.gh)
    expect(f.runs[1]!.argv.join(' ')).toContain(name === 'graphql' ? 'owner=acme' : '-tools')
  }
  expect(() => new Gh('/clone', { repo: 'acme/-tools' })).toThrow(RangeError)
})

test('a call that names nothing of the clone is sent alone, to the default host', () => {
  const f = clone(ok('{"data":{}}'))
  f.gh.api('user')
  f.gh.api('repos/o/r/compare/main...alice:branches')
  f.gh.graphql('{ viewer { login } }', { a: 'x', b: null })
  expect(f.runs.map((r) => [r.argv[0], r.host])).toEqual(Array(3).fill(['api', undefined]))
})

test('a bad argument throws before the lookup', () => {
  const f = clone(ok('{}'))
  expect(() => f.gh.api('-X{owner}')).toThrow(RangeError)
  expect(() => f.gh.prActivity(0)).toThrow(RangeError)
  expect(() => f.gh.issueCommentEdit('IC_x', 'b')).toThrow(RangeError)
  expect(f.runs).toEqual([])
})

describe('a lookup that fails', () => {
  const noClone: CommandResult = { exitCode: 1, stdout: 'x', stderr: 'not a git repository' }

  test('is the answer of api, which never throws', async () => {
    const f = clone(ok('[]'), noClone)
    const failed = { ok: false, status: 0, body: null, malformed: false, stderr: noClone.stderr }
    expect(f.gh.api('repos/{owner}/{repo}')).toMatchObject(failed)
    expect(await f.agh.api('repos/{owner}/{repo}', { etag: 'W/"a"' })).toMatchObject(failed)
    expect(f.runs.every((r) => isLookup(r.argv))).toBe(true)
  })

  test.each([ok('not json'), { ...CLONE, outputIncomplete: true }])(
    'as does one that gh answered but that cannot be read',
    (lookup) => {
      const answer = clone(ok('[]'), lookup).gh.api('repos/{owner}/{repo}')
      expect(answer).toMatchObject({ ok: false, body: null })
      expect(answer.error).toContain('which repository the clone is')
    },
  )

  test('fails every other call, and no write is sent', async () => {
    const f = clone(ok('{}'), noClone)
    expect(() => f.gh.createReview(7, REVIEW)).toThrow(FailureError)
    await expect(f.agh.issueCommentEdit('12', 'b')).rejects.toBeInstanceOf(FailureError)
    expect(f.gh.soft.prReviewThreads(7)).toBeNull()
    expect(f.gh.try.prActivity(7).ok).toBe(false)
    expect(f.runs.every((r) => isLookup(r.argv))).toBe(true)
  })

  test('sends no write either when gh answered but that cannot be read', () => {
    const f = clone(ok('{}'), ok('not json'))
    const tried = () => f.gh.createReview(7, REVIEW)
    expect(tried).toThrow(FailureError)
    expect(f.runs.every((r) => isLookup(r.argv))).toBe(true)
  })
})

describe('an aborted signal', () => {
  test('before the lookup, api answers with the failure and runs nothing', async () => {
    const f = clone(ok('[]'))
    const answer = await f.agh.api('repos/{owner}/{repo}', { signal: AbortSignal.abort() })
    expect(answer).toMatchObject({ ok: false, error: 'The operation was aborted' })
    expect(f.runs).toEqual([])
  })

  test('between the lookup and the call, api answers and prActivity rejects', async () => {
    for (const call of [
      (gh: AsyncGh, signal: AbortSignal) => gh.api('repos/{owner}/{repo}', { signal }),
      (gh: AsyncGh, signal: AbortSignal) => gh.try.prActivity(7, { signal }),
    ]) {
      const stop = new AbortController()
      const runs: string[][] = []
      const runner: AsyncCommandRunner = {
        async run(argv) {
          runs.push([...argv])
          stop.abort()
          return CLONE
        },
      }
      expect(await call(new AsyncGh('/clone', { runner }), stop.signal)).toMatchObject({
        ok: false,
      })
      expect(runs).toEqual([LOOKUP])
    }
  })
})
