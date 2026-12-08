/**
 * Methods the TypeScript clients share with the Rust crate:
 * `commitPaths`, `shortSha`, `logOneline`, `fileBytesAt`, `revert` /
 * `restore` / `revertOnly`, `upstreamOfHead` / `pushUpstream`, the cache
 * clone helpers, the worktree helpers and `gitInstall`.
 */

import { afterEach, describe, expect, test } from 'vitest'

import { FailureError } from '@osdlc/result'

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { GitFailure } from '../src/failure.ts'
import { PROBE_TIMEOUT_MS, probeGitVersion, runGitVersion } from '../src/git-version.ts'

import {
  AsyncGit,
  cliBackend,
  Git,
  gitInstall,
  UnsupportedRequest,
  type AsyncCommandRunner,
  type CommandResult,
  type CommandRunner,
} from '../src/index.ts'
import {
  IDENTITY,
  makeBareAndWorker,
  makeGitFixture,
  makeOriginAndCheckout,
  type GitFixture,
} from '../src/testing.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

function fixture(): GitFixture {
  const fx = makeGitFixture()
  cleanups.push(() => fx.cleanup())
  return fx
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function asyncAt(dir: string): AsyncGit {
  return new AsyncGit(dir, { backend: cliBackend({ env: { ...IDENTITY } }) })
}

function recorder() {
  const calls: string[][] = []
  const ok: CommandResult = { exitCode: 0, stdout: '', stderr: '' }
  const sync: CommandRunner = {
    run(argv) {
      calls.push(argv)
      return ok
    },
  }
  const async: AsyncCommandRunner = {
    run(argv) {
      calls.push(argv)
      return Promise.resolve(ok)
    },
  }
  return { calls, sync, async }
}

describe('argv, the same on both clients', () => {
  test('revert, restore, commitPaths, shortSha, logOneline, lsFiles withTree, commit author', async () => {
    const s = recorder()
    const a = recorder()
    const sync = new Git('/r', { runner: s.sync })
    const asyncGit = new AsyncGit('/r', { backend: cliBackend({ runner: a.async }) })
    for (const git of [sync, asyncGit]) {
      await git.revert('abc', { noCommit: true, mainline: 2 })
      await git.revertAbort()
      await git.revertQuit()
      await git.restore(['a b.md'], { source: 'HEAD', staged: true, worktree: true })
      await git.commitPaths('abc')
      await git.shortSha('abc')
      await git.shortSha('abc', { length: 12 })
      await git.logOneline({ range: 'main..topic', maxCount: 5 })
      await git.lsFiles({ withTree: 'HEAD', paths: ['a'] })
      await git.commit({ message: 'm', author: 'A <a@x>' })
    }
    const want = [
      ['revert', '--no-edit', '--no-commit', '-m', '2', 'abc'],
      ['revert', '--abort'],
      ['revert', '--quit'],
      ['restore', '--source=HEAD', '--staged', '--worktree', '--', 'a b.md'],
      [
        'diff-tree',
        '-r',
        '-z',
        '--no-commit-id',
        '--root',
        '--no-renames',
        '--name-only',
        'abc',
        '--',
      ],
      ['rev-parse', '--verify', '--quiet', '--short', 'abc'],
      ['rev-parse', '--verify', '--quiet', '--short=12', 'abc'],
      ['log', '--format=tformat:%h %s', '--max-count=5', 'main..topic', '--'],
      ['ls-files', '-z', '--with-tree=HEAD', '--', 'a'],
      ['commit', '--author=A <a@x>', '-m', 'm'],
    ]
    expect(s.calls).toEqual(want)
    expect(a.calls).toEqual(want)
  })

  test('bad values throw before git runs', () => {
    const s = recorder()
    const git = new Git('/r', { runner: s.sync })
    expect(() => git.restore([])).toThrow(TypeError)
    expect(() => git.revert('abc', { mainline: 0 })).toThrow(RangeError)
    expect(() => git.shortSha('abc', { length: 3 })).toThrow(RangeError)
    expect(() => git.worktreeCreate('.wt', 'b', 'a/b')).toThrow(TypeError)
    expect(() => git.worktreeCreate('.wt', 'b', '..')).toThrow(TypeError)
    expect(s.calls).toEqual([])
  })
})

describe('commitPaths', () => {
  test('a root commit, a rename listing both paths, and names with edge spaces kept whole', async () => {
    const fx = fixture()
    const root = fx.commit('root', { ' lead.md': 'x\n', 'trail.md ': 'y\n', 'old.md': 'z\n' })
    expect(fx.git.commitPaths(root)).toEqual([' lead.md', 'old.md', 'trail.md '])
    fx.git.raw(['mv', 'old.md', 'new.md'])
    fx.git.commit({ message: 'rename' })
    expect(fx.git.commitPaths('HEAD')).toEqual(['new.md', 'old.md'])
    expect(await asyncAt(fx.dir).commitPaths('HEAD')).toEqual(['new.md', 'old.md'])
    expect(() => fx.git.commitPaths('no-such-rev')).toThrow(FailureError)
  })

  test('a branch named like a folder is read as the branch', () => {
    const fx = fixture()
    fx.commit('one', { 'a.md': 'a\n' })
    fx.git.raw(['branch', 'next'])
    fx.commit('two', { 'next/b.md': 'b\n' })
    expect(fx.git.commitPaths('next')).toEqual(['a.md'])
  })
})

describe('shortSha and logOneline', () => {
  test('a unique prefix, or null', async () => {
    const fx = fixture()
    const sha = fx.commit('one', { 'a.md': 'a\n' })
    const short = fx.git.shortSha('HEAD')!
    expect(sha.startsWith(short)).toBe(true)
    expect(fx.git.shortSha('HEAD', { length: 12 })).toBe(sha.slice(0, 12))
    expect(fx.git.shortSha('no-such-rev')).toBeNull()
    expect(await asyncAt(fx.dir).shortSha('no-such-rev')).toBeNull()
  })

  test('short sha and subject per commit, newest first, no decorations', async () => {
    const fx = fixture()
    fx.commit('one', { 'a.md': 'a\n' })
    fx.commit('two', { 'a.md': 'b\n' })
    fx.git.raw(['tag', 'v1'])
    const config: [string, string][] = [['log.decorate', 'full']]
    const lines = fx.git.logOneline({ config })
    expect(lines).toEqual([`${fx.git.shortSha('HEAD')} two`, `${fx.git.shortSha('HEAD~1')} one`])
    expect(await asyncAt(fx.dir).logOneline({ maxCount: 1 })).toEqual(lines.slice(0, 1))
  })
})

describe('fileBytesAt', () => {
  test('the stored bytes, or null for a missing path or rev', async () => {
    const fx = fixture()
    const bytes = Buffer.from([0xff, 0x00, 0x0d, 0x0a, 0x80])
    mkdirSync(join(fx.dir, 'bin'))
    writeFileSync(join(fx.dir, 'bin', 'b.dat'), bytes)
    fx.git.add(['bin/b.dat'])
    fx.git.commit({ message: 'bin' })
    expect(fx.git.fileBytesAt('HEAD', 'bin/b.dat')).toEqual(bytes)
    expect(fx.git.fileBytesAt('HEAD', 'nope')).toBeNull()
    expect(fx.git.fileBytesAt('no-such-rev', 'bin/b.dat')).toBeNull()
    // A tree is not a file.
    expect(fx.git.fileBytesAt('HEAD', 'bin')).toBeNull()
    expect(await asyncAt(fx.dir).fileBytesAt('HEAD', 'bin/b.dat')).toEqual(bytes)
    expect(await asyncAt(fx.dir).fileBytesAt('HEAD', 'nope')).toBeNull()
  })

  test('a client with a runner and no bytes runner refuses', async () => {
    const s = recorder()
    expect(() => new Git('/r', { runner: s.sync }).fileBytesAt('HEAD', 'a')).toThrow(
      UnsupportedRequest,
    )
    await expect(
      new AsyncGit('/r', { backend: cliBackend({ runner: s.async }) }).fileBytesAt('HEAD', 'a'),
    ).rejects.toThrow(UnsupportedRequest)
  })
})

describe('revertOnly', () => {
  test('commits the inverse of the paths it touched and leaves other staged work staged', async () => {
    for (const client of ['sync', 'async'] as const) {
      const fx = fixture()
      fx.commit('base', { 'a.md': 'a\n', 'b.md': 'b\n' })
      const bad = fx.commit('bad', { 'a.md': 'broken\n' })
      writeFileSync(join(fx.dir, 'b.md'), 'staged\n')
      fx.git.add(['b.md'])
      const sha =
        client === 'sync'
          ? fx.git.revertOnly(bad, 'Revert bad', { author: 'Bot <bot@x>' })
          : await asyncAt(fx.dir).revertOnly(bad, 'Revert bad', { author: 'Bot <bot@x>' })
      expect(sha).toBe(fx.git.resolveRef('HEAD'))
      expect(fx.git.logSubject('HEAD')).toBe('Revert bad')
      expect(fx.git.log({ rev: 'HEAD', maxCount: 1, format: '%an <%ae>' }).trim()).toBe(
        'Bot <bot@x>',
      )
      expect(readFileSync(join(fx.dir, 'a.md'), 'utf8')).toBe('a\n')
      expect(fx.git.commitPaths('HEAD')).toEqual(['a.md'])
      expect(fx.git.diffNameOnly({ cached: true })).toEqual(['b.md'])
    }
  })

  test('null for a commit that changes no file', () => {
    const fx = fixture()
    fx.commit('base', { 'a.md': 'a\n' })
    fx.git.commit({ message: 'empty', allowEmpty: true })
    const head = fx.git.resolveRef('HEAD')
    expect(fx.git.revertOnly('HEAD', 'Revert empty')).toBeNull()
    expect(fx.git.resolveRef('HEAD')).toBe(head)
  })

  test('a conflict throws, and the paths are put back as HEAD has them', () => {
    const fx = fixture()
    fx.commit('base', { 'a.md': 'one\n' })
    const bad = fx.commit('bad', { 'a.md': 'two\n' })
    fx.commit('later', { 'a.md': 'three\n' })
    expect(() => fx.git.revertOnly(bad, 'Revert bad')).toThrow(FailureError)
    expect(readFileSync(join(fx.dir, 'a.md'), 'utf8')).toBe('three\n')
    expect(fx.git.statusPorcelain()).toEqual([])
    expect(fx.git.repoState().reverting).toBe(false)
  })

  test('staged or unstaged changes to the paths are refused up front, and stay', async () => {
    for (const client of ['sync', 'async'] as const) {
      for (const how of ['staged, conflicting', 'staged, clean', 'unstaged'] as const) {
        const label = `${client}, ${how}`
        const fx = fixture()
        fx.commit('base', { 'a.md': 'one\n', 'b.md': 'b\n' })
        const bad = fx.commit('bad', { 'a.md': 'two\n' })
        // `staged, clean` stages a.md as it was before `bad`, which the
        // revert would apply cleanly and fold into its commit.
        writeFileSync(join(fx.dir, 'a.md'), how === 'staged, clean' ? 'one\n' : 'mine\n')
        if (how !== 'unstaged') fx.git.add(['a.md'])
        const before = fx.git.statusPorcelain()
        const run =
          client === 'sync'
            ? async () => fx.git.revertOnly(bad, 'Revert bad')
            : () => asyncAt(fx.dir).revertOnly(bad, 'Revert bad')
        const failure = await run().then(
          () => null,
          (error: unknown) => (error as FailureError<GitFailure>).failure,
        )
        expect(failure, label).toMatchObject({
          kind: 'exit',
          message:
            'typed-git: revertOnly: staged or unstaged changes to a.md; commit or stash them first',
        })
        expect(fx.git.resolveRef('HEAD'), label).toBe(bad)
        expect(fx.git.statusPorcelain(), label).toEqual(before)
        expect(fx.git.repoState().reverting, label).toBe(false)
      }
    }
  })

  test('a revert git refuses before changing anything is left alone', async () => {
    const fx = fixture()
    fx.commit('base', { 'a.md': 'one\n', 'b.md': 'b\n' })
    const bad = fx.commit('bad', { 'a.md': 'two\n' })
    // An unmerged index elsewhere: git refuses the revert with exit 128.
    const other = fx.commit('other', { 'b.md': 'b2\n' })
    fx.git.raw(['checkout', '-q', '-b', 'side', `${other}~1`])
    fx.commit('side', { 'b.md': 'side\n' })
    fx.git.raw(['merge', '-q', other])
    expect(() => fx.git.revertOnly(bad, 'Revert bad')).toThrow(FailureError)
    expect(fx.git.repoState().merging).toBe(true)
    expect(readFileSync(join(fx.dir, 'b.md'), 'utf8')).toContain('<<<<<<<')
  })

  test('from a subdirectory: commits the paths from the top level, and rolls back there', async () => {
    for (const client of ['sync', 'async'] as const) {
      const fx = fixture()
      fx.commit('base', { 'a.md': 'a\n', 'sub/b.md': 'b\n' })
      const bad = fx.commit('bad', { 'a.md': 'broken\n', 'sub/b.md': 'broken\n' })
      const sub = join(fx.dir, 'sub')
      const sha =
        client === 'sync'
          ? fx.git.at(sub).revertOnly(bad, 'Revert bad')
          : await asyncAt(sub).revertOnly(bad, 'Revert bad')
      expect(sha, client).toBe(fx.git.resolveRef('HEAD'))
      expect(fx.git.commitPaths('HEAD').sort(), client).toEqual(['a.md', 'sub/b.md'])
      expect(fx.git.statusPorcelain(), client).toEqual([])

      // A commit that fails is rolled back at the top level too.
      const again = fx.commit('bad again', { 'a.md': 'broken\n', 'sub/b.md': 'broken\n' })
      writeFileSync(join(fx.dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', {
        mode: 0o755,
      })
      const run =
        client === 'sync'
          ? async () => fx.git.at(sub).revertOnly(again, 'Revert again')
          : () => asyncAt(sub).revertOnly(again, 'Revert again')
      await expect(run(), client).rejects.toThrow(FailureError)
      expect(fx.git.resolveRef('HEAD'), client).toBe(again)
      expect(fx.git.statusPorcelain(), client).toEqual([])
      expect(fx.git.repoState().reverting, client).toBe(false)
    }
  })
})

describe('upstreamOfHead and pushUpstream', () => {
  test('pushes HEAD to the tracked branch; null without an upstream', async () => {
    const pair = makeBareAndWorker()
    cleanups.push(() => pair.cleanup())
    const w = pair.worker
    w.commit('first', { 'a.md': 'a\n' })
    w.git.raw(['push', '-q', '-u', 'origin', 'main'])
    expect(w.git.upstreamOfHead()).toEqual({ remote: 'origin', merge: 'refs/heads/main' })
    const sha = w.commit('local', { 'x.md': 'x\n' })
    const report = w.git.pushUpstream()!
    expect(report.refs.map((r) => r.flag)).toEqual([' '])
    expect(pair.bare.git.resolveRef('main')).toBe(sha)

    w.git.raw(['checkout', '-q', '-b', 'loose'])
    expect(w.git.upstreamOfHead()).toBeNull()
    expect(w.git.pushUpstream()).toBeNull()
    expect(await asyncAt(w.dir).pushUpstream()).toBeNull()
    w.git.raw(['checkout', '-q', '--detach'])
    expect(await asyncAt(w.dir).upstreamOfHead()).toBeNull()
  })

  test('a rejected push is a value in the report', () => {
    const pair = makeOriginAndCheckout()
    cleanups.push(() => pair.cleanup())
    pair.checkout.commit('local', { 'x.md': 'x\n' })
    // The origin is not bare and has main checked out, so it refuses.
    const report = pair.checkout.git.pushUpstream()!
    expect(report.refs.map((r) => r.flag)).toEqual(['!'])
  })
})

describe('cache clones', () => {
  function origin(): { fx: GitFixture; url: string; v1: string; head: string } {
    const fx = fixture()
    const v1 = fx.commit('one', { 'a.md': 'one\n' })
    fx.git.raw(['tag', 'v1'])
    const head = fx.commit('two', { 'a.md': 'two\n' })
    // A file URL, so a shallow clone is really shallow.
    return { fx, url: `file://${fx.dir}`, v1, head }
  }

  test('cloneAtRef at a tag (shallow), at a sha (full clone, then checkout), and at HEAD', async () => {
    const { url, v1, head } = origin()
    const parent = tempDir('typed-git-cache-')
    const git = new Git(parent)
    git.cloneAtRef(url, 'tag', 'v1')
    expect(git.at(join(parent, 'tag')).resolveRef('HEAD')).toBe(v1)
    expect(git.at(join(parent, 'tag')).revParse('--is-shallow-repository')).toBe('true')
    git.cloneAtRef(url, 'sha', v1)
    expect(git.at(join(parent, 'sha')).resolveRef('HEAD')).toBe(v1)
    await new AsyncGit(parent).cloneAtRef(url, 'tip')
    expect(git.at(join(parent, 'tip')).resolveRef('HEAD')).toBe(head)
  })

  test('cachedCheckout clones once, then refreshes in place, discarding local edits', async () => {
    const { fx, url, v1, head } = origin()
    const parent = tempDir('typed-git-cache-')
    const git = new Git(parent)
    expect(git.cachedCheckout(url, 'c', 'v1')).toEqual({ sha: v1, cloned: true })
    writeFileSync(join(parent, 'c', 'a.md'), 'local edit\n')
    expect(git.cachedCheckout(url, 'c', 'main')).toEqual({ sha: head, cloned: false })
    expect(readFileSync(join(parent, 'c', 'a.md'), 'utf8')).toBe('two\n')
    const three = fx.commit('three', { 'a.md': 'three\n' })
    expect(await new AsyncGit(parent).cachedCheckout(url, 'c')).toEqual({
      sha: three,
      cloned: false,
    })
    expect(git.at(join(parent, 'c')).currentBranch()).toBeNull()
  })

  test('a clone failure that is not a refusal is not retried', () => {
    const parent = tempDir('typed-git-cache-')
    const git = new Git(parent)
    expect(() => git.cloneAtRef(join(parent, 'no-such-repo'), 'x', 'main')).toThrow(FailureError)
  })
})

describe('worktree helpers', () => {
  test('create on a new branch, reuse an existing one, health, discard', async () => {
    const fx = fixture()
    fx.commit('one', { 'a.md': 'a\n' })
    const wt = fx.git.worktreeCreate('.worktrees', 'job-1', 'job-1')
    expect(wt).toBe(join(fx.dir, '.worktrees', 'job-1'))
    expect(fx.git.at(wt).currentBranch()).toBe('job-1')
    expect(fx.git.worktreeIsHealthy(wt)).toBe(true)
    // An existing path is returned as it is.
    expect(fx.git.worktreeCreate('.worktrees', 'other', 'job-1')).toBe(wt)

    fx.git.worktreeDiscard(wt)
    expect(fx.git.worktreeIsHealthy(wt)).toBe(false)
    fx.git.worktreeDiscard(wt) // nothing there: no throw

    // The branch is kept, and checked out again rather than created.
    const asyncGit = asyncAt(fx.dir)
    const again = await asyncGit.worktreeCreate('.worktrees', 'job-1', 'job-2')
    expect(fx.git.at(again).currentBranch()).toBe('job-1')
    expect(await asyncGit.worktreeIsHealthy(again)).toBe(true)
    await asyncGit.worktreeDiscard(again)
    expect(await asyncGit.worktreeIsHealthy(again)).toBe(false)
  })

  test('a folder inside a checkout whose .git link is broken is not healthy', () => {
    const fx = fixture()
    fx.commit('one', { 'a.md': 'a\n' })
    const broken = join(fx.dir, '.worktrees', 'gone')
    mkdirSync(broken, { recursive: true })
    writeFileSync(join(broken, '.git'), `gitdir: ${join(fx.dir, '.git', 'worktrees', 'gone')}\n`)
    expect(fx.git.worktreeIsHealthy(broken)).toBe(false)
    // A plain folder inside the checkout is not a worktree of its own.
    const plain = join(fx.dir, 'plain')
    mkdirSync(plain)
    expect(fx.git.worktreeIsHealthy(plain)).toBe(false)
  })
})

describe('gitInstall', () => {
  test('the git on PATH and its version; null when PATH has none', () => {
    const found = gitInstall()
    expect(found).not.toBeNull()
    expect(found!.path.startsWith('/') || /^[A-Za-z]:\\/.test(found!.path)).toBe(true)
    expect(found!.version).toEqual(new Git(tmpdir()).version())
    expect(gitInstall({ env: { PATH: tempDir('typed-git-empty-path-') } })).toBeNull()
  })

  test("its own probe keeps the caller's time limit; the clients' shared one is capped", () => {
    const limits: (number | undefined)[] = []
    const runner: CommandRunner = {
      run: (_argv, opts) => {
        limits.push(opts?.timeoutMs)
        return { exitCode: 0, stdout: 'git version 2.43.0\n', stderr: '' }
      },
    }
    const minute = 60_000
    runGitVersion(runner, { timeoutMs: minute, report: ['--version'] })
    runGitVersion(runner, { report: ['--version'] })
    probeGitVersion(runner, { timeoutMs: minute, report: ['--version'] })
    expect(limits).toEqual([minute, PROBE_TIMEOUT_MS, PROBE_TIMEOUT_MS])
  })
})
