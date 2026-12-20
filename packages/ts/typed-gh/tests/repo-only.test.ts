/**
 * The options-only constructor: `new Gh({ repo, hostname?, runner? })` and
 * the same for `AsyncGh`. Such a client names a repository and no
 * directory. It builds the same argv as `new Gh(cwd, { repo })` and runs
 * each call in `process.cwd()`, read when the call is made. `repo` is
 * required in that form, by the types and at runtime.
 */

import { afterEach, describe, expect, expectTypeOf, test, vi } from 'vitest'

import {
  AsyncGh,
  Gh,
  type AsyncCommandRunner,
  type AsyncGhRepoOptions,
  type CommandResult,
  type CommandRunner,
  type GhRepoOptions,
} from '../src/index.ts'
import { fakeGitHub, repoRow } from '../src/testing.ts'

interface Call {
  argv: string[]
  cwd: string
  env: Record<string, string | undefined> | undefined
}

const ok = (stdout: string): CommandResult => ({ exitCode: 0, stdout, stderr: '' })

/**
 * What gh answers: the API calls from a fake GitHub holding `repo` (also the
 * clone's repository), anything else with `[]`.
 */
function answer(repo: string) {
  const github = fakeGitHub({ repo: repoRow({ nameWithOwner: repo }) })
  return (argv: string[], input: string | undefined) => github.answer(argv, input) ?? ok('[]')
}

function syncRecorder(repo = 'acme/widgets') {
  const calls: Call[] = []
  const reply = answer(repo)
  const runner: CommandRunner = {
    run(argv, opts) {
      calls.push({ argv: [...argv], cwd: opts.cwd, env: opts.env })
      return reply(argv, opts.input)
    },
  }
  return { calls, runner }
}

function asyncRecorder(repo = 'acme/widgets') {
  const calls: Call[] = []
  const reply = answer(repo)
  const runner: AsyncCommandRunner = {
    async run(argv, opts) {
      calls.push({ argv: [...argv], cwd: opts.cwd, env: opts.env })
      return reply(argv, opts.input)
    },
  }
  return { calls, runner }
}

/** The repository and host a call through the API was sent to. */
const sentTo = (call: Call | undefined) => [
  call?.argv.find((a) => a.startsWith('owner='))?.slice('owner='.length),
  call?.argv.find((a) => a.startsWith('name='))?.slice('name='.length),
  call?.env?.['GH_HOST'],
]

const TARGET = { repo: 'acme/widgets', hostname: 'ghe.acme.com' } as const

/** Repo-targeted and host-only calls, run on a sync client. */
function runSync(gh: Gh): void {
  gh.prList()
  gh.issueList()
  gh.labelList()
  gh.api('repos/{owner}/{repo}/branches')
  gh.soft.repoView()
  gh.repoList('acme')
  gh.searchPrs('is:open')
}

/** {@link runSync} for an async client. */
async function runAsync(gh: AsyncGh): Promise<void> {
  await gh.prList()
  await gh.issueList()
  await gh.labelList()
  await gh.api('repos/{owner}/{repo}/branches')
  await gh.soft.repoView()
  await gh.repoList('acme')
  await gh.searchPrs('is:open')
}

const strip = (calls: Call[]) => calls.map(({ argv, env }) => ({ argv, env }))

afterEach(() => {
  vi.restoreAllMocks()
})

describe('new Gh({ repo }) and new AsyncGh({ repo })', () => {
  test('build the same argv and env as the cwd form, sync and async', async () => {
    const withCwd = syncRecorder()
    const repoOnly = syncRecorder()
    runSync(new Gh('/clone', { ...TARGET, runner: withCwd.runner }))
    runSync(new Gh({ ...TARGET, runner: repoOnly.runner }))
    expect(strip(repoOnly.calls)).toEqual(strip(withCwd.calls))
    expect(sentTo(repoOnly.calls[0])).toEqual(['acme', 'widgets', 'ghe.acme.com'])
    expect(repoOnly.calls[1]!.argv).toContain('--repo')

    const asyncCwd = asyncRecorder()
    const asyncRepoOnly = asyncRecorder()
    await runAsync(new AsyncGh('/clone', { ...TARGET, runner: asyncCwd.runner }))
    await runAsync(new AsyncGh({ ...TARGET, runner: asyncRepoOnly.runner }))
    expect(strip(asyncRepoOnly.calls)).toEqual(strip(asyncCwd.calls))
    expect(strip(asyncRepoOnly.calls)).toEqual(strip(repoOnly.calls))
  })

  test('the cwd form still runs every call in its own directory', () => {
    const { calls, runner } = syncRecorder()
    runSync(new Gh('/clone', { ...TARGET, runner }))
    expect(new Set(calls.map((c) => c.cwd))).toEqual(new Set(['/clone']))
  })

  test('pass process.cwd() to the runner, read at call time', async () => {
    const spy = vi.spyOn(process, 'cwd').mockReturnValue('/first')
    const sync = syncRecorder()
    const as = asyncRecorder()
    const gh = new Gh({ repo: 'acme/widgets', runner: sync.runner })
    const agh = new AsyncGh({ repo: 'acme/widgets', runner: as.runner })
    expect(gh.cwd).toBe('/first')
    expect(agh.cwd).toBe('/first')

    spy.mockReturnValue('/second')
    gh.prList()
    gh.rawChecked(['pr', 'status'])
    gh.soft.issueList()
    await agh.prList()
    await agh.rawChecked(['pr', 'status'])
    await agh.try.issueList()

    expect(gh.cwd).toBe('/second')
    expect(agh.cwd).toBe('/second')
    expect(sync.calls.map((c) => c.cwd)).toEqual(['/second', '/second', '/second'])
    expect(as.calls.map((c) => c.cwd)).toEqual(['/second', '/second', '/second'])
  })

  test('raw adds no --repo: it runs in process.cwd(), as documented', () => {
    vi.spyOn(process, 'cwd').mockReturnValue('/elsewhere')
    const sync = syncRecorder()
    new Gh({ repo: 'acme/widgets', runner: sync.runner }).raw(['pr', 'close', '42'])
    expect(sync.calls).toEqual([{ argv: ['pr', 'close', '42'], cwd: '/elsewhere', env: undefined }])
  })

  test("repoView treats hostname '' as no host, as every other verb does", () => {
    const sync = syncRecorder()
    new Gh({ repo: 'acme/widgets', hostname: '', runner: sync.runner }).repoView()
    expect(sentTo(sync.calls[0])).toEqual(['acme', 'widgets', undefined])
  })

  test('keep repo and hostname on the instance', () => {
    const gh = new Gh(TARGET)
    const agh = new AsyncGh(TARGET)
    expect([gh.repo, gh.hostname]).toEqual(['acme/widgets', 'ghe.acme.com'])
    expect([agh.repo, agh.hostname]).toEqual(['acme/widgets', 'ghe.acme.com'])
  })

  test('at(cwd) gives a normal cwd-bound client with the same runner and target', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue('/elsewhere')
    const sync = syncRecorder()
    const as = asyncRecorder()
    const gh = new Gh({ ...TARGET, runner: sync.runner }).at('/clone')
    const agh = new AsyncGh({ ...TARGET, runner: as.runner }).at('/clone')
    gh.prList()
    await agh.prList()

    expect(gh.cwd).toBe('/clone')
    expect(agh.cwd).toBe('/clone')
    expect([gh.repo, gh.hostname]).toEqual([TARGET.repo, TARGET.hostname])
    expect([agh.repo, agh.hostname]).toEqual([TARGET.repo, TARGET.hostname])
    expect(sync.calls.map((c) => c.cwd)).toEqual(['/clone'])
    expect(as.calls.map((c) => c.cwd)).toEqual(['/clone'])
    expect(sentTo(sync.calls[0])).toEqual(['acme', 'widgets', 'ghe.acme.com'])
  })

  test('withRepo(repo) keeps the client without a directory', async () => {
    const spy = vi.spyOn(process, 'cwd').mockReturnValue('/first')
    const sync = syncRecorder('acme/gadgets')
    const as = asyncRecorder('acme/gadgets')
    const gh = new Gh({ ...TARGET, runner: sync.runner }).withRepo('acme/gadgets')
    const agh = new AsyncGh({ ...TARGET, runner: as.runner }).withRepo('acme/gadgets')
    spy.mockReturnValue('/second')
    gh.prList()
    await agh.prList()

    expect(gh.repo).toBe('acme/gadgets')
    expect(agh.hostname).toBe('ghe.acme.com')
    expect(sync.calls.map((c) => c.cwd)).toEqual(['/second'])
    expect(as.calls.map((c) => c.cwd)).toEqual(['/second'])
    expect(sentTo(sync.calls[0])).toEqual(['acme', 'gadgets', 'ghe.acme.com'])
  })

  test('withHostname(host) keeps the repo, the directory and the runner', async () => {
    const sync = syncRecorder()
    const as = asyncRecorder()
    const gh = new Gh('/clone', { repo: 'acme/widgets', runner: sync.runner }).withHostname(
      'ghe.acme.com',
    )
    const agh = new AsyncGh({ ...TARGET, runner: as.runner }).withHostname('ghe.other.com')
    gh.prList()
    await agh.prList()

    expect(gh.cwd).toBe('/clone')
    expect(sentTo(sync.calls[0])).toEqual(['acme', 'widgets', 'ghe.acme.com'])
    expect(sentTo(as.calls[0])).toEqual(['acme', 'widgets', 'ghe.other.com'])
  })

  test('withRepo(repo) on a cwd-bound client keeps the directory', () => {
    const gh = new Gh('/clone', { repo: 'acme/widgets' }).withRepo('acme/gadgets')
    expect(gh.cwd).toBe('/clone')
  })

  test('prFind of owner/name#N on a repo-only client names that repository', () => {
    const { calls, runner } = syncRecorder('acme/gadgets')
    new Gh({ repo: 'acme/widgets', runner }).prFind('acme/gadgets#9', { fields: ['number'] })
    expect(sentTo(calls[0])).toEqual(['acme', 'gadgets', undefined])
    expect(calls[0]!.argv).toContain('number=9')
  })

  test('throw TypeError without a repo, and RangeError for an invalid one', () => {
    for (const make of [
      (o: unknown) => new Gh(o as GhRepoOptions),
      (o: unknown) => new AsyncGh(o as AsyncGhRepoOptions),
    ]) {
      expect(() => make({})).toThrow(TypeError)
      expect(() => make({ hostname: 'ghe.acme.com' })).toThrow(TypeError)
      expect(() => make({ repo: undefined })).toThrow(TypeError)
      expect(() => make(undefined)).toThrow(TypeError)
      expect(() => make({ repo: 'not a slug' })).toThrow(RangeError)
      expect(() => make({ repo: '' })).toThrow(RangeError)
    }
  })
})

describe('the constructor types', () => {
  test('the options-only form requires repo', () => {
    // Type-level only: each line must fail to typecheck (`pnpm run typecheck`).
    const typeOnly = (): void => {
      // @ts-expect-error repo is required without a cwd
      new Gh({})
      // @ts-expect-error repo is required without a cwd
      new Gh({ hostname: 'ghe.acme.com' })
      // @ts-expect-error repo must be a string, not undefined
      new Gh({ repo: undefined })
      // @ts-expect-error the options-only form takes no second argument
      new Gh({ repo: 'acme/widgets' }, {})
      // @ts-expect-error repo is required without a cwd
      new AsyncGh({})
      // @ts-expect-error repo is required without a cwd
      new AsyncGh({ hostname: 'ghe.acme.com' })
      // @ts-expect-error a sync runner is not an async one
      new AsyncGh({ repo: 'acme/widgets', runner: syncRecorder().runner })
      // @ts-expect-error cwd is read-only
      new Gh({ repo: 'acme/widgets' }).cwd = '/x'
    }
    expect(typeof typeOnly).toBe('function')
  })

  test('both forms typecheck, and cwd is a string on each', () => {
    expectTypeOf(new Gh({ repo: 'acme/widgets' })).toEqualTypeOf<Gh>()
    expectTypeOf(new Gh('/clone')).toEqualTypeOf<Gh>()
    expectTypeOf(new Gh('/clone', { hostname: 'ghe.acme.com' })).toEqualTypeOf<Gh>()
    expectTypeOf(new AsyncGh({ repo: 'acme/widgets' })).toEqualTypeOf<AsyncGh>()
    expectTypeOf(new AsyncGh('/clone')).toEqualTypeOf<AsyncGh>()
    expectTypeOf<Gh['cwd']>().toEqualTypeOf<string>()
    expectTypeOf<AsyncGh['cwd']>().toEqualTypeOf<string>()
    expectTypeOf<GhRepoOptions['repo']>().toEqualTypeOf<string>()
    expectTypeOf<AsyncGhRepoOptions['repo']>().toEqualTypeOf<string>()
    // A value typed as either form is accepted.
    const either = '/clone' as string | GhRepoOptions
    expectTypeOf(new Gh(either)).toEqualTypeOf<Gh>()
    const eitherAsync = '/clone' as string | AsyncGhRepoOptions
    expectTypeOf(new AsyncGh(eitherAsync)).toEqualTypeOf<AsyncGh>()
  })
})
