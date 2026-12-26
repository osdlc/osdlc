/**
 * The repository and host a client names. Every verb takes an optional
 * target. A verb on gh's own commands puts it in its argv: `--repo` on `pr`
 * and `issue` verbs, `--hostname` on `auth status`, and filled
 * `{owner}/{repo}` on `api` verbs. A call through the API, `api` verbs
 * included, sends the host as `GH_HOST`, and the owner and name in its
 * request. With no target, gh uses the clone (`on-clone.test.ts` has the
 * clients' calls that look it up first).
 */

import { describe, expect, test } from 'vitest'

import {
  AsyncGh,
  Gh,
  api,
  runVerb,
  authStatus,
  createLabel,
  createPr,
  createReview,
  editLabel,
  editPr,
  graphql,
  issueCommentEdit,
  issueList,
  issueView,
  labelList,
  prBody,
  prComment,
  prDiff,
  prList,
  prMerge,
  prReviewThreads,
  prSetDraft,
  prUpdateBranch,
  prView,
  repoList,
  repoView,
  setIssueLabel,
  type AsyncCommandRunner,
  type CommandRunner,
  type GhSteps,
  type GhTarget,
  type GhVerb,
} from '../src/index.ts'
import { labelRow, prRow, repoRow } from '../src/testing.ts'
import { client } from './github.ts'

const TARGET: GhTarget = { repo: 'acme/widgets', hostname: 'ghe.acme.com' }
const QUALIFIED = 'ghe.acme.com/acme/widgets'

/** Each verb on gh's `pr` and `issue` commands, built with a target. */
const REPO_VERBS: [string, (t?: GhTarget) => GhVerb<unknown>][] = [
  ['prBody', (t) => prBody(7, t)],
  ['prDiff', (t) => prDiff(7, t)],
  ['prComment', (t) => prComment(7, 'hi', t)],
  ['editPr', (t) => editPr(7, { title: 't' }, t)],
  ['issueList', (t) => issueList({}, t)],
  ['issueView', (t) => issueView(7, t)],
  ['setIssueLabel', (t) => setIssueLabel(7, null, 'x', t)],
]

/** Each call through the API, built with a target. */
const API_CALLS: [string, (t?: GhTarget) => GhSteps<unknown>][] = [
  ['prList', (t) => prList({}, t)],
  ['prView', (t) => prView(7, ['number'], t)],
  ['createPr', (t) => createPr({ head: 'h', base: 'main', title: 't', body: 'b' }, t)],
  ['prUpdateBranch', (t) => prUpdateBranch(8, 'merge', t)],
  ['prSetDraft', (t) => prSetDraft(7, true, t)],
  ['prMerge', (t) => prMerge(7, { method: 'squash', headSha: 'abc' }, t)],
  ['labelList', (t) => labelList({}, t)],
  ['createLabel', (t) => createLabel({ name: 'x', color: 'fff', description: '' }, t)],
  ['editLabel', (t) => editLabel('x', { color: 'fff' }, t)],
  ['repoView', (t) => repoView(undefined, undefined, t)],
]

/** A fake GitHub holding `acme/widgets`, where each of {@link API_CALLS} succeeds. */
const widgets = () =>
  client({
    repo: repoRow({ nameWithOwner: 'acme/widgets' }),
    prs: [
      prRow({ number: 7, headRefOid: 'abc' }),
      prRow({ number: 8, mergeStateStatus: 'BEHIND' }),
    ],
    labels: [labelRow({ name: 'x' })],
  })

describe('a target on a pr or issue verb', () => {
  for (const [name, build] of REPO_VERBS) {
    test(`${name} passes --repo host/owner/name`, () => {
      const argv = build(TARGET).argv
      expect(argv[argv.indexOf('--repo') + 1]).toBe(QUALIFIED)
    })

    test(`${name} passes no --repo without a target`, () => {
      expect(build().argv).not.toContain('--repo')
    })
  }

  test('a repo with no hostname goes as owner/name', () => {
    const argv = prBody(7).argv
    expect(prBody(7, { repo: 'acme/widgets' }).argv).toEqual([
      ...argv.slice(0, 3),
      '--repo',
      'acme/widgets',
      ...argv.slice(3),
    ])
  })

  test('a hostname with no repo adds nothing: gh uses the clone', () => {
    expect(prBody(7, { hostname: 'ghe.acme.com' }).argv).toEqual(prBody(7).argv)
  })
})

describe('a target on a call through the API', () => {
  for (const [name, build] of API_CALLS) {
    test(`${name} asks about owner/name on the host, and not the clone`, () => {
      const { github } = widgets()
      runVerb(build(TARGET), github.runner, { cwd: '/repo' })
      expect(github.calls.length).toBeGreaterThan(0)
      for (const call of github.calls) {
        expect(call.operation).toBeDefined()
        expect(call.env?.['GH_HOST']).toBe('ghe.acme.com')
      }
      const named = github.calls.find((c) => c.variables['owner'] !== undefined)
      if (named !== undefined)
        expect(named.variables).toMatchObject({ owner: 'acme', name: 'widgets' })
      else expect(github.calls[0]?.operation).toMatch(/ repos\/acme\/widgets\//)
    })

    test(`${name} asks gh which repository the clone is, without a target`, () => {
      const { github } = widgets()
      runVerb(build(), github.runner, { cwd: '/repo' })
      expect(github.calls[0]?.argv).toEqual(['repo', 'view', '--json', 'nameWithOwner,url'])
      // The host is the clone's, read off its URL.
      expect(github.calls[1]?.env?.['GH_HOST']).toBe('github.com')
    })
  }

  test("prList's own repo option overrides the target's repo, and keeps its host", () => {
    const { github } = client({ repo: repoRow({ nameWithOwner: 'acme/gadgets' }) })
    runVerb(prList({ repo: 'acme/gadgets' }, TARGET), github.runner, { cwd: '/repo' })
    expect(github.calls.map((c) => [c.variables['name'], c.env?.['GH_HOST']])).toEqual([
      ['gadgets', 'ghe.acme.com'],
    ])
  })
})

describe('a target on an api verb', () => {
  test('api fills {owner}/{repo} and sends the host as GH_HOST', () => {
    const verb = api('repos/{owner}/{repo}/pulls', {}, TARGET)
    expect(verb.argv).toEqual(['api', 'repos/acme/widgets/pulls'])
    expect(verb.env).toEqual({ GH_HOST: 'ghe.acme.com' })
  })

  test('a host with a port goes as GH_HOST, which takes one, unlike --hostname', () => {
    const ported = { repo: 'acme/widgets', hostname: 'ghe.acme.com:8443' }
    expect(api('user', {}, ported).env).toEqual({ GH_HOST: 'ghe.acme.com:8443' })
    expect(graphql('query { a }', {}, {}, ported).env).toEqual({ GH_HOST: 'ghe.acme.com:8443' })
    expect(api('user').env).toBeUndefined()
  })

  test('without a target, gh fills the placeholders', () => {
    expect(api('repos/{owner}/{repo}/pulls').argv).toEqual(['api', 'repos/{owner}/{repo}/pulls'])
    expect(api('repos/:owner/:repo/branches/{branch}').argv).toEqual([
      'api',
      'repos/:owner/:repo/branches/{branch}',
    ])
  })

  test('with a target repo, a placeholder gh would fill from the clone throws', () => {
    for (const [endpoint, left, repo] of [
      ['repos/{owner}/{repo}/branches/{branch}', '{branch}', 'acme/widgets'],
      ['repos/:owner/:repo/branches', ':owner', 'acme/widgets'],
      ['repos/acme/widgets/branches/:branch', ':branch', 'acme/widgets'],
      // The filled name would read as a placeholder.
      ['repos/acme/x/compare/main...y:{repo}', ':repo', 'acme/repo'],
    ] as const) {
      expect(() => api(endpoint, {}, { repo })).toThrow(`gh would fill ${left} from the clone`)
    }
    for (const fine of ['repos/acme/x/compare/main...y:branches', 'repos/acme/x/{sha}']) {
      expect(api(fine, {}, TARGET).argv.at(-1)).toBe(fine)
    }
  })

  test('issueCommentEdit and createReview fill the endpoint', () => {
    expect(issueCommentEdit('12', 'b', TARGET).argv).toContain(
      'repos/acme/widgets/issues/comments/12',
    )
    const review = createReview(7, { commitId: 'abc', body: 'b', comments: [] }, TARGET).argv
    expect(review).toContain('repos/acme/widgets/pulls/7/reviews')
    expect(review.slice(0, 3)).toEqual(['api', '--method', 'POST'])
    for (const verb of [
      issueCommentEdit('12', 'b', TARGET),
      createReview(7, { commitId: 'abc', body: 'b', comments: [] }, TARGET),
      prReviewThreads(7, TARGET),
    ]) {
      expect(verb.env).toEqual({ GH_HOST: 'ghe.acme.com' })
      expect(verb.argv).not.toContain('--hostname')
    }
  })

  test('prReviewThreads sends the owner and name as plain strings', () => {
    const argv = prReviewThreads(7, TARGET).argv
    expect(argv).toContain('owner=acme')
    expect(argv).toContain('name=widgets')
    expect(argv[argv.indexOf('owner=acme') - 1]).toBe('-f')
    expect(prReviewThreads(7).argv).toContain('owner={owner}')
  })

  test('authStatus asks about the target host', () => {
    expect(authStatus(TARGET).argv).toEqual(['auth', 'status', '--hostname', 'ghe.acme.com'])
    expect(authStatus().argv).toEqual(['auth', 'status'])
  })
})

describe("an empty hostname ''", () => {
  const empty = { repo: 'acme/widgets', hostname: '' }
  const none = { repo: 'acme/widgets' }

  test('builds the same calls as no hostname', () => {
    const wire = (v: { argv: string[]; env?: Record<string, string> | undefined }) => ({
      argv: v.argv,
      env: v.env,
    })
    expect(wire(prBody(7, empty))).toEqual(wire(prBody(7, none)))
    expect(wire(api('repos/{owner}/{repo}', {}, empty))).toEqual(
      wire(api('repos/{owner}/{repo}', {}, none)),
    )
    expect(wire(authStatus(empty))).toEqual(wire(authStatus(none)))
    const sent = (call: GhSteps<unknown>) => {
      const { github } = widgets()
      runVerb(call, github.runner, { cwd: '/repo' })
      return github.calls
    }
    expect(sent(repoList('acme', {}, empty))).toEqual(sent(repoList('acme', {}, none)))
    expect(sent(repoView(undefined, ['url'], empty))).toEqual(
      sent(repoView(undefined, ['url'], none)),
    )
    expect(sent(repoView(undefined, ['url'], none))[0]?.env?.['GH_HOST']).toBeUndefined()
  })

  test('clients accept it', () => {
    expect(() => new Gh('/repo', empty)).not.toThrow()
    expect(() => new AsyncGh('/repo', empty)).not.toThrow()
  })
})

describe('repoView names the repository as --repo does', () => {
  test('the repo argument, else the target repo, on the target host', () => {
    const { github } = client({
      repos: [repoRow({ nameWithOwner: 'acme/other' }), repoRow({ nameWithOwner: 'acme/widgets' })],
    })
    runVerb(repoView('acme/other', ['url'], TARGET), github.runner, { cwd: '/repo' })
    runVerb(repoView(undefined, ['url'], TARGET), github.runner, { cwd: '/repo' })
    expect(
      github.calls.map((c) => [c.variables['owner'], c.variables['name'], c.env?.['GH_HOST']]),
    ).toEqual([
      ['acme', 'other', 'ghe.acme.com'],
      ['acme', 'widgets', 'ghe.acme.com'],
    ])
  })

  test('a bad one throws for both', () => {
    expect(() => repoView('--x/y', ['url'], TARGET)).toThrow(RangeError)
    expect(() => prList({ repo: '--x/y' }, TARGET)).toThrow(RangeError)
  })
})

describe('a label name that reads as a flag', () => {
  test('throws RangeError instead of reaching gh as an option', () => {
    expect(() => createLabel({ name: '--repo=o/x', color: 'fff', description: '' })).toThrow(
      RangeError,
    )
    expect(() => editLabel('-x', { color: 'fff' })).toThrow(RangeError)
    expect(() => editLabel('needs-review', { color: 'fff' })).not.toThrow()
  })
})

describe('an invalid target', () => {
  for (const bad of [
    { repo: 'widgets' },
    { repo: 'acme/widgets/extra' },
    { repo: '--evil/x' },
    { repo: 'acme/.' },
    { repo: 'acme/..' },
    { repo: 'acme/...git' },
    { repo: 'acme /widgets' },
    { hostname: 'https://ghe.acme.com' },
    { hostname: 'ghe.acme.com/path' },
    { hostname: '-x' },
  ]) {
    test(`throws RangeError for ${JSON.stringify(bad)}`, () => {
      expect(() => prBody(7, bad)).toThrow(RangeError)
      expect(() => api('user', {}, bad)).toThrow(RangeError)
      expect(() => new Gh('/repo', bad)).toThrow(RangeError)
      expect(() => new AsyncGh('/repo', bad)).toThrow(RangeError)
    })
  }

  test('a repo loses surrounding space and one trailing .git, wherever it is given', () => {
    const loose = { repo: ' acme/widgets.git\n' }
    expect(prBody(7, loose).argv).toContain('acme/widgets')
    expect(api('repos/{owner}/{repo}', {}, loose).argv).toEqual(['api', 'repos/acme/widgets'])
    expect(prReviewThreads(7, loose).argv).toContain('name=widgets')
    expect(new Gh(loose).repo).toBe('acme/widgets')
    expect(new AsyncGh('/repo', loose).repo).toBe('acme/widgets')
    const { github } = widgets()
    runVerb(prList(loose), github.runner, { cwd: '/repo' })
    expect(github.calls[0]?.variables).toMatchObject({ owner: 'acme', name: 'widgets' })
  })

  test('prList checks its own repo option too', () => {
    expect(() => prList({ repo: 'not a slug' })).toThrow(RangeError)
  })
})

describe('the clients', () => {
  test('Gh passes its target to each call, and at() and withRepo() keep the rest', () => {
    const calls: string[][] = []
    const runner: CommandRunner = {
      run(argv) {
        calls.push([...argv])
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }
    const gh = new Gh('/repo', { runner, ...TARGET })
    gh.prBody(1)
    gh.at('/other').prBody(2)
    gh.withRepo('acme/gadgets').prBody(3)
    gh.authStatus()
    expect(calls.slice(0, 3).map((c) => c[c.indexOf('--repo') + 1])).toEqual([
      QUALIFIED,
      QUALIFIED,
      'ghe.acme.com/acme/gadgets',
    ])
    expect(calls[3]).toEqual(['auth', 'status', '--hostname', 'ghe.acme.com'])
    expect(gh.withRepo('acme/gadgets').cwd).toBe('/repo')
    expect(() => gh.withRepo('nope')).toThrow(RangeError)
  })

  test('AsyncGh does the same', async () => {
    const calls: string[][] = []
    const runner: AsyncCommandRunner = {
      async run(argv) {
        calls.push([...argv])
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }
    const gh = new AsyncGh('/repo', { runner, ...TARGET })
    await gh.prBody(1)
    await gh.withRepo('acme/gadgets').at('/other').prBody(2)
    expect(calls.map((c) => c[c.indexOf('--repo') + 1])).toEqual([
      QUALIFIED,
      'ghe.acme.com/acme/gadgets',
    ])
  })
})
