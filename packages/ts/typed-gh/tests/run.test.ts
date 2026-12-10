/**
 * `runVerb` / `runVerbAsync`: a verb run through a caller's runner keeps its
 * `env`, `input`, timeout and checked contract, and both clients use them.
 */

import { withDefaults } from '@osdlc/command-seam'
import { FailureError } from '@osdlc/result'
import { describe, expect, test } from 'vitest'

import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { fakeGitHub, prRow } from '../src/testing.ts'
import {
  AsyncGh,
  Gh,
  api,
  createReview,
  issueCommentEdit,
  issueList,
  issueView,
  prDiff,
  prList,
  prSetDraft,
  prView,
  raw,
  rawChecked,
  repoList,
  runVerb,
  runVerbAsync,
  searchPrs,
  type AsyncCommandRunner,
  type CommandResult,
  type CommandRunOptions,
  type CommandRunner,
  type GhFailure,
  NO_COLOUR_ENV,
} from '../src/index.ts'

const ok = (stdout: string): CommandResult => ({ exitCode: 0, stdout, stderr: '' })

function spy(result: CommandResult) {
  const calls: { argv: string[]; opts: CommandRunOptions | undefined }[] = []
  const runner: CommandRunner & AsyncCommandRunner = {
    run: ((argv: string[], opts?: CommandRunOptions) => {
      calls.push({ argv: [...argv], opts })
      return result
    }) as never,
  }
  return { calls, runner }
}

const HOST = { hostname: 'ghe.example.com' }

/** No repositories for any owner, as GitHub answers `repoList` for an unknown one. */
const NO_OWNER = ok('{"data":{"repositoryOwner":null}}')

/** A runner that answers from a fake GitHub and records each call's options. */
function spyOnFake() {
  const github = fakeGitHub()
  const calls: { argv: string[]; opts: CommandRunOptions | undefined }[] = []
  const runner: CommandRunner & AsyncCommandRunner = {
    run: ((argv: string[], opts?: CommandRunOptions) => {
      calls.push({ argv: [...argv], opts })
      return github.answer(argv, opts?.input)
    }) as never,
  }
  return { calls, runner }
}

describe('runVerb', () => {
  test('passes env, cwd and timeoutMs to the runner', () => {
    const { calls, runner } = spy(NO_OWNER)
    runVerb(repoList('acme', {}, HOST), runner, { cwd: '/repo', timeoutMs: 1_000 })
    expect(calls[0]!.opts).toMatchObject({
      cwd: '/repo',
      timeoutMs: 1_000,
      env: { ...NO_COLOUR_ENV, GH_HOST: 'ghe.example.com' },
    })
    const search = spy(ok('{"items":[]}'))
    runVerb(searchPrs('x', {}, HOST), search.runner, { cwd: '/repo' })
    expect(search.calls[0]!.opts?.env).toStrictEqual({
      ...NO_COLOUR_ENV,
      GH_HOST: 'ghe.example.com',
    })
  })

  test('forces colour off for a parsed verb, and leaves a raw call to the caller', () => {
    const parsed = spy(ok('[]'))
    runVerb(issueList(), parsed.runner, { cwd: '/repo' })
    const env = parsed.calls[0]!.opts?.env
    expect(env?.['NO_COLOR']).toBe('1')
    expect(env).toHaveProperty('CLICOLOR_FORCE', undefined)
    expect(env).toHaveProperty('GH_FORCE_TTY', undefined)
    const rawCall = spy(ok(''))
    runVerb(raw(['pr', 'list']), rawCall.runner, { cwd: '/repo' })
    runVerb(rawChecked(['pr', 'list']), rawCall.runner, { cwd: '/repo' })
    expect(rawCall.calls[0]!.opts?.env).toBeUndefined()
    expect(rawCall.calls[1]!.opts?.env).toBeUndefined()
  })

  test('a raw caller can opt out of colour with NO_COLOUR_ENV through withDefaults', () => {
    const { calls, runner } = spy(ok(''))
    const quiet = withDefaults(runner as CommandRunner, { env: NO_COLOUR_ENV })
    runVerb(raw(['pr', 'list']), quiet, { cwd: '/repo' })
    new Gh('/repo', { runner: quiet }).rawChecked(['pr', 'list'])
    expect(calls.map((c) => c.opts?.env)).toStrictEqual([NO_COLOUR_ENV, NO_COLOUR_ENV])
  })

  test('passes input (stdin) to the runner', () => {
    const { calls, runner } = spy(ok('{"html_url":"u"}'))
    const verb = createReview(1, { commitId: 'abc', body: 'b', comments: [] })
    runVerb(verb, runner, { cwd: '/repo' })
    expect(calls[0]!.opts?.input).toBe(verb.input)
    expect(verb.input).toBeDefined()
  })

  test('omits options the verb and caller do not set', () => {
    const { calls, runner } = spy(ok('{"number":1}'))
    runVerb(issueView(1), runner, { cwd: '/repo' })
    // toStrictEqual: the `undefined` keys that remove the colour variables count.
    expect(calls[0]!.opts).toStrictEqual({ cwd: '/repo', env: NO_COLOUR_ENV })
  })

  test('throws the classified failure for a failed unchecked read', () => {
    const { runner } = spy({ exitCode: 1, stdout: '', stderr: 'boom' })
    expect(() => runVerb(repoList('acme', {}), runner, { cwd: '/repo' })).toThrow(FailureError)
  })

  test('answers null when gh says there is no such thing', () => {
    const { runner } = spy({
      exitCode: 1,
      stdout: '',
      stderr: 'GraphQL: Could not resolve to a PullRequest with the number of 1.',
    })
    expect(runVerb(prView('1', ['number'], { repo: 'o/r' }), runner, { cwd: '/repo' })).toBeNull()
  })

  test('runs each step of a call with the same cwd, env and timeout', () => {
    const { calls, runner } = spyOnFake()
    const result = runVerb(prList({}, HOST), runner, { cwd: '/repo', timeoutMs: 3 })
    expect(result).toEqual({ rows: [], truncated: false })
    expect(calls.map((c) => [c.argv[0], c.opts?.cwd, c.opts?.timeoutMs])).toEqual([
      ['repo', '/repo', 3],
      ['api', '/repo', 3],
    ])
    // The clone lookup is gh's own; the query goes to the clone's host.
    expect(calls[0]!.opts?.env).toStrictEqual(NO_COLOUR_ENV)
    expect(calls[1]!.opts?.env).toStrictEqual({ ...NO_COLOUR_ENV, GH_HOST: 'github.com' })
  })
})

describe('runVerbAsync', () => {
  test('passes env, input, timeoutMs and signal', async () => {
    const { calls, runner } = spy(ok('{"html_url":"u"}'))
    const signal = new AbortController().signal
    const verb = createReview(1, { commitId: 'abc', body: 'b', comments: [] })
    await runVerbAsync(verb, runner, { cwd: '/repo', timeoutMs: 7, signal })
    expect(calls[0]!.opts).toMatchObject({
      cwd: '/repo',
      timeoutMs: 7,
      signal,
      input: verb.input,
    })
  })

  test('leaves a raw call to the caller and forces colour off for a parsed verb', async () => {
    const parsed = spy(ok('[]'))
    await runVerbAsync(issueList(), parsed.runner, { cwd: '/repo' })
    expect(parsed.calls[0]!.opts?.env?.['NO_COLOR']).toBe('1')
    const rawCall = spy(ok(''))
    await runVerbAsync(raw(['pr', 'list']), rawCall.runner, { cwd: '/repo' })
    await runVerbAsync(rawChecked(['pr', 'list']), rawCall.runner, { cwd: '/repo' })
    expect(rawCall.calls[0]!.opts?.env).toBeUndefined()
    expect(rawCall.calls[1]!.opts?.env).toBeUndefined()
  })

  test('a signal aborted between two steps stops the call before the next one', async () => {
    const github = fakeGitHub({ prs: [prRow({ number: 7, isDraft: true })] })
    const controller = new AbortController()
    const argvs: string[][] = []
    const runner: AsyncCommandRunner = {
      run: (async (argv: string[], opts?: CommandRunOptions) => {
        argvs.push([...argv])
        const result = github.answer(argv, opts?.input)
        controller.abort()
        return result
      }) as never,
    }
    const failure = await runVerbAsync(prSetDraft(7, false), runner, {
      cwd: '/repo',
      signal: controller.signal,
    }).catch((e: unknown) => (e as FailureError<GhFailure>).failure)
    expect(failure?.kind).toBe('aborted')
    // The clone lookup ran; the read and the change did not.
    expect(argvs).toHaveLength(1)
    expect(github.writes()).toEqual([])
    expect(github.prs()[0]?.isDraft).toBe(true)
  })

  test('a write whose signal is already aborted never reaches the runner', async () => {
    const { calls, runner } = spy(ok(''))
    const controller = new AbortController()
    controller.abort()
    const failure = await runVerbAsync(issueCommentEdit('5', 'x', { repo: 'acme/app' }), runner, {
      cwd: '/repo',
      signal: controller.signal,
    }).catch((e: unknown) => (e as FailureError<GhFailure>).failure)
    expect(failure?.kind).toBe('aborted')
    expect(calls).toEqual([])
  })

  test('a probe whose signal is already aborted answers with the abort', async () => {
    const { calls, runner } = spy(ok('{}'))
    const controller = new AbortController()
    controller.abort()
    const response = await runVerbAsync(api('user'), runner, {
      cwd: '/repo',
      signal: controller.signal,
    })
    expect(response).toMatchObject({ ok: false, error: 'The operation was aborted' })
    expect(calls).toEqual([])
  })

  test('rejects with the classified failure', async () => {
    const { runner } = spy({ exitCode: 1, stdout: '', stderr: 'boom' })
    await expect(runVerbAsync(repoList('acme', {}), runner, { cwd: '/repo' })).rejects.toThrow(
      FailureError,
    )
  })
})

describe('raw and rawChecked as verbs', () => {
  const FAIL: CommandResult = { exitCode: 1, stdout: '', stderr: 'HTTP 401: Bad credentials' }
  const NO_GH: CommandResult = {
    exitCode: 1,
    stdout: '',
    stderr: '',
    neverExited: true,
    reason: 'spawn',
    error: 'spawn gh ENOENT',
  }
  const PARTIAL: CommandResult = { ...ok('half'), outputIncomplete: true }
  const opts = { cwd: '/repo' }

  /** The `GhFailure` that `run` throws or rejects with. */
  async function failureOf(run: () => unknown): Promise<GhFailure> {
    try {
      await run()
    } catch (error) {
      if (error instanceof FailureError) return error.failure as GhFailure
      throw error
    }
    throw new Error('expected a failure')
  }

  test('raw runs argv as given, adding no --repo, host or stdin', () => {
    const { calls, runner } = spy(ok('x'))
    runVerb(raw(['api', 'user']), runner, { cwd: '/repo', timeoutMs: 3 })
    expect(calls).toEqual([{ argv: ['api', 'user'], opts: { cwd: '/repo', timeoutMs: 3 } }])
  })

  test('the verbs copy argv, so a later change to the array does not reach the run', () => {
    const argv = ['api', 'user']
    const a = raw(argv)
    const b = rawChecked(argv)
    argv.push('--paginate')
    expect(a.argv).toEqual(['api', 'user'])
    expect(b.argv).toEqual(['api', 'user'])
  })

  test('raw returns the result as it came: a failure, gh missing, output cut short', async () => {
    for (const result of [ok('fine'), FAIL, NO_GH, PARTIAL]) {
      expect(runVerb(raw(['x']), spy(result).runner, opts)).toEqual(result)
      expect(await runVerbAsync(raw(['x']), spy(result).runner, opts)).toEqual(result)
    }
  })

  test('rawChecked returns the result when gh exits 0 with its whole output', async () => {
    expect(runVerb(rawChecked(['x']), spy(ok('fine')).runner, opts).stdout).toBe('fine')
    expect(await runVerbAsync(rawChecked(['x']), spy(ok('')).runner, opts)).toEqual(ok(''))
  })

  test('rawChecked throws the classified failure, with argv, for a non-zero exit', async () => {
    const thrown = await failureOf(() =>
      runVerb(rawChecked(['api', 'user']), spy(FAIL).runner, opts),
    )
    expect(thrown).toMatchObject({ kind: 'not-authenticated', argv: ['api', 'user'], exitCode: 1 })
    const rejected = await failureOf(() =>
      runVerbAsync(rawChecked(['api', 'user']), spy(FAIL).runner, opts),
    )
    expect(rejected).toEqual(thrown)
  })

  test('rawChecked throws not-installed when gh never ran', async () => {
    const failure = await failureOf(() => runVerb(rawChecked(['x']), spy(NO_GH).runner, opts))
    expect(failure.kind).toBe('not-installed')
    expect(failure.hint).toContain('https://cli.github.com')
  })

  test('rawChecked throws for output cut short, though gh exited 0', async () => {
    expect(() => runVerb(rawChecked(['x']), spy(PARTIAL).runner, opts)).toThrow(FailureError)
    await expect(runVerbAsync(rawChecked(['x']), spy(PARTIAL).runner, opts)).rejects.toThrow(
      FailureError,
    )
  })

  test('runVerbAsync passes the signal and timeout to both', async () => {
    const signal = new AbortController().signal
    for (const verb of [raw(['x']), rawChecked(['x'])]) {
      const { calls, runner } = spy(ok(''))
      await runVerbAsync(verb, runner, { cwd: '/repo', timeoutMs: 4, signal })
      expect(calls[0]!.opts).toEqual({ cwd: '/repo', timeoutMs: 4, signal })
    }
  })

  test('a tool needs no Gh for a diff and a raw checked call', () => {
    const { calls, runner } = spy(ok('the diff'))
    expect(runVerb(prDiff(7), runner, opts)).toBe('the diff')
    runVerb(rawChecked(['api', 'repos/{owner}/{repo}/pulls/7/files']), runner, opts)
    expect(calls.map((c) => c.argv)).toEqual([
      ['pr', 'diff', '7'],
      ['api', 'repos/{owner}/{repo}/pulls/7/files'],
    ])
  })
})

describe('the clients go through it', () => {
  test('Gh and AsyncGh run raw and rawChecked as the verbs do', async () => {
    const want = spy(ok('x'))
    runVerb(raw(['api', 'user']), want.runner, { cwd: '/repo', timeoutMs: 5 })
    runVerb(rawChecked(['api', 'user']), want.runner, { cwd: '/repo', timeoutMs: 5 })
    const a = spy(ok('x'))
    const gh = new Gh('/repo', { runner: a.runner })
    expect(gh.raw(['api', 'user'], { timeoutMs: 5 })).toEqual(ok('x'))
    expect(gh.rawChecked(['api', 'user'], { timeoutMs: 5 })).toEqual(ok('x'))
    const b = spy(ok('x'))
    const agh = new AsyncGh('/repo', { runner: b.runner })
    expect(await agh.raw(['api', 'user'], { timeoutMs: 5 })).toEqual(ok('x'))
    expect(await agh.rawChecked(['api', 'user'], { timeoutMs: 5 })).toEqual(ok('x'))
    expect(a.calls).toEqual(want.calls)
    expect(b.calls).toEqual(want.calls)
  })

  test('AsyncGh.raw rejects, and does not throw, when the runner throws', async () => {
    const throwing: AsyncCommandRunner = {
      run: () => {
        throw new Error('runner broke')
      },
    }
    const agh = new AsyncGh('/repo', { runner: throwing })
    const pending = agh.raw(['x'])
    await expect(pending).rejects.toThrow('runner broke')
    await expect(agh.rawChecked(['x'])).rejects.toThrow('runner broke')
  })

  test('Gh and AsyncGh send the host as env and the timeout through', async () => {
    const a = spy(NO_OWNER)
    new Gh('/repo', { runner: a.runner, ...HOST }).repoList('acme', { timeoutMs: 9 })
    const b = spy(NO_OWNER)
    await new AsyncGh('/repo', { runner: b.runner, ...HOST }).repoList('acme', { timeoutMs: 9 })
    for (const { calls } of [a, b]) {
      expect(calls[0]!.opts).toMatchObject({ timeoutMs: 9, env: { GH_HOST: 'ghe.example.com' } })
    }
  })

  test('openPrFor passes its timeout through on both clients', async () => {
    const a = spyOnFake()
    new Gh('/repo', { runner: a.runner }).openPrFor('feature/x', { timeoutMs: 7 })
    const b = spyOnFake()
    await new AsyncGh('/repo', { runner: b.runner }).openPrFor('feature/x', { timeoutMs: 7 })
    for (const { calls } of [a, b]) {
      expect(calls.map((c) => c.opts?.timeoutMs)).toEqual([7, 7])
    }
  })
})

describe('output cut short (outputIncomplete) is a failure', () => {
  const PARTIAL: CommandResult = {
    exitCode: 0,
    stdout: 'diff --git a/x b/x\n',
    stderr: '',
    outputIncomplete: true,
  }

  test('a checked verb, an unchecked read and rawChecked throw; try and soft report it', () => {
    const gh = new Gh('/repo', { runner: spy(PARTIAL).runner })
    expect(() => gh.prDiff(7)).toThrow(FailureError)
    expect(() => gh.prList()).toThrow(FailureError)
    expect(() => gh.rawChecked(['pr', 'diff', '7'])).toThrow(FailureError)
    expect(gh.try.prList().ok).toBe(false)
    expect(gh.soft.prView(7)).toBeNull()
  })

  test('AsyncGh rejects the same way', async () => {
    const gh = new AsyncGh('/repo', { runner: spy(PARTIAL).runner })
    await expect(gh.prDiff(7)).rejects.toBeInstanceOf(FailureError)
    await expect(gh.prList()).rejects.toBeInstanceOf(FailureError)
    await expect(gh.rawChecked(['pr', 'diff', '7'])).rejects.toBeInstanceOf(FailureError)
    expect((await gh.try.prList()).ok).toBe(false)
    expect(await gh.soft.prView(7)).toBeNull()
  })

  test('runVerb throws for it', () => {
    expect(() => runVerb(prView(7), spy(PARTIAL).runner, { cwd: '/repo' })).toThrow(FailureError)
  })
})

// The spy tests above check the options handed to a runner. This one checks
// that the child really loses the variables, which rests on command-seam's
// rule that an `undefined` env value removes the variable.
describe.skipIf(process.platform === 'win32')('the default runner and colour', () => {
  const NAMES = ['PATH', 'CLICOLOR_FORCE', 'GH_FORCE_TTY', 'NO_COLOR'] as const

  /** Runs `body` with a `gh` stub first on PATH and both force variables set. */
  async function withStub(body: (dir: string) => Promise<void>): Promise<void> {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'typed-gh-colour-')))
    // A PR whose title is the colour variables as the child sees them: the
    // clone's repository for `gh repo view`, the PR for `gh api graphql`,
    // and the bare PR for anything else.
    const title =
      'CLICOLOR_FORCE=${CLICOLOR_FORCE-unset} GH_FORCE_TTY=${GH_FORCE_TTY-unset} NO_COLOR=${NO_COLOR-unset}'
    const pr = `{\\"number\\":1,\\"title\\":\\"${title}\\"}`
    writeFileSync(
      join(dir, 'gh'),
      [
        '#!/bin/sh',
        'case "$1" in',
        `  repo) echo '{"nameWithOwner":"o/r","url":"https://github.com/o/r"}' ;;`,
        `  api) echo "{\\"data\\":{\\"repository\\":{\\"pullRequest\\":${pr}}}}" ;;`,
        `  *) echo "${pr}" ;;`,
        'esac',
        '',
      ].join('\n'),
    )
    chmodSync(join(dir, 'gh'), 0o755)
    const saved = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]))
    process.env['PATH'] = `${dir}${delimiter}${saved['PATH'] ?? ''}`
    process.env['CLICOLOR_FORCE'] = '1'
    process.env['GH_FORCE_TTY'] = '1'
    delete process.env['NO_COLOR']
    try {
      await body(dir)
    } finally {
      for (const n of NAMES) {
        if (saved[n] === undefined) delete process.env[n]
        else process.env[n] = saved[n]
      }
      rmSync(dir, { recursive: true, force: true })
    }
  }

  test('a parsed verb runs without the force variables, and raw keeps them', async () => {
    await withStub(async (dir) => {
      const off = 'CLICOLOR_FORCE=unset GH_FORCE_TTY=unset NO_COLOR=1'
      const kept = 'CLICOLOR_FORCE=1 GH_FORCE_TTY=1 NO_COLOR=unset'
      const gh = new Gh(dir)
      expect(gh.prView(1, { fields: ['number', 'title'] })?.title).toBe(off)
      expect(gh.raw(['pr', 'view', '1']).stdout).toContain(kept)
      const agh = new AsyncGh(dir)
      expect((await agh.prView(1, { fields: ['number', 'title'] }))?.title).toBe(off)
      expect((await agh.raw(['pr', 'view', '1'])).stdout).toContain(kept)
    })
  })
})
