/**
 * Tests for `ForgejoCodeHost` (`../src/forgejo.ts`): the mapping from Forgejo's REST
 * JSON to `CodeHostPr`, and the `curl -w` response format the adapter depends on.
 * All calls go through a fake `CommandRunner`, so nothing touches the network.
 */

import { FailureError, unwrap } from '@osdlc/result'
import { describe, expect, test } from 'vitest'

import { ForgejoCodeHost, forgejoPrFrom, parseCurlResponse } from '../src/forgejo.ts'
import type { CodeHostFailure } from '../src/failure.ts'
import { CodeHostUnsupported, CommentNotFoundError } from '../src/types.ts'
import type { CommandResult, CommandRunner } from '@osdlc/command-seam'

function curlOk(status: number, body: unknown): CommandResult {
  return { exitCode: 0, stdout: `${JSON.stringify(body)}\nHTTPSTATUS:${status}`, stderr: '' }
}

function curlFail(): CommandResult {
  return { exitCode: 1, stdout: '', stderr: 'curl: could not resolve host' }
}

describe('parseCurlResponse', () => {
  test('splits the body from the trailing status marker', () => {
    expect(parseCurlResponse('{"a":1}\nHTTPSTATUS:200')).toEqual({ status: 200, body: '{"a":1}' })
  })

  test('tolerates a body containing literal newlines', () => {
    expect(parseCurlResponse('line1\nline2\nHTTPSTATUS:404')).toEqual({
      status: 404,
      body: 'line1\nline2',
    })
  })

  test('null when the marker is missing', () => {
    expect(parseCurlResponse('no marker here')).toBeNull()
  })
})

/** The combined status endpoint, with or without its query. */
const STATUS_URL = /\/commits\/[^/?]+\/status(\?|$)/

/** A PR's review listing, with or without its query. */
const REVIEWS_URL = /\/pulls\/\d+\/reviews(\?|$)/

const BASE_PR = {
  number: 42,
  html_url: 'https://git.example.com/o/r/pulls/42',
  title: 't',
  state: 'open',
  merged: false,
  draft: false,
  user: { login: 'author-one' },
  base: { ref: 'main' },
  head: { ref: 'task/x', sha: 'sha1' },
  mergeable: true,
}

/**
 * Answers `getPr`'s GET calls by URL shape. `opts.reviewComments` answers every
 * review's inline-comments call with the same list. That is enough here, since
 * no test gives a PR more than one review with inline comments.
 */
function fakeGh(opts: {
  pr?: Record<string, unknown> | null
  list?: Record<string, unknown>[] | null
  comments?: Record<string, unknown>[]
  reviews?: Record<string, unknown>[]
  reviewComments?: Record<string, unknown>[]
  statuses?: Record<string, unknown>[]
}): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = []
  return {
    calls,
    runner: {
      run(argv) {
        calls.push([...argv])
        const url = argv[argv.length - 1]!
        if (/\/pulls\/\d+$/.test(url)) {
          return opts.pr === undefined || opts.pr === null ? curlFail() : curlOk(200, opts.pr)
        }
        if (/\/pulls\?/.test(url) || /\/pulls$/.test(url)) {
          return opts.list === undefined || opts.list === null ? curlFail() : curlOk(200, opts.list)
        }
        if (/\/issues\/\d+\/comments$/.test(url)) return curlOk(200, opts.comments ?? [])
        if (/\/reviews\/\d+\/comments$/.test(url)) return curlOk(200, opts.reviewComments ?? [])
        if (REVIEWS_URL.test(url)) {
          // As Forgejo: 30 rows a page unless asked for more, and 50 at most.
          const params = new URL(url).searchParams
          const page = Number(params.get('page') ?? '1')
          const limit = Math.min(Number(params.get('limit') ?? '30'), 50)
          return curlOk(200, (opts.reviews ?? []).slice((page - 1) * limit, page * limit))
        }
        if (STATUS_URL.test(url)) {
          // Page 1 holds every status; the page after it is empty.
          const page = Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? '1')
          return curlOk(200, { statuses: page === 1 ? (opts.statuses ?? []) : [] })
        }
        return curlOk(200, {})
      },
    },
  }
}

function codeHost(runner: CommandRunner): ForgejoCodeHost {
  return new ForgejoCodeHost({
    runner,
    cwd: '/repo',
    host: 'git.example.com',
    owner: 'o',
    repo: 'r',
    token: 'tok',
  })
}

describe('ForgejoCodeHost request transport', () => {
  test('the token rides stdin (a curl -K config), never argv', () => {
    const seen: { argv: string[]; input: string | undefined }[] = []
    const runner: CommandRunner = {
      run(argv, opts) {
        seen.push({ argv: [...argv], input: opts.input })
        return fakeGh({ pr: BASE_PR }).runner.run(argv, opts)
      },
    }
    unwrap(codeHost(runner).getPr(42, { since: null }))
    expect(seen.length).toBeGreaterThan(0)
    for (const call of seen) {
      // Not in argv: a value there shows in `ps` and `/proc/<pid>/cmdline` for
      // the life of the process, where any other process can read it.
      expect(call.argv.join(' ')).not.toContain('tok')
      expect(call.argv).toContain('-K')
      expect(call.input).toContain('Authorization: token tok')
    }
  })

  test('the token is quoted for the curl config, and a newline in it cannot add an option', () => {
    const inputs: (string | undefined)[] = []
    const runner: CommandRunner = {
      run(_argv, opts) {
        inputs.push(opts.input)
        return curlOk(200, [])
      },
    }
    const withToken = (token: string): ForgejoCodeHost =>
      new ForgejoCodeHost({
        runner,
        cwd: '/repo',
        host: 'git.example.com',
        owner: 'o',
        repo: 'r',
        token,
      })
    unwrap(withToken('a"b\\c').listComments(1))
    expect(inputs[0]).toBe('header = "Authorization: token a\\"b\\\\c"\n')
    unwrap(withToken('tok\r\nurl = http://x').listComments(1))
    expect(inputs[1]).toBe('header = "Authorization: token tokurl = http://x"\n')
  })

  test('-q is the first argument, so a local ~/.curlrc cannot inject headers or a proxy', () => {
    const runner = fakeGh({ pr: BASE_PR }).runner
    let firstArgv: string[] | undefined
    const spying: CommandRunner = {
      run(argv, opts) {
        firstArgv = argv
        return runner.run(argv, opts)
      },
    }
    unwrap(codeHost(spying).getPr(42, { since: null }))
    expect(firstArgv?.[0]).toBe('-q')
  })
})

describe('ForgejoCodeHost.getPr', () => {
  test('maps a settled PR, folding review comments into activity', () => {
    const { runner, calls } = fakeGh({
      pr: BASE_PR,
      reviews: [
        { id: 9, user: { login: 'reviewer' }, state: 'APPROVED', submitted_at: '2026-01-01' },
      ],
      reviewComments: [
        {
          id: 5,
          pull_request_review_id: 9,
          path: 'a.ts',
          position: 3,
          original_position: 0,
          body: 'nit',
          user: { login: 'reviewer' },
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      ],
    })
    const pr = unwrap(codeHost(runner).getPr(42, { since: null }))

    expect(pr).not.toBeNull()
    expect(pr!.number).toBe(42)
    expect(pr!.state).toBe('open')
    expect(pr!.mergeable).toBe('mergeable')
    expect(pr!.headRef).toBe('task/x')
    expect(pr!.headSha).toBe('sha1')
    expect(pr!.reviewDecision).toBe('approved')
    const reviewComment = pr!.activity.find((a) => a.kind === 'review-comment')
    expect(reviewComment).toMatchObject({
      id: '5',
      kind: 'review-comment',
      at: '2026-01-01T00:00:00Z',
      editedAt: null,
      location: { file: 'a.ts', line: 3, threadId: '5' },
    })
    expect(calls.some((c) => c[c.length - 1]!.endsWith('/pulls/42'))).toBe(true)
    expect(calls.some((c) => /\/reviews\/9\/comments$/.test(c[c.length - 1]!))).toBe(true)
  })

  test('mergeable: true/false/absent map to mergeable/conflicting/unknown', () => {
    expect(
      unwrap(
        codeHost(fakeGh({ pr: { ...BASE_PR, mergeable: true } }).runner).getPr(42, { since: null }),
      )!.mergeable,
    ).toBe('mergeable')
    expect(
      unwrap(
        codeHost(fakeGh({ pr: { ...BASE_PR, mergeable: false } }).runner).getPr(42, {
          since: null,
        }),
      )!.mergeable,
    ).toBe('conflicting')
    const { mergeable: _drop, ...noMergeable } = BASE_PR
    expect(
      unwrap(codeHost(fakeGh({ pr: noMergeable }).runner).getPr(42, { since: null }))!.mergeable,
    ).toBe('unknown')
  })

  test('a draft PR reports mergeable: unknown even when Forgejo says mergeable: false', () => {
    // Forgejo's `mergeable` is `false` for any PR that cannot be merged yet,
    // drafts included. For a draft that is not a conflict.
    expect(
      unwrap(
        codeHost(fakeGh({ pr: { ...BASE_PR, draft: true, mergeable: false } }).runner).getPr(42, {
          since: null,
        }),
      )!.mergeable,
    ).toBe('unknown')
  })

  test('reviewDecision: latest review per user wins, REQUEST_CHANGES beats APPROVED', () => {
    const { runner } = fakeGh({
      pr: BASE_PR,
      reviews: [
        { id: 1, user: { login: 'a' }, state: 'APPROVED', submitted_at: '2026-01-01' },
        { id: 2, user: { login: 'a' }, state: 'REQUEST_CHANGES', submitted_at: '2026-01-02' },
      ],
    })
    expect(unwrap(codeHost(runner).getPr(42, { since: null }))!.reviewDecision).toBe(
      'changes_requested',
    )
  })

  test('reviewDecision: no reviews at all is null, not review_required', () => {
    const { runner } = fakeGh({ pr: BASE_PR, reviews: [] })
    expect(unwrap(codeHost(runner).getPr(42, { since: null }))!.reviewDecision).toBeNull()
  })

  test('reviewDecision: a review with no APPROVED/REQUEST_CHANGES is review_required', () => {
    const { runner } = fakeGh({
      pr: BASE_PR,
      reviews: [{ id: 1, user: { login: 'a' }, state: 'COMMENT', submitted_at: '2026-01-01' }],
    })
    expect(unwrap(codeHost(runner).getPr(42, { since: null }))!.reviewDecision).toBe(
      'review_required',
    )
  })

  test('reviewDecision: a dismissed or stale review never counts, even as the latest', () => {
    const { runner } = fakeGh({
      pr: BASE_PR,
      reviews: [
        { id: 1, user: { login: 'a' }, state: 'APPROVED', submitted_at: '2026-01-01' },
        {
          id: 2,
          user: { login: 'a' },
          state: 'REQUEST_CHANGES',
          submitted_at: '2026-01-02',
          dismissed: true,
        },
        {
          id: 3,
          user: { login: 'b' },
          state: 'APPROVED',
          submitted_at: '2026-01-03',
          stale: true,
        },
      ],
    })
    // `a`'s later REQUEST_CHANGES was dismissed, so it is skipped and `a`'s
    // earlier APPROVED counts. `b`'s only review is stale, so it is skipped.
    // The result is one APPROVED and no REQUEST_CHANGES.
    expect(unwrap(codeHost(runner).getPr(42, { since: null }))!.reviewDecision).toBe('approved')
  })

  /** One review as Forgejo lists it. */
  const review = (
    id: number,
    login: string,
    state: string,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    id,
    user: { login },
    state,
    body: '',
    dismissed: false,
    stale: false,
    submitted_at: new Date(Date.UTC(2026, 0, 1, 0, id)).toISOString(),
    ...extra,
  })
  const decisionOf = (reviews: Record<string, unknown>[]) =>
    unwrap(codeHost(fakeGh({ pr: BASE_PR, reviews }).runner).getPr(42, { since: null }))!
      .reviewDecision

  test('reviewDecision: every page of reviews is read, so the newest verdict counts', () => {
    const reviews = Array.from({ length: 60 }, (_, i) =>
      review(i + 1, `r${i + 1}`, i === 59 ? 'REQUEST_CHANGES' : 'APPROVED'),
    )
    const { runner, calls } = fakeGh({ pr: BASE_PR, reviews })
    const pr = unwrap(codeHost(runner).getPr(42, { since: null }))!
    expect(pr.reviewDecision).toBe('changes_requested')
    expect(pr.activity.filter((a) => a.kind === 'review')).toHaveLength(60)
    const queries = calls.map((c) => new URL(c.at(-1)!)).filter((u) => REVIEWS_URL.test(u.href))
    expect(queries.map((u) => u.search)).toEqual([
      '?page=1&limit=50',
      '?page=2&limit=50',
      '?page=3&limit=50',
    ])
  })

  test('reviewDecision: a comment after a verdict leaves the verdict standing', () => {
    // Alone, a comment asks for a verdict; the token user's own unsent review does not.
    expect(decisionOf([review(1, 'a', 'COMMENT')])).toBe('review_required')
    expect(decisionOf([review(1, 'me', 'PENDING')])).toBeNull()
    for (const state of ['COMMENT', 'PENDING', 'SOMETHING_NEW', '']) {
      expect(
        decisionOf([
          review(1, 'a', 'REQUEST_CHANGES'),
          review(2, 'b', 'APPROVED'),
          review(3, 'a', state),
        ]),
      ).toBe('changes_requested')
      expect(decisionOf([review(1, 'a', 'APPROVED'), review(2, 'a', state)])).toBe('approved')
    }
  })

  test('reviewDecision: a review request after a verdict asks for a new one', () => {
    expect(decisionOf([review(1, 'a', 'REQUEST_CHANGES'), review(2, 'a', 'REQUEST_REVIEW')])).toBe(
      'review_required',
    )
    // Another reviewer's verdict still counts, and a new push marks the request stale too.
    expect(
      decisionOf([
        review(1, 'a', 'APPROVED', { stale: true }),
        review(2, 'a', 'REQUEST_REVIEW', { stale: true }),
        review(3, 'b', 'APPROVED'),
      ]),
    ).toBe('approved')
  })

  test('reviewDecision: a stale request for changes still stands, a stale approval does not', () => {
    expect(
      decisionOf([review(1, 'a', 'REQUEST_CHANGES', { stale: true }), review(2, 'b', 'APPROVED')]),
    ).toBe('changes_requested')
    expect(decisionOf([review(1, 'a', 'APPROVED', { stale: true })])).toBeNull()
    // The reviewer's later approval replaced the request, stale or not.
    expect(
      decisionOf([
        review(1, 'a', 'REQUEST_CHANGES', { stale: true }),
        review(2, 'a', 'APPROVED', { stale: true }),
      ]),
    ).toBeNull()
  })

  test('reviewDecision: a request to a team, which has no user, is an open request', () => {
    const team = review(1, '', 'REQUEST_REVIEW', { user: null, team: { name: 'core' } })
    expect(decisionOf([team])).toBe('review_required')
    expect(decisionOf([team, review(2, 'a', 'APPROVED')])).toBe('approved')
  })

  test('reviewDecision: the latest verdict is read by time, not by the text of the time', () => {
    // The second is 40 minutes later, after the clocks went back.
    expect(
      decisionOf([
        review(1, 'a', 'REQUEST_CHANGES', { submitted_at: '2026-10-25T02:30:00+02:00' }),
        review(2, 'a', 'APPROVED', { submitted_at: '2026-10-25T02:10:00+01:00' }),
      ]),
    ).toBe('approved')
  })

  test('reviewDecision: reviews by deleted accounts, all named Ghost, are not one reviewer', () => {
    expect(
      decisionOf([review(1, 'Ghost', 'REQUEST_CHANGES'), review(2, 'Ghost', 'APPROVED')]),
    ).toBe('changes_requested')
  })

  test('reviews: short pages from a server with a lower MAX_RESPONSE_ITEMS are all read', () => {
    const { runner: base } = fakeGh({ pr: BASE_PR })
    const rows = Array.from({ length: 25 }, (_, i) =>
      review(i + 1, `r${i + 1}`, i === 24 ? 'REQUEST_CHANGES' : 'APPROVED'),
    )
    const runner: CommandRunner = {
      run(argv, opts) {
        const url = argv.at(-1)!
        if (!REVIEWS_URL.test(url)) return base.run(argv, opts)
        const page = Number(new URL(url).searchParams.get('page'))
        return curlOk(200, rows.slice((page - 1) * 10, page * 10))
      },
    }
    const pr = unwrap(codeHost(runner).getPr(42, { since: null }))!
    expect(pr.reviewDecision).toBe('changes_requested')
    expect(pr.activity).toHaveLength(25)
  })

  test('reviews: a server that ignores page stops after one repeated page', () => {
    const { runner: base } = fakeGh({ pr: BASE_PR })
    let reads = 0
    const runner: CommandRunner = {
      run(argv, opts) {
        if (!REVIEWS_URL.test(argv.at(-1)!)) return base.run(argv, opts)
        reads++
        return curlOk(200, [review(1, 'a', 'APPROVED')])
      },
    }
    const pr = unwrap(codeHost(runner).getPr(42, { since: null }))!
    expect(pr.activity).toHaveLength(1)
    expect(reads).toBe(2)
  })

  test('activity holds submitted reviews only, and a request costs no inline-comment call', () => {
    const { runner, calls } = fakeGh({
      pr: BASE_PR,
      reviews: [
        review(1, 'a', 'REQUEST_REVIEW'),
        review(2, 'me', 'PENDING'),
        review(3, 'b', 'COMMENT', { body: 'hm' }),
      ],
    })
    const pr = unwrap(codeHost(runner).getPr(42, { since: null }))!
    expect(pr.activity.map((a) => a.id)).toEqual(['3'])
    expect(calls.map((c) => c.at(-1)!).filter((u) => /\/reviews\/\d+\/comments$/.test(u))).toEqual([
      'https://git.example.com/api/v1/repos/o/r/pulls/42/reviews/3/comments',
    ])
  })

  test('an inline comment has the line Forgejo names, and replies share a thread', () => {
    const inline = (id: number, extra: Record<string, unknown>) => ({
      id,
      pull_request_review_id: 9,
      path: 'a.ts',
      position: 0,
      original_position: 0,
      body: 'x',
      user: { login: 'a' },
      ...extra,
    })
    const { activity } = forgejoPrFrom(
      BASE_PR,
      [],
      [],
      [
        inline(5, { position: 3 }),
        inline(6, { position: 3 }),
        // A comment on a removed line: only the old file has it.
        inline(7, { original_position: 3 }),
        inline(8, { position: 3, path: 'b.ts' }),
        inline(10, { position: 3, pull_request_review_id: 11 }),
        // No line: nothing shows that these two belong together.
        inline(12, {}),
        inline(13, {}),
      ],
      [],
    )
    expect(activity.map((a) => a.location)).toEqual([
      { file: 'a.ts', line: 3, threadId: '5' },
      { file: 'a.ts', line: 3, threadId: '5' },
      { file: 'a.ts', line: 3, threadId: '7' },
      { file: 'b.ts', line: 3, threadId: '8' },
      { file: 'a.ts', line: 3, threadId: '10' },
      { file: 'a.ts', threadId: '12' },
      { file: 'a.ts', threadId: '13' },
    ])
  })

  test('an edited comment has editedAt; an unedited one, or one with no updated_at, has none', () => {
    const comment = (id: number, updated_at?: string) => ({
      id,
      body: 'b',
      created_at: '2026-01-01T00:00:00Z',
      updated_at,
    })
    const { activity } = forgejoPrFrom(
      BASE_PR,
      [comment(1, '2026-01-02T00:00:00Z'), comment(2, '2026-01-01T00:00:00Z'), comment(3)],
      [],
      [],
      [],
    )
    expect(activity.map((a) => a.editedAt)).toEqual(['2026-01-02T00:00:00Z', null, null])
  })

  test('a PR Forgejo could not load (200 with null) is unreadable, not a throw', () => {
    const { runner: base } = fakeGh({ pr: BASE_PR })
    for (const body of [null, 'x']) {
      const runner: CommandRunner = {
        run: (argv, opts) =>
          argv.at(-1)!.endsWith('/pulls/42') ? curlOk(200, body) : base.run(argv, opts),
      }
      expect(codeHost(runner).getPr(42, { since: null })).toMatchObject({
        ok: false,
        error: { kind: 'unreadable', host: 'forgejo' },
      })
    }
  })

  test('checks rollup: any failure/error wins, else pending, else none/success', () => {
    const failing = fakeGh({
      pr: BASE_PR,
      statuses: [
        { status: 'success', context: 'a' },
        { status: 'failure', context: 'b', target_url: 'https://x/b' },
      ],
    }).runner
    const r1 = unwrap(codeHost(failing).getPr(42, { since: null }))!
    expect(r1.checks.rollup).toBe('failure')
    expect(r1.checks.failing).toEqual(['b'])
    expect(r1.checks.failingUrls).toEqual([{ name: 'b', url: 'https://x/b' }])

    const pending = fakeGh({ pr: BASE_PR, statuses: [{ status: 'pending', context: 'a' }] }).runner
    expect(unwrap(codeHost(pending).getPr(42, { since: null }))!.checks.rollup).toBe('pending')

    const none = fakeGh({ pr: BASE_PR, statuses: [] }).runner
    expect(unwrap(codeHost(none).getPr(42, { since: null }))!.checks.rollup).toBe('none')

    const success = fakeGh({ pr: BASE_PR, statuses: [{ status: 'success', context: 'a' }] }).runner
    expect(unwrap(codeHost(success).getPr(42, { since: null }))!.checks.rollup).toBe('success')
  })

  /** A runner for `getPr` whose combined status answers page N with `pages[N - 1]`. */
  function statusPages(pages: readonly unknown[]): { runner: CommandRunner; queries: string[] } {
    const queries: string[] = []
    const base = fakeGh({ pr: BASE_PR }).runner
    return {
      queries,
      runner: {
        run(argv, opts) {
          const url = argv[argv.length - 1]!
          if (!STATUS_URL.test(url)) return base.run(argv, opts)
          const query = url.slice(url.indexOf('?'))
          queries.push(query)
          const page = Number(/[?&]page=(\d+)/.exec(query)?.[1])
          return curlOk(200, pages[page - 1] ?? { statuses: [] })
        },
      },
    }
  }
  const checksOf = (runner: CommandRunner) =>
    unwrap(codeHost(runner).getPr(42, { since: null }))!.checks

  test('a status read in the shape Forgejo sends: each state in status, the rollup in state', () => {
    // A real `commits/{ref}/status` answer: the outer `state` is the combined
    // rollup; each entry is a `CommitStatus`, whose state is `status`.
    const combined = {
      state: 'failure',
      sha: 'sha1',
      total_count: 2,
      statuses: [
        { id: 1, status: 'success', context: 'build', target_url: 'https://ci/1' },
        { id: 2, status: 'failure', context: 'test', target_url: 'https://ci/2' },
      ],
    }
    expect(checksOf(statusPages([combined]).runner)).toEqual({
      rollup: 'failure',
      failing: ['test'],
      failingUrls: [{ name: 'test', url: 'https://ci/2' }],
      blocked: [],
    })
  })

  test('success, warning and skipped pass; failure and error fail', () => {
    for (const status of ['success', 'warning', 'skipped']) {
      const { runner } = fakeGh({ pr: BASE_PR, statuses: [{ status, context: 'a' }] })
      expect(checksOf(runner).rollup).toBe('success')
    }
    for (const status of ['failure', 'error']) {
      const { runner } = fakeGh({ pr: BASE_PR, statuses: [{ status, context: 'a' }] })
      expect(checksOf(runner)).toMatchObject({ rollup: 'failure', failing: ['a'] })
    }
  })

  test('an empty, unknown, missing or state-only value is pending, never a pass', () => {
    for (const entry of [
      { status: '', context: 'a' },
      { status: 'running', context: 'a' },
      { status: 'FAILURE', context: 'a' },
      { status: null, context: 'a' },
      { context: 'a' },
      // `state` is the combined answer's name, never a `CommitStatus` field.
      { state: 'failure', context: 'a' },
      { state: 'success', context: 'a' },
      { status: '', state: 'failure', context: 'a' },
    ]) {
      const { runner } = fakeGh({ pr: BASE_PR, statuses: [entry] })
      expect(checksOf(runner), JSON.stringify(entry)).toEqual({
        rollup: 'pending',
        failing: [],
        failingUrls: [],
        blocked: [],
      })
    }
  })

  test('every page is read: a failing status on page 2 fails the rollup', () => {
    const passing = Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      status: 'success',
      context: `job-${i + 1}`,
    }))
    const { runner, queries } = statusPages([
      { state: 'success', total_count: 51, statuses: passing },
      {
        state: 'failure',
        total_count: 51,
        statuses: [{ id: 51, status: 'failure', context: 'lint' }],
      },
      { state: '', statuses: [] },
    ])
    expect(checksOf(runner)).toMatchObject({ rollup: 'failure', failing: ['lint'] })
    expect(queries).toEqual(['?page=1&limit=50', '?page=2&limit=50', '?page=3&limit=50'])
  })

  test('a page past the end answering statuses: null (Forgejo 7 to 16) ends the read', () => {
    const { runner, queries } = statusPages([
      { state: 'pending', statuses: [{ id: 1, status: 'pending', context: 'a' }] },
      { state: '', statuses: null },
    ])
    expect(checksOf(runner).rollup).toBe('pending')
    expect(queries).toHaveLength(2)
    // No statuses at all: Forgejo 7 to 16 answer `{}` for page 1.
    const empty = statusPages([{}])
    expect(checksOf(empty.runner).rollup).toBe('none')
    expect(empty.queries).toHaveLength(1)
  })

  test('a status repeated on the next page is read once, and a page of repeats ends the read', () => {
    const one = { id: 7, status: 'success', context: 'a' }
    // A server that ignores `page` answers page 1 again and again.
    const { runner, queries } = statusPages([
      { statuses: [one] },
      { statuses: [one] },
      { statuses: [one] },
    ])
    expect(checksOf(runner)).toMatchObject({ rollup: 'success' })
    expect(queries).toHaveLength(2)
    // The same context with two ids (a new status between two pages) counts
    // twice: the failing one fails the rollup.
    const moved = statusPages([
      { statuses: [{ id: 9, status: 'success', context: 'a' }] },
      { statuses: [{ id: 3, status: 'failure', context: 'a' }] },
    ])
    expect(checksOf(moved.runner)).toMatchObject({ rollup: 'failure', failing: ['a'] })
  })

  test('a status page that is not an object with a list is unreadable', () => {
    for (const page of [[], 'x', { statuses: 'x' }, { statuses: [null] }, { statuses: ['x'] }]) {
      expect(codeHost(statusPages([page]).runner).getPr(42, { since: null })).toMatchObject({
        ok: false,
        error: { kind: 'unreadable', host: 'forgejo' },
      })
    }
  })

  test('a failed pr fetch is a failure, not an absent PR', () => {
    const { runner } = fakeGh({ pr: null })
    expect(codeHost(runner).getPr(42, { since: null })).toMatchObject({
      ok: false,
      error: { host: 'forgejo' },
    })
  })

  test('a 404 for the PR number is the answer "no such PR"', () => {
    expect(codeHost({ run: () => curlOk(404, {}) }).getPr(42, { since: null })).toEqual({
      ok: true,
      value: null,
    })
  })

  test.each([
    ['comments', /\/issues\/\d+\/comments$/],
    ['reviews', REVIEWS_URL],
    ['review comments', /\/reviews\/\d+\/comments$/],
    ['combined status', STATUS_URL],
  ])(
    'a failing %s call is the getPr failure, never an empty list or "no checks"',
    (_n, failing) => {
      // The PR fetch and every other endpoint succeed; one enrichment call fails.
      const { runner: base } = fakeGh({
        pr: BASE_PR,
        reviews: [{ id: 9, user: { login: 'a' }, state: 'COMMENT', submitted_at: '2026-01-01' }],
        statuses: [{ status: 'failure', context: 'ci' }],
      })
      const mixed: CommandRunner = {
        run(argv, opts) {
          const url = argv[argv.length - 1]!
          return failing.test(url) ? curlOk(401, {}) : base.run(argv, opts)
        },
      }
      const r = codeHost(mixed).getPr(42, { since: null })
      expect(r.ok).toBe(false)
      expect(!r.ok && r.error).toMatchObject({ kind: 'not-authenticated', host: 'forgejo' })
    },
  )
})

describe('ForgejoCodeHost.listPrs / prForBranch', () => {
  test('maps the cheap listing fields, including isDraft and updatedAt', () => {
    const { runner } = fakeGh({
      list: [
        {
          number: 1,
          head: { ref: 'a' },
          user: { login: 'x' },
          labels: [{ name: 'l1' }],
          draft: true,
          updated_at: '2026-01-02T03:04:05Z',
        },
        { number: 2, head: { ref: 'b' }, user: null, labels: [], draft: false },
      ],
    })
    expect(unwrap(codeHost(runner).listPrs({ state: 'open' }))).toEqual([
      {
        number: 1,
        headRef: 'a',
        author: { login: 'x', isBot: false },
        labels: ['l1'],
        isDraft: true,
        updatedAt: '2026-01-02T03:04:05Z',
      },
      { number: 2, headRef: 'b', author: null, labels: [], isDraft: false, updatedAt: null },
    ])
  })

  test('null when the list call fails', () => {
    const { runner } = fakeGh({ list: null })
    expect(codeHost(runner).listPrs({}).ok).toBe(false)
  })

  test('prForBranch resolves the exact-match PR', () => {
    const { runner } = fakeGh({
      list: [{ number: 7, head: { ref: 'task/x' }, user: null, labels: [] }],
    })
    expect(unwrap(codeHost(runner).prForBranch('task/x'))).toBe(7)
  })

  test('prForBranch reads past the first page of open PRs', () => {
    const { runner, calls } = pagedPulls(
      Array.from({ length: 60 }, (_, i) => ({ number: i + 1, head: { ref: `b${i + 1}` } })),
    )
    expect(unwrap(codeHost(runner).prForBranch('b55'))).toBe(55)
    // The short second page does not end the listing; the empty third one does.
    expect(calls.map((u) => new URL(u).searchParams.get('page'))).toEqual(['1', '2', '3'])
  })

  test("prForBranch takes this repository's PR over a fork's with the same branch name", () => {
    const from = (number: number, full_name: string) => ({
      number,
      base: { ref: 'main', repo: { full_name: 'o/r' } },
      head: { ref: 'patch-1', repo: { full_name } },
    })
    const both = fakeGh({ list: [from(9, 'me/r'), from(7, 'o/r')] })
    expect(unwrap(codeHost(both.runner).prForBranch('patch-1'))).toBe(7)
    // A deleted fork has no repo. It reads as a fork.
    const deleted = { number: 8, base: { ref: 'main' }, head: { ref: 'patch-1', repo: null } }
    const gone = fakeGh({ list: [deleted, from(7, 'o/r')] })
    expect(unwrap(codeHost(gone.runner).prForBranch('patch-1'))).toBe(7)
    const forkOnly = fakeGh({ list: [from(9, 'me/r')] })
    expect(unwrap(codeHost(forkOnly.runner).prForBranch('patch-1'))).toBe(9)
  })

  test('a row Forgejo could not load (null) makes the listing unreadable, not a throw', () => {
    const runner: CommandRunner = { run: () => curlOk(200, [null, { number: 1 }]) }
    for (const r of [
      codeHost(runner).listPrs({}),
      codeHost(runner).listPrDetails({}),
      codeHost(runner).prForBranch('b'),
      codeHost(runner).listComments(1),
    ]) {
      expect(r).toMatchObject({
        ok: false,
        error: {
          kind: 'unreadable',
          host: 'forgejo',
          detail: expect.stringContaining('could not load') as string,
        },
      })
    }
  })

  test('the author filter ignores case, as a login does', () => {
    const { runner } = pagedPulls([{ number: 1, user: { login: 'Bot' } }])
    expect(unwrap(codeHost(runner).listPrs({ author: 'bOT' })).map((p) => p.number)).toEqual([1])
  })

  test('author filters before the limit, so older PRs by the author still count', () => {
    const rows = [
      ...Array.from({ length: 50 }, (_, i) => ({ number: i + 1, user: { login: 'other' } })),
      { number: 51, user: { login: 'bot' } },
      { number: 52, user: { login: 'other' } },
      { number: 53, user: { login: 'bot' } },
    ]
    const { runner } = pagedPulls(rows)
    const host = codeHost(runner)
    expect(unwrap(host.listPrs({ author: 'bot' })).map((p) => p.number)).toEqual([51, 53])
    expect(unwrap(host.listPrs({ author: 'bot', limit: 1 })).map((p) => p.number)).toEqual([51])
    expect(unwrap(host.listPrDetails({ author: 'bot', limit: 10 })).map((p) => p.number)).toEqual([
      51, 53,
    ])
  })

  test('without an author, a limit stops paging once enough rows are in', () => {
    const { runner, calls } = pagedPulls(Array.from({ length: 120 }, (_, i) => ({ number: i + 1 })))
    expect(unwrap(codeHost(runner).listPrs({ limit: 70 }))).toHaveLength(70)
    expect(calls.map((u) => new URL(u).searchParams.get('page'))).toEqual(['1', '2'])
  })

  test('a server whose MAX_RESPONSE_ITEMS is below the page size still lists every PR', () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({
      number: i + 1,
      head: { ref: `b${i + 1}` },
      user: { login: i % 2 === 0 ? 'bot' : 'other' },
    }))
    const { runner, calls } = pagedPulls(rows, { maxItems: 10 })
    const host = codeHost(runner)
    expect(unwrap(host.listPrs({})).map((p) => p.number)).toEqual(rows.map((r) => r.number))
    expect(calls.map((u) => new URL(u).searchParams.get('page'))).toEqual(['1', '2', '3', '4'])
    expect(unwrap(host.prForBranch('b25'))).toBe(25)
    // The author filter still runs before the cap, across the short pages.
    expect(unwrap(host.listPrs({ author: 'bot', limit: 8 })).map((p) => p.number)).toEqual([
      1, 3, 5, 7, 9, 11, 13, 15,
    ])
    expect(unwrap(host.listPrs({ limit: 15 }))).toHaveLength(15)
  })

  test('a server that ignores page stops after one repeated page, with no duplicates', () => {
    const { runner, calls } = fakeGh({
      list: [
        { number: 1, head: { ref: 'a' } },
        { number: 2, head: { ref: 'b' } },
      ],
    })
    expect(unwrap(codeHost(runner).listPrs({})).map((p) => p.number)).toEqual([1, 2])
    expect(calls).toHaveLength(2)
  })
})

/**
 * A `pulls` listing that honours `page` and `limit` the way Forgejo does, over
 * `rows`. `maxItems` stands for the server's `MAX_RESPONSE_ITEMS`: a larger
 * `limit` is cut down to it. Any other GET (a PR's reviews) answers `[]`.
 * `calls` holds each listing URL.
 */
function pagedPulls(
  rows: Record<string, unknown>[],
  opts: { maxItems?: number } = {},
): { runner: CommandRunner; calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    runner: {
      run(argv) {
        const url = argv[argv.length - 1]!
        if (!/\/pulls\?/.test(url)) return curlOk(200, [])
        calls.push(url)
        const params = new URL(url).searchParams
        const page = Number(params.get('page') ?? '1')
        const limit = Math.min(Number(params.get('limit') ?? '30'), opts.maxItems ?? Infinity)
        return curlOk(200, rows.slice((page - 1) * limit, page * limit))
      },
    },
  }
}

describe('ForgejoCodeHost.listPrDetails', () => {
  test('maps the survey fields, counts reviews and flags a fork head', () => {
    const { runner, calls } = fakeGh({
      list: [
        {
          number: 3,
          title: 'T',
          html_url: 'https://git.example.com/o/r/pulls/3',
          base: { ref: 'main' },
          head: { ref: 'feat', sha: 'abc', repo: { full_name: 'fork/r' } },
          labels: [{ name: 'keep' }],
          draft: false,
        },
      ],
      reviews: [{ id: 1 }, { id: 2 }],
    })
    expect(unwrap(codeHost(runner).listPrDetails({ limit: 5 }))).toEqual([
      {
        number: 3,
        title: 'T',
        url: 'https://git.example.com/o/r/pulls/3',
        baseRef: 'main',
        headRef: 'feat',
        headSha: 'abc',
        isDraft: false,
        labels: ['keep'],
        reviewCount: 2,
        isCrossRepository: true,
      },
    ])
    expect(calls.some((c) => c[c.length - 1]!.includes('/repos/o/r/pulls/3/reviews?'))).toBe(true)
  })

  test('reviewCount counts submitted reviews on every page, not requests or a pending review', () => {
    const { runner } = fakeGh({
      list: [{ number: 3, head: { ref: 'f' }, base: { ref: 'main' } }],
      reviews: [
        { id: 1, state: 'REQUEST_REVIEW' },
        { id: 2, state: 'PENDING' },
        ...Array.from({ length: 55 }, (_, i) => ({ id: i + 3, state: 'COMMENT' })),
      ],
    })
    expect(unwrap(codeHost(runner).listPrDetails({}))[0]!.reviewCount).toBe(55)
  })

  test('a failed reviews request fails the listing instead of counting zero', () => {
    const runner: CommandRunner = {
      run(argv) {
        const url = argv[argv.length - 1]!
        if (REVIEWS_URL.test(url)) return curlFail()
        return curlOk(200, [{ number: 3, head: { ref: 'f' }, base: { ref: 'main' } }])
      },
    }
    expect(codeHost(runner).listPrDetails({}).ok).toBe(false)
  })

  test('limit is sent to the server, capped at a page, and the fork check ignores case', () => {
    const { runner, calls } = fakeGh({
      list: [{ number: 1, head: { ref: 'f', repo: { full_name: 'O/R' } }, base: { ref: 'm' } }],
    })
    const rows = codeHost(runner).listPrDetails({ limit: 100 })
    expect(unwrap(rows)[0]!.isCrossRepository).toBe(false)
    expect(calls[0]![calls[0]!.length - 1]).toContain('page=1&limit=50')
    const before = calls.length
    codeHost(runner).listPrDetails({ limit: 5 })
    expect(calls[before]![calls[before]!.length - 1]).toContain('page=1&limit=5')
  })

  test('an unknown head repo reads as cross-repository, as getPr reads it as a fork', () => {
    const { runner } = fakeGh({
      list: [{ number: 1, head: { ref: 'f', repo: null }, base: { ref: 'm' } }],
    })
    expect(unwrap(codeHost(runner).listPrDetails({}))[0]!.isCrossRepository).toBe(true)
  })

  test('repo scopes the listing to another repository', () => {
    const { runner, calls } = fakeGh({ list: [] })
    expect(unwrap(codeHost(runner).listPrDetails({ repo: 'a/b' }))).toEqual([])
    expect(calls[0]![calls[0]!.length - 1]).toContain('/repos/a/b/pulls?')
  })

  test('null when the list call fails', () => {
    const { runner } = fakeGh({ list: null })
    expect(codeHost(runner).listPrDetails({}).ok).toBe(false)
  })
})

describe('ForgejoCodeHost.parsePrUrl', () => {
  test("Forgejo's PR URL says pulls, not pull, and must name this instance's host", () => {
    const f = codeHost({ run: () => curlOk(200, {}) })
    expect(f.parsePrUrl('https://git.example.com/o/r/pulls/9')).toEqual({
      codeHost: 'forgejo',
      host: 'git.example.com',
      owner: 'o',
      repo: 'r',
      number: 9,
    })
    expect(f.parsePrUrl('https://github.com/o/r/pull/9')).toBeNull()
    const ported = new ForgejoCodeHost({
      runner: { run: () => curlOk(200, {}) },
      cwd: '/repo',
      host: 'git.example.com:3000',
      owner: 'o',
      repo: 'r',
      token: 'tok',
    })
    // The port is dropped, so the host compares with typed-git's RemoteRepo.host.
    expect(ported.parsePrUrl('https://git.example.com:3000/o/r/pulls/9')?.host).toBe(
      'git.example.com',
    )
    expect(f.parsePrUrl('https://other.example.com/o/r/pulls/9')).toBeNull()
  })
})

describe('forgejoPrFrom', () => {
  test('a comment with no id is dropped, not a crash', () => {
    const pr = forgejoPrFrom(BASE_PR, [{ id: undefined, body: 'x' }], [], [], [])
    expect(pr.activity).toEqual([])
  })
})

/** A runner that records each argv and answers every call with `result`. */
function answering(result: CommandResult): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = []
  return {
    calls,
    runner: {
      run: (argv) => {
        calls.push([...argv])
        return result
      },
    },
  }
}

/** The `FailureError` that `fn` throws, with the adapter's failure type. */
function thrown(fn: () => unknown): FailureError<CodeHostFailure> {
  try {
    fn()
  } catch (e) {
    if (e instanceof FailureError) return e as FailureError<CodeHostFailure>
    throw e
  }
  throw new Error('expected a FailureError')
}

describe('ForgejoCodeHost.createPr', () => {
  const INPUT = { head: 'task/T-1', base: 'main', title: 'Add x', body: 'Why x.' }
  const CREATED = { number: 77, html_url: 'https://git.example.com/o/r/pulls/77', title: 'Add x' }

  test('POSTs head, base, title and body as JSON to the pulls endpoint', () => {
    const { runner, calls } = answering(curlOk(201, CREATED))
    codeHost(runner).createPr(INPUT)
    expect(calls).toHaveLength(1)
    const argv = calls[0]!
    expect(argv[argv.indexOf('-X') + 1]).toBe('POST')
    expect(argv[argv.indexOf('-H') + 1]).toBe('Content-Type: application/json')
    expect(argv.at(-1)).toBe('https://git.example.com/api/v1/repos/o/r/pulls')
    expect(JSON.parse(argv[argv.indexOf('-d') + 1]!)).toEqual(INPUT)
  })

  test('sends no draft key and keeps the title when draft is false', () => {
    const { runner, calls } = answering(curlOk(201, CREATED))
    codeHost(runner).createPr({ ...INPUT, draft: false })
    const argv = calls[0]!
    expect(JSON.parse(argv[argv.indexOf('-d') + 1]!)).toEqual(INPUT)
  })

  test('returns the number and the web URL from the 201 answer', () => {
    const { runner } = answering(curlOk(201, CREATED))
    expect(codeHost(runner).createPr(INPUT)).toEqual({
      number: 77,
      url: 'https://git.example.com/o/r/pulls/77',
    })
  })

  test('a PR already open for head and base (409) throws an http failure with status 409', () => {
    const { runner } = answering(
      curlOk(409, { message: 'pull request already exists for these targets' }),
    )
    const e = thrown(() => codeHost(runner).createPr(INPUT))
    expect(e.failure).toMatchObject({ kind: 'http', status: 409, host: 'forgejo' })
    expect(e.message).toBe(
      'Forgejo at git.example.com already has an open pull request from task/T-1 into main.',
    )
    expect(e.failure.detail).toContain('already exists')
  })

  test('a 404 names the repository, head and base, and hints that the head may not be pushed', () => {
    const { runner } = answering(curlOk(404, { message: 'GetRepoBranch' }))
    const e = thrown(() => codeHost(runner).createPr(INPUT))
    expect(e.failure).toMatchObject({
      kind: 'not-found',
      status: 404,
      host: 'forgejo',
      detail: 'HTTP 404: {"message":"GetRepoBranch"}',
      hint: 'Check that the head branch task/T-1 is pushed and that the base main exists.',
    })
    expect(e.message).toBe(
      'Forgejo at git.example.com found no repository o/r, no head task/T-1 or no base main, or the token cannot see them.',
    )
  })

  test('another error status throws the classified failure', () => {
    const e422 = thrown(() => codeHost(answering(curlOk(422, {})).runner).createPr(INPUT))
    expect(e422.failure).toMatchObject({ kind: 'http', status: 422 })
  })

  test('a 2xx answer with no number or URL throws unreadable with the status and body, never a PR numbered 0', () => {
    for (const body of [
      {},
      { number: 77 },
      { html_url: CREATED.html_url },
      { number: 0, html_url: CREATED.html_url },
      { number: 77, html_url: '' },
      null,
    ]) {
      const e = thrown(() => codeHost(answering(curlOk(201, body)).runner).createPr(INPUT))
      expect(e.failure).toMatchObject({
        kind: 'unreadable',
        host: 'forgejo',
        status: 201,
        detail: `HTTP 201: ${JSON.stringify(body)}`,
        hint: 'The pull request may have been opened. Look for it before you try again.',
      })
    }
    const raw = answering({ exitCode: 0, stdout: 'not json\nHTTPSTATUS:201', stderr: '' })
    expect(thrown(() => codeHost(raw.runner).createPr(INPUT)).failure).toMatchObject({
      kind: 'unreadable',
      status: 201,
      detail: 'HTTP 201: not json',
    })
    // The body in `detail` is cut to its first 300 characters, as for an error status.
    const long = answering({
      exitCode: 0,
      stdout: `${'x'.repeat(400)}\nHTTPSTATUS:201`,
      stderr: '',
    })
    expect(thrown(() => codeHost(long.runner).createPr(INPUT)).failure.detail).toBe(
      `HTTP 201: ${'x'.repeat(300)}`,
    )
  })

  test('a failed curl throws the classified failure with the curl failure as its cause', () => {
    const e = thrown(() => codeHost(answering(curlFail()).runner).createPr(INPUT))
    expect(e.failure).toMatchObject({ kind: 'exit', host: 'forgejo' })
    expect(e.failure.cause).toMatchObject({ kind: 'exit', exitCode: 1 })
  })

  test('draft: true throws CodeHostUnsupported before any request', () => {
    const { runner, calls } = answering(curlOk(201, CREATED))
    expect(() => codeHost(runner).createPr({ ...INPUT, draft: true })).toThrow(CodeHostUnsupported)
    expect(() => codeHost(runner).createPr({ ...INPUT, draft: true })).toThrow(
      /does not support createPr with draft: true/,
    )
    expect(calls).toHaveLength(0)
  })
})

describe('ForgejoCodeHost.mergePr', () => {
  const SHA = '0123456789abcdef0123456789abcdef01234567'
  const SWAGGER = 'https://git.example.com/api/swagger'
  /** Forgejo's `APIError` body. */
  const apiError = (message: string) => ({ message, url: SWAGGER })

  test('POSTs the style, the head sha and no branch delete as JSON, for each method', () => {
    for (const method of ['squash', 'merge', 'rebase'] as const) {
      const { runner, calls } = answering({ exitCode: 0, stdout: '\nHTTPSTATUS:200', stderr: '' })
      codeHost(runner).mergePr(9, { headSha: SHA, method })
      expect(calls).toHaveLength(1)
      const argv = calls[0]!
      expect(argv[argv.indexOf('-X') + 1]).toBe('POST')
      expect(argv[argv.indexOf('-H') + 1]).toBe('Content-Type: application/json')
      expect(argv.at(-1)).toBe('https://git.example.com/api/v1/repos/o/r/pulls/9/merge')
      expect(JSON.parse(argv[argv.indexOf('-d') + 1]!)).toEqual({
        Do: method,
        head_commit_id: SHA,
        delete_branch_after_merge: false,
      })
    }
  })

  test('a 200 answer returns, with one request and no read first', () => {
    const { runner, calls } = answering({ exitCode: 0, stdout: '\nHTTPSTATUS:200', stderr: '' })
    expect(codeHost(runner).mergePr(9, { headSha: SHA, method: 'squash' })).toBeUndefined()
    expect(calls).toHaveLength(1)
  })

  test('a blank head sha throws before any request, so the head check is never off', () => {
    const { runner, calls } = answering(curlOk(200, {}))
    for (const headSha of ['', '  ']) {
      expect(() => codeHost(runner).mergePr(9, { headSha, method: 'merge' })).toThrow(
        /needs the head sha/,
      )
    }
    expect(calls).toHaveLength(0)
  })

  test('a moved head (409 "head out of date") names the sha the caller checked', () => {
    const { runner } = answering(curlOk(409, apiError('head out of date')))
    const e = thrown(() => codeHost(runner).mergePr(9, { headSha: SHA, method: 'squash' }))
    expect(e.failure).toMatchObject({
      kind: 'http',
      status: 409,
      host: 'forgejo',
      hint: 'Check the new head, then merge again.',
    })
    expect(e.message).toBe(
      `Forgejo at git.example.com did not merge pull request #9: its head is no longer ${SHA}.`,
    )
    expect(e.failure.detail).toContain('head out of date')
  })

  test('a refusal (405) carries Forgejo reason in the message', () => {
    for (const reason of [
      'Please try again later',
      'not allowed to merge [reason: Does not have enough approvals]',
      'not allowed to merge [reason: Not all required status checks successful]',
      'Work in progress PRs cannot be merged',
    ]) {
      const e = thrown(() =>
        codeHost(answering(curlOk(405, apiError(reason))).runner).mergePr(9, {
          headSha: SHA,
          method: 'merge',
        }),
      )
      expect(e.failure).toMatchObject({
        kind: 'http',
        status: 405,
        host: 'forgejo',
        hint: 'Read the pull request with getPr to see its state, then try again.',
      })
      expect(e.message).toBe(
        `Forgejo at git.example.com did not merge pull request #9 (HTTP 405): ${reason}`,
      )
    }
  })

  /** A runner that answers the merge with `merge` and the PR read with `pr`. */
  function mergeThenRead(merge: CommandResult, pr: CommandResult) {
    const calls: string[][] = []
    const runner: CommandRunner = {
      run: (argv) => {
        calls.push([...argv])
        return argv.at(-1)!.endsWith('/merge') ? merge : pr
      },
    }
    return { runner, calls }
  }

  const OTHER = 'fedcba9876543210fedcba9876543210fedcba98'
  const READ_URL = 'https://git.example.com/api/v1/repos/o/r/pulls/9'
  const OPEN_PR = { ...BASE_PR, head: { ref: 'task/x', sha: SHA } }
  const mergedAt = (sha: string) => ({
    ...BASE_PR,
    state: 'closed',
    merged: true,
    head: { ref: 'task/x', sha },
  })
  const raw = (status: number, body: string): CommandResult => ({
    exitCode: 0,
    stdout: `${body}\nHTTPSTATUS:${status}`,
    stderr: '',
  })
  const merge = (runner: CommandRunner) => () =>
    codeHost(runner).mergePr(9, { headSha: SHA, method: 'merge' })

  test('a 405 or 409 with no reason on a PR merged at the same head returns, as gh pr merge does', () => {
    for (const answer of [curlOk(405, apiError('')), curlOk(409, { ID: 3, HeadBranch: 'x' })]) {
      const { runner, calls } = mergeThenRead(answer, curlOk(200, mergedAt(SHA)))
      expect(merge(runner)()).toBeUndefined()
      expect(calls).toHaveLength(2)
      expect(calls[1]!.at(-1)).toBe(READ_URL)
    }
  })

  test('a 405 with no reason on a PR merged with another head throws and names both heads', () => {
    const { runner, calls } = mergeThenRead(curlOk(405, apiError('')), curlOk(200, mergedAt(OTHER)))
    const e = thrown(merge(runner))
    expect(e.failure).toMatchObject({
      kind: 'http',
      status: 405,
      host: 'forgejo',
      hint: 'Read it with getPr to see its state.',
    })
    expect(e.message).toBe(
      `Forgejo at git.example.com did not merge pull request #9: it is merged already, and its head reads ${OTHER}, not ${SHA}.`,
    )
    expect(calls).toHaveLength(2)
  })

  test('a 405 with no reason on a PR not merged, or one that cannot be read, names the status', () => {
    for (const pr of [
      curlOk(200, OPEN_PR),
      curlOk(500, {}),
      curlFail(),
      raw(200, 'not json'),
      curlOk(200, null),
    ]) {
      const { runner, calls } = mergeThenRead(curlOk(405, apiError('')), pr)
      const e = thrown(merge(runner))
      expect(e.failure).toMatchObject({ kind: 'http', status: 405 })
      expect(e.message).toBe('Forgejo at git.example.com did not merge pull request #9 (HTTP 405).')
      expect(calls).toHaveLength(2)
    }
  })

  test('a 405 with a reason throws without reading the PR', () => {
    const { runner, calls } = mergeThenRead(
      curlOk(405, apiError('Please try again later')),
      curlOk(200, mergedAt(SHA)),
    )
    thrown(merge(runner))
    expect(calls).toHaveLength(1)
  })

  test('a 409 merge conflict has no reason: the message names the status, git output is in detail', () => {
    const conflict = { Style: 'merge', StdOut: '', StdErr: 'CONFLICT (content)', Err: {} }
    const { runner, calls } = mergeThenRead(curlOk(409, conflict), curlOk(200, OPEN_PR))
    const e = thrown(merge(runner))
    expect(e.failure).toMatchObject({
      kind: 'http',
      status: 409,
      detail: `HTTP 409: ${JSON.stringify(conflict)}`,
    })
    expect(e.message).toBe('Forgejo at git.example.com did not merge pull request #9 (HTTP 409).')
    expect(calls).toHaveLength(2)
    expect(calls[1]!.at(-1)).toBe(READ_URL)
  })

  test('a 409 with another reason carries it and reads nothing', () => {
    for (const reason of [
      'merge push out of date',
      'PushRejected with remote message: pre-receive hook declined',
    ]) {
      const { runner, calls } = mergeThenRead(curlOk(409, apiError(reason)), curlOk(200, OPEN_PR))
      const e = thrown(merge(runner))
      expect(e.failure).toMatchObject({ kind: 'http', status: 409 })
      expect(e.message).toBe(
        `Forgejo at git.example.com did not merge pull request #9 (HTTP 409): ${reason}`,
      )
      expect(calls).toHaveLength(1)
    }
  })

  test('an error body that is not JSON has no reason and keeps the body in detail', () => {
    const { runner, calls } = mergeThenRead(raw(405, 'Method Not Allowed'), curlOk(200, OPEN_PR))
    const e = thrown(merge(runner))
    expect(e.failure).toMatchObject({
      kind: 'http',
      status: 405,
      detail: 'HTTP 405: Method Not Allowed',
    })
    expect(e.message).toBe('Forgejo at git.example.com did not merge pull request #9 (HTTP 405).')
    expect(calls).toHaveLength(2)
  })

  test('a 5xx on a PR that reads merged at the same head returns', () => {
    const { runner, calls } = mergeThenRead(curlOk(500, apiError('')), curlOk(200, mergedAt(SHA)))
    expect(merge(runner)()).toBeUndefined()
    expect(calls).toHaveLength(2)
  })

  test('a 5xx on a PR that reads open says it did not merge', () => {
    const { runner } = mergeThenRead(curlOk(500, apiError('')), curlOk(200, OPEN_PR))
    const e = thrown(merge(runner))
    expect(e.failure).toMatchObject({ kind: 'http', status: 500 })
    expect(e.message).toBe('Forgejo at git.example.com did not merge pull request #9 (HTTP 500).')
  })

  test('a 5xx on a PR that cannot be read says it may have been merged', () => {
    for (const [answer, suffix] of [
      [curlOk(500, apiError('')), '.'],
      [curlOk(500, apiError('Merge: close cross references')), ': Merge: close cross references'],
    ] as const) {
      for (const pr of [curlFail(), raw(200, 'not json'), curlOk(502, {})]) {
        const e = thrown(merge(mergeThenRead(answer, pr).runner))
        expect(e.failure).toMatchObject({
          kind: 'http',
          status: 500,
          hint: 'The pull request may have been merged. Read it with getPr before you try again.',
        })
        expect(e.message).toBe(
          `Forgejo at git.example.com answered HTTP 500 to the merge of pull request #9${suffix}`,
        )
      }
    }
  })

  test('a 5xx on a PR that reads merged with another head does not claim it was not merged', () => {
    const { runner } = mergeThenRead(curlOk(502, apiError('')), curlOk(200, mergedAt(OTHER)))
    const e = thrown(merge(runner))
    expect(e.failure).toMatchObject({ kind: 'http', status: 502 })
    expect(e.message).toBe(
      `Forgejo at git.example.com answered HTTP 502 to the merge of pull request #9, which reads merged with head ${OTHER}, not ${SHA}.`,
    )
  })

  test('a 404 (no such PR, or a closed one) is not-found and says to read the PR', () => {
    const e = thrown(
      merge(answering(curlOk(404, apiError('The target couldn’t be found.'))).runner),
    )
    expect(e.failure).toMatchObject({
      kind: 'not-found',
      status: 404,
      host: 'forgejo',
      hint: 'A closed pull request answers 404 too. Read it with getPr to see its state.',
    })
    expect(e.message).toBe(
      'Forgejo at git.example.com found no open pull request #9 in o/r, or the token cannot see it.',
    )
  })

  test('a refused token keeps its classified failure and reads nothing', () => {
    const { runner, calls } = answering(curlOk(403, apiError('token does not have scope')))
    const e = thrown(merge(runner))
    expect(e.failure).toMatchObject({ kind: 'not-authenticated', status: 403 })
    expect(e.message).toBe('Forgejo at git.example.com refused the token.')
    expect(calls).toHaveLength(1)
  })

  test('a failed curl throws the classified failure with the curl failure as its cause', () => {
    const e = thrown(merge(answering(curlFail()).runner))
    expect(e.failure).toMatchObject({ kind: 'exit', host: 'forgejo' })
    expect(e.failure.cause).toMatchObject({ kind: 'exit', exitCode: 1 })
  })
})

describe('ForgejoCodeHost.setDraft / reviewThreads', () => {
  test('setDraft is unsupported and says so', () => {
    const f = codeHost({ run: () => curlOk(200, {}) })
    expect(() => f.setDraft(9, false)).toThrow(/does not support setDraft/)
  })

  test('updateComment PATCHes the comment and throws on a failed request', () => {
    const seen: string[][] = []
    const ok: CommandRunner = {
      run: (argv) => {
        seen.push([...argv])
        return curlOk(200, {})
      },
    }
    codeHost(ok).updateComment(9, '55', 'edited')
    const argv = seen[0]!
    expect(argv).toContain('PATCH')
    expect(argv.at(-1)).toBe('https://git.example.com/api/v1/repos/o/r/issues/comments/55')
    expect(argv).toContain(JSON.stringify({ body: 'edited' }))
    expect(() => codeHost({ run: () => curlOk(500, {}) }).updateComment(9, '55', 'x')).toThrow(
      /answered HTTP 500/,
    )
  })

  test('updateComment throws CommentNotFoundError on a 404, never from the body text', () => {
    expect(() => codeHost({ run: () => curlOk(404, {}) }).updateComment(9, '55', 'x')).toThrow(
      CommentNotFoundError,
    )
    // A transient failure whose request body says "404 not found" is an ordinary error.
    let err: unknown
    try {
      codeHost({ run: () => curlOk(502, {}) }).updateComment(9, '55', 'run output: 404 not found')
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(CommentNotFoundError)
  })

  test('updateBranch POSTs the style to the update endpoint and throws on a failed request', () => {
    const seen: string[][] = []
    const runner: CommandRunner = {
      run: (argv) => {
        seen.push([...argv])
        return curlOk(200, {})
      },
    }
    codeHost(runner).updateBranch(7, 'rebase')
    expect(seen[0]).toContain('POST')
    expect(seen[0]!.at(-1)).toBe(
      'https://git.example.com/api/v1/repos/o/r/pulls/7/update?style=rebase',
    )
    expect(() => codeHost({ run: () => curlOk(409, {}) }).updateBranch(7, 'merge')).toThrow(
      /answered HTTP 409/,
    )
  })

  test('postComment takes id and created_at from the response, and the body is JSON', () => {
    const seen: string[][] = []
    const runner: CommandRunner = {
      run: (argv) => {
        seen.push([...argv])
        return curlOk(201, { id: 77, created_at: '2026-10-09T10:00:00Z' })
      },
    }
    expect(codeHost(runner).postComment(42, 'hi')).toEqual({
      id: '77',
      createdAt: '2026-10-09T10:00:00Z',
    })
    expect(seen[0]).toContain(JSON.stringify({ body: 'hi' }))
    expect(seen[0]!.at(-1)).toBe('https://git.example.com/api/v1/repos/o/r/issues/42/comments')
  })

  test('postComment on a 2xx body that is not JSON keeps no id and stamps now', () => {
    const raw: CommandRunner = {
      run: () => ({ exitCode: 0, stdout: 'not json\nHTTPSTATUS:201', stderr: '' }),
    }
    const posted = codeHost(raw).postComment(42, 'hi')
    expect(posted.id).toBe('')
    expect(Number.isNaN(Date.parse(posted.createdAt))).toBe(false)
  })

  test('listComments maps ids to strings and drops rows with no id', () => {
    const { runner } = fakeGh({
      comments: [{ id: 1, body: 'a', created_at: 't1' }, { id: 'x2' }, { body: 'no id' }],
    })
    expect(unwrap(codeHost(runner).listComments(42))).toEqual([
      { id: '1', createdAt: 't1', body: 'a' },
      { id: 'x2', createdAt: '', body: '' },
    ])
  })

  test('reviewThreads is unknown (an unsupported failure): no thread model is read', () => {
    expect(codeHost({ run: () => curlOk(200, {}) }).reviewThreads(9)).toMatchObject({
      ok: false,
      error: { kind: 'unsupported', host: 'forgejo' },
    })
  })
})

describe('forgejoPrFrom headIsFork', () => {
  test('same repo is not a fork; another repo or an unknown head repo is', () => {
    const same = {
      ...BASE_PR,
      base: { ref: 'main', repo: { full_name: 'o/r' } },
      head: { ref: 'x', sha: 's', repo: { full_name: 'O/R' } },
    }
    expect(forgejoPrFrom(same, [], [], [], []).headIsFork).toBe(false)
    const fork = { ...same, head: { ref: 'x', sha: 's', repo: { full_name: 'me/r' } } }
    expect(forgejoPrFrom(fork, [], [], [], []).headIsFork).toBe(true)
    expect(forgejoPrFrom(BASE_PR, [], [], [], []).headIsFork).toBe(true)
  })
})
