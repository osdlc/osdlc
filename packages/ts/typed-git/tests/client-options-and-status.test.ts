/**
 * Client-wide options (`env` with removals, `config`, a default `timeoutMs`,
 * `processGroup` / `killTree`), the ending signal on a failure, the pinned
 * name-status diff, `statusReport`, `gitPath`, `repoState`, an unborn HEAD
 * and `worktreeAdd` with `hooksPath`.
 */

import { afterEach, describe, expect, test } from 'vitest'

import { FailureError } from '@osdlc/result'

import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  AsyncGit,
  cliBackend,
  Git,
  type AsyncCommandRunner,
  type AsyncCommandRunOptions,
  type CommandResult,
  type CommandRunner,
  type CommandRunOptions,
} from '../src/index.ts'
import { parseStatusV2 } from '../src/verbs.ts'
import { IDENTITY, makeGitFixture, makeOriginAndCheckout, type GitFixture } from '../src/testing.ts'

function recorder() {
  const calls: string[][] = []
  const opts: (CommandRunOptions | AsyncCommandRunOptions)[] = []
  const ok: CommandResult = { exitCode: 0, stdout: 'x\n', stderr: '' }
  const sync: CommandRunner = {
    run(argv, o) {
      calls.push(argv)
      opts.push(o)
      return ok
    },
  }
  const async: AsyncCommandRunner = {
    run(argv, o) {
      calls.push(argv)
      opts.push(o)
      return Promise.resolve(ok)
    },
  }
  return { calls, opts, sync, async }
}

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!()
})

function fixture(): GitFixture {
  const fx = makeGitFixture()
  cleanups.push(() => fx.cleanup())
  return fx
}

describe('client config: -c settings on every call', () => {
  test('the client entries, then the call entries, after --git-dir and before the verb', async () => {
    const s = recorder()
    const a = recorder()
    const config = [['core.quotePath', 'false']] as const
    const sync = new Git('/r', { runner: s.sync, gitDir: '/g', config: [...config] })
    const asyncGit = new AsyncGit('/r', {
      backend: cliBackend({ runner: a.async, gitDir: '/g', config: [...config] }),
    })
    sync.topLevel({ config: [['core.quotePath', 'true']] })
    sync.raw(['status'])
    await asyncGit.topLevel({ config: [['core.quotePath', 'true']] })
    await asyncGit.raw(['status'])
    const want = [
      [
        '--git-dir=/g',
        '-c',
        'core.quotePath=false',
        '-c',
        'core.quotePath=true',
        'rev-parse',
        '--show-toplevel',
      ],
      ['--git-dir=/g', '-c', 'core.quotePath=false', 'status'],
    ]
    expect(s.calls).toEqual(want)
    expect(a.calls).toEqual(want)
  })

  test('a bad key throws a TypeError where it is given, before git runs', async () => {
    const s = recorder()
    for (const key of ['', 'nodot', '-c.x', 'a.b=c', 'a.\nb', '.a', 'a.']) {
      expect(() => new Git('/r', { runner: s.sync, config: [[key, 'v']] })).toThrow(TypeError)
      expect(() => cliBackend({ runner: recorder().async, config: [[key, 'v']] })).toThrow(
        TypeError,
      )
      expect(() => new Git('/r', { runner: s.sync }).topLevel({ config: [[key, 'v']] })).toThrow(
        TypeError,
      )
      await expect(
        new AsyncGit('/r', { backend: cliBackend({ runner: recorder().async }) }).topLevel({
          config: [[key, 'v']],
        }),
      ).rejects.toThrow(TypeError)
    }
    expect(s.calls).toEqual([])
  })

  test('real git reads the call entry over the client entry, and both over the repo', async () => {
    const fx = fixture()
    fx.git.configSet('fixture.who', 'repo')
    const git = new Git(fx.dir, { config: [['fixture.who', 'client']] })
    expect(git.configGet('fixture.who')).toBe('client')
    expect(git.configGet('fixture.who', { config: [['fixture.who', 'call']] })).toBe('call')
    const asyncGit = new AsyncGit(fx.dir, {
      backend: cliBackend({ config: [['fixture.who', 'client']] }),
    })
    expect(await asyncGit.configGet('fixture.who')).toBe('client')
    expect(await asyncGit.configGet('fixture.who', { config: [['fixture.who', 'call']] })).toBe(
      'call',
    )
    expect(git.at(fx.dir).configGet('fixture.who')).toBe('client')
  })
})

describe('client env: set and removed', () => {
  test('an undefined call entry removes a client entry; the client env reaches every call', async () => {
    const fx = fixture()
    const broken = { GIT_DIR: join(fx.dir, 'nowhere') }
    const git = new Git(fx.dir, { env: broken })
    expect(git.topLevel()).toBeNull()
    expect(git.topLevel({ env: { GIT_DIR: undefined } })).toBe(fx.git.topLevel())
    const asyncGit = new AsyncGit(fx.dir, { backend: cliBackend({ env: broken }) })
    expect(await asyncGit.topLevel()).toBeNull()
    expect(await asyncGit.topLevel({ env: { GIT_DIR: undefined } })).toBe(fx.git.topLevel())
  })

  test('an undefined client entry removes an inherited variable', () => {
    const fx = fixture()
    const saved = process.env['GIT_DIR']
    process.env['GIT_DIR'] = join(fx.dir, 'nowhere')
    try {
      expect(new Git(fx.dir).topLevel()).toBeNull()
      expect(new Git(fx.dir, { env: { GIT_DIR: undefined } }).topLevel()).toBe(
        fx.git.topLevel({ env: { GIT_DIR: undefined } }),
      )
    } finally {
      if (saved === undefined) delete process.env['GIT_DIR']
      else process.env['GIT_DIR'] = saved
    }
  })
})

describe('timeouts and process groups', () => {
  test('a client timeoutMs is every call default; a call value replaces it', async () => {
    const s = recorder()
    const sync = new Git('/r', { runner: s.sync, timeoutMs: 5000 })
    sync.topLevel()
    sync.topLevel({ timeoutMs: 10 })
    sync.at('/other').topLevel()
    expect(s.opts.map((o) => o.timeoutMs)).toEqual([5000, 10, 5000])

    const a = recorder()
    const asyncGit = new AsyncGit('/r', {
      backend: cliBackend({ runner: a.async, timeoutMs: 5000, processGroup: true }),
    })
    await asyncGit.topLevel()
    await asyncGit.topLevel({ timeoutMs: 10, processGroup: false, killTree: true })
    const run = a.opts as AsyncCommandRunOptions[]
    expect(run.map((o) => [o.timeoutMs, o.processGroup, o.killTree])).toEqual([
      [5000, true, undefined],
      [10, false, true],
    ])
  })

  test('a real timeout with processGroup reads as a timeout failure', async () => {
    const fx = makeGitFixture()
    // Windows has no process group to kill, so the hook's `sh` and `sleep`
    // outlive git and hold the folder until the sleep ends: removing it
    // retries on EPERM and EBUSY a while (6.6s, rising by 0.1s a try) rather
    // than failing at once. A folder that stays held still throws. Not
    // `rmSync`: on Node 22 it gives up at once when the folder itself is busy.
    cleanups.push(() =>
      rm(fx.dir, { recursive: true, force: true, maxRetries: 11, retryDelay: 100 }),
    )
    fx.commit('one', { 'a.md': 'a\n' })
    const hook = join(fx.dir, '.git', 'hooks', 'pre-commit')
    writeFileSync(hook, '#!/bin/sh\nsleep 3\n')
    chmodSync(hook, 0o755)
    writeFileSync(join(fx.dir, 'b.md'), 'b\n')
    fx.git.add(['b.md'])
    const asyncGit = new AsyncGit(fx.dir, {
      backend: cliBackend({ env: { ...IDENTITY }, processGroup: true }),
    })
    const started = Date.now()
    const r = await asyncGit.try.commit({ message: 'two', timeoutMs: 300 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.kind).toBe('timeout')
    expect(Date.now() - started).toBeLessThan(4000)
  })
})

describe('the ending signal', () => {
  // Windows has no POSIX signals: a git its hook kills there ends with an
  // exit code, not a signal.
  test.skipIf(process.platform === 'win32')(
    'a git killed by a signal fails with kind signal and the signal name',
    () => {
      const fx = fixture()
      fx.commit('one', { 'a.md': 'a\n' })
      const hook = join(fx.dir, '.git', 'hooks', 'pre-commit')
      // The hook kills the git that ran it.
      writeFileSync(hook, '#!/bin/sh\nkill -TERM $PPID\nsleep 1\n')
      chmodSync(hook, 0o755)
      writeFileSync(join(fx.dir, 'b.md'), 'b\n')
      fx.git.add(['b.md'])
      try {
        fx.git.commit({ message: 'two' })
        expect.unreachable()
      } catch (e) {
        if (!(e instanceof FailureError)) throw e
        expect(e.failure).toMatchObject({ kind: 'signal', signal: 'SIGTERM', exitCode: null })
      }
    },
  )
})

describe('diffNameStatus and diffNameOnly pin rename detection', () => {
  test('diff.renames=false or copies in config does not change the records', () => {
    const fx = fixture()
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n') + '\n'
    fx.commit('one', { 'a.txt': lines })
    fx.git.raw(['mv', 'a.txt', 'b.txt'])
    writeFileSync(join(fx.dir, 'c.txt'), lines)
    fx.git.add(['c.txt'])
    for (const renames of ['false', 'copies', 'true']) {
      const config: [string, string][] = [['diff.renames', renames]]
      expect(fx.git.diffNameStatus({ cached: true, config })).toEqual([
        { status: 'R100', path: 'b.txt', from: 'a.txt' },
        { status: 'A', path: 'c.txt' },
      ])
      expect(fx.git.diffNameOnly({ cached: true, config })).toEqual(['b.txt', 'c.txt'])
    }
    expect(fx.git.diffNameOnly({ cached: true, noRenames: true })).toEqual([
      'a.txt',
      'b.txt',
      'c.txt',
    ])
    expect(fx.git.diffNameStatus({ cached: true, noRenames: true })).toEqual([
      { status: 'D', path: 'a.txt' },
      { status: 'A', path: 'b.txt' },
      { status: 'A', path: 'c.txt' },
    ])
  })

  test('ignoreSubmodules leaves a dirty submodule out', () => {
    const sub = fixture()
    sub.commit('sub', { 's.md': 's\n' })
    const fx = fixture()
    fx.commit('one', { 'a.md': 'a\n' })
    fx.git.raw(['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub.dir, 'sub'])
    fx.git.commit({ message: 'add sub' })
    writeFileSync(join(fx.dir, 'sub', 's.md'), 'changed\n')
    expect(fx.git.diffNameStatus().map((e) => e.path)).toEqual(['sub'])
    expect(fx.git.diffNameStatus({ ignoreSubmodules: 'dirty' })).toEqual([])
    expect(fx.git.diffNameStatus({ ignoreSubmodules: 'none' }).map((e) => e.path)).toEqual(['sub'])
    const report = fx.git.statusReport()
    expect(report.entries).toEqual([
      expect.objectContaining({
        path: 'sub',
        kind: 'changed',
        submodule: { commitChanged: false, modified: true, untracked: false },
      }),
    ])
    expect(fx.git.statusReport({ ignoreSubmodules: 'dirty' }).entries).toEqual([])
  })
})

describe('statusReport', () => {
  test('parses every record kind, a rename source and a path with spaces', () => {
    const raw = [
      '# branch.oid 1111111111111111111111111111111111111111',
      '# branch.head main',
      '# branch.upstream origin/main',
      '# branch.ab +2 -1',
      '1 .M N... 100644 100644 100644 aaa aaa a file.md',
      '2 R. N... 100644 100644 100644 bbb bbb R100 new name.md',
      'old name.md',
      'u UU N... 100644 100644 100644 100644 c1 c2 c3 both.md',
      '? un tracked.md',
      '! ignored.log',
      '',
    ].join('\x00')
    const r = parseStatusV2(raw)!
    expect(r).toMatchObject({
      branch: 'main',
      head: '1111111111111111111111111111111111111111',
      upstream: 'origin/main',
      ahead: 2,
      behind: 1,
    })
    expect(r.entries).toEqual([
      {
        kind: 'changed',
        path: 'a file.md',
        from: null,
        x: '.',
        y: 'M',
        staged: false,
        unstaged: true,
        untracked: false,
        unmerged: false,
        score: null,
        submodule: null,
      },
      {
        kind: 'renamed',
        path: 'new name.md',
        from: 'old name.md',
        x: 'R',
        y: '.',
        staged: true,
        unstaged: false,
        untracked: false,
        unmerged: false,
        score: 'R100',
        submodule: null,
      },
      expect.objectContaining({ kind: 'unmerged', path: 'both.md', unmerged: true, staged: false }),
      expect.objectContaining({ kind: 'untracked', path: 'un tracked.md', untracked: true }),
      expect.objectContaining({ kind: 'ignored', path: 'ignored.log', x: '!' }),
    ])
  })

  test('an unborn branch: head null, the branch named, no upstream', async () => {
    const fx = fixture()
    const report = fx.git.statusReport()
    expect(report).toEqual({
      branch: 'main',
      head: null,
      upstream: null,
      ahead: null,
      behind: null,
      entries: [],
    })
    // The HEAD sha of an unborn HEAD is null, not a throw.
    expect(fx.git.resolveRef('HEAD')).toBeNull()
    expect(await new AsyncGit(fx.dir).resolveRef('HEAD')).toBeNull()
  })

  test('real git: staged, unstaged, untracked and upstream counts, on both clients', async () => {
    const pair = makeOriginAndCheckout()
    cleanups.push(() => pair.cleanup())
    const co = pair.checkout
    co.commit('ahead', { 'x.md': 'x\n' })
    writeFileSync(join(co.dir, 'x.md'), 'x2\n')
    writeFileSync(join(co.dir, 'staged.md'), 's\n')
    co.git.add(['staged.md'])
    mkdirSync(join(co.dir, 'dir'))
    writeFileSync(join(co.dir, 'dir', 'u.md'), 'u\n')
    const config: [string, string][] = [
      ['status.showUntrackedFiles', 'no'],
      ['status.renames', 'false'],
    ]
    const report = co.git.statusReport({ config })
    expect(report).toMatchObject({ branch: 'main', upstream: 'origin/main', ahead: 1, behind: 0 })
    expect(report.head).toBe(co.git.resolveRef('HEAD'))
    const brief = report.entries.map((e) => [e.path, e.staged, e.unstaged, e.untracked])
    expect(brief).toEqual([
      ['staged.md', true, false, false],
      ['x.md', false, true, false],
      ['dir/u.md', false, false, true],
    ])
    expect(co.git.statusReport({ untrackedFiles: 'normal' }).entries.at(-1)!.path).toBe('dir/')
    expect(co.git.statusReport({ untrackedFiles: 'no' }).entries).toHaveLength(2)
    expect(co.git.statusReport({ paths: ['dir'] }).entries.map((e) => e.path)).toEqual(['dir/u.md'])
    expect(await new AsyncGit(co.dir).statusReport({ config })).toEqual(report)
  })

  test('a detached HEAD has a null branch; a gone upstream has null counts', () => {
    const pair = makeOriginAndCheckout()
    cleanups.push(() => pair.cleanup())
    const co = pair.checkout
    co.git.raw(['branch', '-r', '-d', 'origin/main'])
    expect(co.git.statusReport()).toMatchObject({
      branch: 'main',
      upstream: 'origin/main',
      ahead: null,
      behind: null,
    })
    co.git.raw(['checkout', '-q', '--detach'])
    expect(co.git.statusReport().branch).toBeNull()
  })
})

describe('gitPath and repoState', () => {
  test('gitPath answers inside a linked worktree own git dir for per-worktree names', async () => {
    const fx = fixture()
    fx.commit('one', { 'a.md': 'a\n' })
    const parent = mkdtempSync(join(tmpdir(), 'typed-git-wt-'))
    cleanups.push(() => rmSync(parent, { recursive: true, force: true }))
    const wt = join(parent, 'wt')
    fx.git.worktreeAdd(wt, { detach: true })
    const linked = fx.git.at(wt)
    const common = fx.git.gitCommonDir()!
    expect(linked.gitPath('MERGE_HEAD')).toBe(join(common, 'worktrees', 'wt', 'MERGE_HEAD'))
    expect(linked.gitPath('hooks')).toBe(join(common, 'hooks'))
    expect(linked.gitPaths(['MERGE_HEAD', 'hooks'])).toEqual([
      join(common, 'worktrees', 'wt', 'MERGE_HEAD'),
      join(common, 'hooks'),
    ])
    expect(await new AsyncGit(wt).gitPath('hooks')).toBe(join(common, 'hooks'))
    expect(() => fx.git.gitPaths([])).toThrow(TypeError)
  })

  test('merging, cherry-picking, rebasing and detached, on both clients', async () => {
    const fx = fixture()
    fx.commit('base', { 'a.md': 'base\n' })
    fx.git.raw(['branch', 'side'])
    fx.commit('main side', { 'a.md': 'main\n' })
    fx.git.checkout('side')
    fx.commit('side side', { 'a.md': 'side\n' })
    const asyncGit = new AsyncGit(fx.dir)
    const clean = {
      merging: false,
      rebasing: false,
      applyingMailbox: false,
      cherryPicking: false,
      reverting: false,
      bisecting: false,
      detached: false,
    }
    expect(fx.git.repoState()).toEqual(clean)

    expect(fx.git.merge('main').status).toBe('conflict')
    expect(fx.git.repoState()).toEqual({ ...clean, merging: true })
    expect(await asyncGit.repoState()).toEqual({ ...clean, merging: true })
    fx.git.mergeAbort()

    fx.git.raw(['cherry-pick', 'main'])
    expect(fx.git.repoState()).toEqual({ ...clean, cherryPicking: true })
    fx.git.raw(['cherry-pick', '--abort'])

    expect(fx.git.rebase('main').status).toBe('conflict')
    // A rebase stopped on a conflict has a detached HEAD.
    expect(fx.git.repoState()).toEqual({ ...clean, rebasing: true, detached: true })
    fx.git.rebaseAbort()
    expect(existsSync(fx.git.gitPath('rebase-merge'))).toBe(false)
    expect(fx.git.repoState()).toEqual(clean)
  })
})

describe('worktreeAdd hooksPath', () => {
  test('argv: -c core.hooksPath before worktree add', () => {
    const s = recorder()
    new Git('/r', { runner: s.sync }).worktreeAdd('/w', { detach: true, hooksPath: '/nohooks' })
    expect(s.calls[0]).toEqual([
      '-c',
      'core.hooksPath=/nohooks',
      'worktree',
      'add',
      '--detach',
      '/w',
    ])
  })

  test('real git: the chosen hooks dir runs post-checkout, not the repo one', () => {
    const fx = fixture()
    fx.commit('one', { 'a.md': 'a\n' })
    const parent = mkdtempSync(join(tmpdir(), 'typed-git-hooks-'))
    cleanups.push(() => rmSync(parent, { recursive: true, force: true }))
    const repoHook = join(fx.dir, '.git', 'hooks', 'post-checkout')
    writeFileSync(repoHook, `#!/bin/sh\ntouch "${join(parent, 'repo-hook-ran')}"\n`)
    chmodSync(repoHook, 0o755)
    const empty = join(parent, 'no-hooks')
    mkdirSync(empty)
    fx.git.worktreeAdd(join(parent, 'quiet'), { detach: true, hooksPath: empty })
    expect(existsSync(join(parent, 'repo-hook-ran'))).toBe(false)
    expect(fx.git.at(join(parent, 'quiet')).currentBranch()).toBeNull()
    fx.git.worktreeAdd(join(parent, 'loud'), { detach: true })
    expect(existsSync(join(parent, 'repo-hook-ran'))).toBe(true)
  })
})
