/**
 * Methods the TypeScript clients share with the Rust crate:
 * `commitPaths`, `shortSha`, `logOneline`, `fileBytesAt`, `revert`,
 * `resetMerge`, `restore`, `revertOnly`, `upstreamOfHead` / `pushUpstream`, the cache
 * clone helpers, the worktree helpers and `gitInstall`.
 */

import { afterEach, describe, expect, test } from 'vitest'

import { FailureError } from '@osdlc/result'

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  test('revert, resetMerge, restore, commitPaths, shortSha, logOneline, lsFiles withTree, commit author', async () => {
    const s = recorder()
    const a = recorder()
    const sync = new Git('/r', { runner: s.sync })
    const asyncGit = new AsyncGit('/r', { backend: cliBackend({ runner: a.async }) })
    for (const git of [sync, asyncGit]) {
      await git.revert('abc', { noCommit: true, mainline: 2 })
      await git.revertAbort()
      await git.revertQuit()
      await git.resetMerge('HEAD')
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
      ['reset', '--merge', 'HEAD', '--'],
      ['restore', '--source=HEAD', '--staged', '--worktree', '--', 'a b.md'],
      [
        'diff-tree',
        '-r',
        '-z',
        '--no-commit-id',
        '--root',
        '--no-renames',
        '--ignore-submodules=none',
        '--name-only',
        'abc',
        '--',
      ],
      ['rev-parse', '--verify', '--quiet', '--short', 'abc'],
      ['rev-parse', '--verify', '--quiet', '--short=12', 'abc'],
      [
        'log',
        '--no-show-signature',
        '--format=tformat:%h %s',
        '--max-count=5',
        'main..topic',
        '--',
      ],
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
    // Windows drops a trailing space from a file name, so `trail.md ` is
    // made elsewhere only; a leading space it keeps.
    const files: Record<string, string> = { ' lead.md': 'x\n', 'old.md': 'z\n' }
    if (process.platform !== 'win32') files['trail.md '] = 'y\n'
    const root = fx.commit('root', files)
    expect(fx.git.commitPaths(root)).toEqual(Object.keys(files).sort())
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

  test('a failure names the argv that ran, binding and -c settings included', async () => {
    const result = { exitCode: 129, stdout: Buffer.alloc(0), stderr: 'usage: git cat-file\n' }
    const s = recorder()
    const bound = { gitDir: '/store.git', config: [['core.abbrev', '12']] } as const
    const sync = new Git('/r', { ...bound, runner: s.sync, bytesRunner: { run: () => result } })
    const async = new AsyncGit('/r', {
      backend: cliBackend({
        ...bound,
        runner: s.async,
        bytesRunner: { run: () => Promise.resolve(result) },
      }),
    })
    const call = { config: [['gc.auto', '0']] } as const
    const argv = ['--git-dir=/store.git', '-c', 'core.abbrev=12', '-c', 'gc.auto=0']
    argv.push('cat-file', 'blob', 'HEAD:a')
    const failed = { ok: false, error: { kind: 'exit', argv } }
    expect(sync.try.fileBytesAt('HEAD', 'a', call)).toMatchObject(failed)
    expect(await async.try.fileBytesAt('HEAD', 'a', call)).toMatchObject(failed)
  })
})

describe('revertOnly', () => {
  const CLIENTS = ['sync', 'async'] as const
  type Client = (typeof CLIENTS)[number]

  function revertOnly(client: Client, fx: GitFixture, rev: string, at: string = fx.dir) {
    return client === 'sync'
      ? (async () => fx.git.at(at).revertOnly(rev, 'Revert'))()
      : asyncAt(at).revertOnly(rev, 'Revert')
  }

  function failureOf(run: Promise<unknown>): Promise<GitFailure | null> {
    return run.then(
      () => null,
      (error: unknown) => (error as FailureError<GitFailure>).failure,
    )
  }

  /** The tree after a rollback: HEAD as it was, nothing but `u.md`'s edit left. */
  function expectRolledBack(fx: GitFixture, head: string, label: string): void {
    expect(fx.git.resolveRef('HEAD'), label).toBe(head)
    expect(fx.git.statusPorcelain(), label).toEqual([' M u.md'])
    expect(readFileSync(join(fx.dir, 'u.md'), 'utf8'), label).toBe('mine\n')
    expect(fx.git.repoState().reverting, label).toBe(false)
  }

  test('commits the inverse of the commit, with the author given', async () => {
    for (const client of CLIENTS) {
      const fx = fixture()
      fx.commit('base', { 'a.md': 'a\n', 'b.md': 'b\n' })
      const bad = fx.commit('bad', { 'a.md': 'broken\n' })
      const sha =
        client === 'sync'
          ? fx.git.revertOnly(bad, 'Revert bad', { author: 'Bot <bot@x>' })
          : await asyncAt(fx.dir).revertOnly(bad, 'Revert bad', { author: 'Bot <bot@x>' })
      expect(sha, client).toBe(fx.git.resolveRef('HEAD'))
      expect(fx.git.logSubject('HEAD'), client).toBe('Revert bad')
      expect(fx.git.log({ rev: 'HEAD', maxCount: 1, format: '%an <%ae>' }).trim()).toBe(
        'Bot <bot@x>',
      )
      expect(readFileSync(join(fx.dir, 'a.md'), 'utf8'), client).toBe('a\n')
      expect(fx.git.commitPaths('HEAD'), client).toEqual(['a.md'])
      expect(fx.git.statusPorcelain(), client).toEqual([])
    }
  })

  test('null for a commit that changes no file, or one already undone', async () => {
    for (const client of CLIENTS) {
      const fx = fixture()
      fx.commit('base', { 'a.md': 'a\n' })
      const empty = fx.commit('empty')
      expect(await revertOnly(client, fx, empty), client).toBeNull()
      const bad = fx.commit('bad', { 'a.md': 'b\n' })
      const head = fx.commit('undo by hand', { 'a.md': 'a\n' })
      // git reverts it cleanly to no change, and leaves REVERT_HEAD behind.
      expect(await revertOnly(client, fx, bad), client).toBeNull()
      expect(fx.git.resolveRef('HEAD'), client).toBe(head)
      expect(fx.git.repoState().reverting, client).toBe(false)
    }
  })

  test('anything staged is refused up front, an unrelated file too, and stays', async () => {
    for (const client of CLIENTS) {
      for (const path of ['a.md', 'other.md']) {
        const label = `${client}, ${path}`
        const fx = fixture()
        fx.commit('base', { 'a.md': 'one\n' })
        const bad = fx.commit('bad', { 'a.md': 'two\n' })
        writeFileSync(join(fx.dir, path), 'staged\n')
        fx.git.add([path])
        const before = fx.git.statusPorcelain()
        expect(await failureOf(revertOnly(client, fx, bad)), label).toMatchObject({
          kind: 'exit',
          message: 'typed-git: revertOnly: changes are staged; commit or unstage them first',
        })
        expect(fx.git.resolveRef('HEAD'), label).toBe(bad)
        expect(fx.git.statusPorcelain(), label).toEqual(before)
        expect(fx.git.repoState().reverting, label).toBe(false)
      }
    }
  })

  test('a conflict rolls back, and an unstaged edit to another file stays', async () => {
    for (const client of CLIENTS) {
      const fx = fixture()
      fx.commit('base', { 'a.md': 'one\n', 'u.md': 'u\n' })
      const bad = fx.commit('bad', { 'a.md': 'two\n' })
      const head = fx.commit('later', { 'a.md': 'three\n' })
      writeFileSync(join(fx.dir, 'u.md'), 'mine\n')
      expect(await failureOf(revertOnly(client, fx, bad)), client).toMatchObject({ exitCode: 1 })
      expect(readFileSync(join(fx.dir, 'a.md'), 'utf8'), client).toBe('three\n')
      expectRolledBack(fx, head, client)
    }
  })

  test('a modify/delete conflict rolls back', async () => {
    for (const client of CLIENTS) {
      const fx = fixture()
      fx.commit('base', { 'a.md': 'a\n', 'f.md': 'f\n', 'u.md': 'u\n' })
      const bad = fx.commit('bad', { 'a.md': 'a2\n', 'f.md': 'f2\n' })
      fx.git.raw(['rm', '-q', 'f.md'])
      const head = fx.commit('delete f')
      writeFileSync(join(fx.dir, 'u.md'), 'mine\n')
      // git stops with `DU f.md` beside a staged a.md.
      expect(await failureOf(revertOnly(client, fx, bad)), client).toMatchObject({ exitCode: 1 })
      expect(existsSync(join(fx.dir, 'f.md')), client).toBe(false)
      expectRolledBack(fx, head, client)
    }
  })

  test('a path renamed after the commit: a clean revert commits it; a conflict rolls back', async () => {
    const lines = '1\n2\n3\n4\n5\n6\n7\n8\n'
    for (const client of CLIENTS) {
      const fx = fixture()
      fx.commit('base', { 'a.md': lines, 'u.md': 'u\n' })
      const bad = fx.commit('bad', { 'a.md': lines.replace('2\n', 'two\n') })
      fx.git.raw(['mv', 'a.md', 'b.md'])
      fx.commit('rename')
      const sha = await revertOnly(client, fx, bad)
      expect(sha, client).toBe(fx.git.resolveRef('HEAD'))
      expect(fx.git.commitPaths('HEAD'), client).toEqual(['b.md'])
      expect(readFileSync(join(fx.dir, 'b.md'), 'utf8'), client).toBe(lines)
      expect(fx.git.statusPorcelain(), client).toEqual([])

      const again = fx.commit('bad again', { 'b.md': lines.replace('2\n', 'two\n') })
      fx.git.raw(['mv', 'b.md', 'c.md'])
      const head = fx.commit('rename and edit', { 'c.md': lines.replace('2\n', 'TWO\n') })
      writeFileSync(join(fx.dir, 'u.md'), 'mine\n')
      // git follows the rename and stops with `UU c.md`.
      expect(await failureOf(revertOnly(client, fx, again)), client).toMatchObject({
        exitCode: 1,
      })
      expectRolledBack(fx, head, client)
    }
  })

  test('a commit that fails after the revert re-created a file rolls back', async () => {
    for (const client of CLIENTS) {
      const fx = fixture()
      fx.commit('base', { 'a.md': 'a\n', 'f.md': 'f\n', 'u.md': 'u\n' })
      fx.git.raw(['rm', '-q', 'f.md'])
      const bad = fx.commit('delete f')
      writeFileSync(join(fx.dir, 'u.md'), 'mine\n')
      writeFileSync(join(fx.dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho no\nexit 1\n', {
        mode: 0o755,
      })
      const failure = await failureOf(revertOnly(client, fx, bad))
      expect(failure?.detail, client).toContain('no')
      expect(existsSync(join(fx.dir, 'f.md')), client).toBe(false)
      expectRolledBack(fx, bad, client)
    }
  })

  test('a revert git refuses, for an unstaged edit to a file it touches, is left alone', async () => {
    const lines = '1\n2\n3\n4\n5\n6\n7\n8\n'
    for (const client of CLIENTS) {
      const fx = fixture()
      fx.commit('base', { 'a.md': lines })
      const bad = fx.commit('bad', { 'a.md': lines.replace('2\n', 'two\n') })
      fx.git.raw(['mv', 'a.md', 'b.md'])
      const head = fx.commit('rename')
      // The edit is to the renamed path, which the revert would change.
      writeFileSync(join(fx.dir, 'b.md'), `${lines}mine\n`)
      expect(await failureOf(revertOnly(client, fx, bad)), client).toMatchObject({
        exitCode: 128,
      })
      expect(fx.git.resolveRef('HEAD'), client).toBe(head)
      expect(fx.git.statusPorcelain(), client).toEqual([' M b.md'])
      expect(readFileSync(join(fx.dir, 'b.md'), 'utf8'), client).toBe(`${lines}mine\n`)
      expect(fx.git.repoState().reverting, client).toBe(false)
    }
  })

  // One test per client and marker: each runs a dozen git commands, which
  // together outran the test timeout on Windows.
  const underWaySetups: Record<string, (fx: GitFixture) => void> = {
    // `-s ours --no-commit`: MERGE_HEAD with nothing staged.
    MERGE_HEAD: (fx) => {
      fx.git.raw(['checkout', '-q', '-b', 'side', 'HEAD~1'])
      fx.commit('side', { 'side.md': 's\n' })
      fx.git.raw(['checkout', '-q', 'main'])
      fx.git.raw(['merge', '-q', '--no-commit', '-s', 'ours', 'side'])
    },
    // A cherry-pick sequence stopped on a conflict: CHERRY_PICK_HEAD and a sequencer.
    CHERRY_PICK_HEAD: (fx) => {
      fx.git.raw(['checkout', '-q', '-b', 'side', 'HEAD~1'])
      const one = fx.commit('one', { 'a.md': 'side\n' })
      const two = fx.commit('two', { 'b.md': 'side\n' })
      fx.git.raw(['checkout', '-q', 'main'])
      expect(fx.git.raw(['cherry-pick', one, two]).exitCode).toBe(1)
    },
    // A multi-commit revert stopped on a conflict: REVERT_HEAD and a sequencer.
    REVERT_HEAD: (fx) => {
      const later = fx.commit('later', { 'a.md': 'three\n', 'b.md': 'b2\n' })
      expect(fx.git.raw(['revert', '--no-edit', later, 'HEAD~2']).exitCode).toBe(1)
    },
  }
  test.each(
    CLIENTS.flatMap((client) =>
      Object.keys(underWaySetups).map((marker) => [client, marker] as const),
    ),
  )('an operation under way is refused up front, and stays: %s, %s', async (client, marker) => {
    const fx = fixture()
    fx.commit('base', { 'a.md': 'one\n', 'b.md': 'b\n' })
    const bad = fx.commit('bad', { 'a.md': 'two\n' })
    underWaySetups[marker]!(fx)
    const head = fx.git.resolveRef('HEAD')
    const sequencer = existsSync(join(fx.dir, '.git', 'sequencer'))
    const before = fx.git.statusPorcelain()
    expect(await failureOf(revertOnly(client, fx, bad))).toMatchObject({
      kind: 'exit',
      message: `typed-git: revertOnly: ${marker} exists: a merge, cherry-pick, revert, rebase or am is under way; finish or abort it first`,
    })
    expect(fx.git.resolveRef('HEAD')).toBe(head)
    expect(fx.git.statusPorcelain()).toEqual(before)
    expect(existsSync(join(fx.dir, '.git', marker))).toBe(true)
    expect(existsSync(join(fx.dir, '.git', 'sequencer'))).toBe(sequencer)
  })

  test("a refusal names the bound client's whole argv", async () => {
    const fx = fixture()
    fx.commit('base', { 'a.md': 'one\n' })
    const bad = fx.commit('bad', { 'a.md': 'two\n' })
    const gitDir = join(fx.dir, '.git')
    const binding = { gitDir, workTree: fx.dir, config: [['k.v', 'x']] as const }
    const head = [`--git-dir=${gitDir}`, `--work-tree=${fx.dir}`, '-c', 'k.v=x']
    const clients = {
      sync: () => new Git(fx.dir, binding).revertOnly(bad, 'Revert'),
      async: () =>
        new AsyncGit(fx.dir, {
          backend: cliBackend({ ...binding, env: { ...IDENTITY } }),
        }).revertOnly(bad, 'Revert'),
    }
    for (const [client, run] of Object.entries(clients)) {
      writeFileSync(join(fx.dir, 'new.md'), 'n\n')
      fx.git.raw(['add', 'new.md'])
      const staged = await failureOf((async () => run())())
      expect(staged?.argv.slice(0, 5), client).toEqual([...head, 'diff'])
      fx.git.raw(['rm', '-q', '--cached', 'new.md'])

      mkdirSync(join(gitDir, 'sequencer'))
      const underWay = await failureOf((async () => run())())
      expect(underWay?.argv.slice(0, 5), client).toEqual([...head, 'rev-parse'])
      rmSync(join(gitDir, 'sequencer'), { recursive: true })
    }
  })

  test('an intent-to-add entry, and a submodule commit config hides, count as staged', async () => {
    const sub = fixture()
    const first = sub.commit('s1', { 's.md': '1\n' })
    const second = sub.commit('s2', { 's.md': '2\n' })
    for (const client of CLIENTS) {
      const fx = fixture()
      fx.commit('base', { 'a.md': 'one\n' })
      const bad = fx.commit('bad', { 'a.md': 'two\n' })
      writeFileSync(join(fx.dir, 'new.md'), 'n\n')
      fx.git.raw(['add', '-N', 'new.md'])
      expect(await failureOf(revertOnly(client, fx, bad)), client).toMatchObject({
        message: 'typed-git: revertOnly: changes are staged; commit or unstage them first',
      })
      fx.git.raw(['rm', '-q', '--cached', 'new.md'])

      fx.git.raw(['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub.dir, 'sub'])
      const inSub = new Git(join(fx.dir, 'sub'))
      inSub.raw(['checkout', '-q', first])
      const added = fx.commit('add sub')
      fx.git.configSet('submodule.sub.ignore', 'all')
      inSub.raw(['checkout', '-q', second])
      fx.git.add(['sub'])
      expect(await failureOf(revertOnly(client, fx, bad)), client).toMatchObject({
        message: 'typed-git: revertOnly: changes are staged; commit or unstage them first',
      })
      expect(fx.git.resolveRef('HEAD'), client).toBe(added)

      // A revert of only a submodule commit is committed, not read as no
      // change. Committed as staged: `add --all` would unstage it under `all`.
      // Under `diff.ignoreSubmodules=all`, git 2.34's `commit` would call the
      // revert "nothing to commit" but for `--allow-empty`.
      fx.git.commit({ message: 'bump sub' })
      fx.git.configSet('diff.ignoreSubmodules', 'all')
      const bump = fx.git.resolveRef('HEAD')!
      const sha = await revertOnly(client, fx, bump)
      expect(sha, client).toBe(fx.git.resolveRef('HEAD'))
      expect(fx.git.raw(['ls-tree', 'HEAD', 'sub']).stdout, client).toContain(first)
    }
  })

  test('a rollback git refuses is reported, and the revert is left for git revert --abort', async () => {
    for (const client of CLIENTS) {
      const fx = fixture()
      fx.commit('base', { 'f.md': 'one\n' })
      const bad = fx.commit('bad', { 'f.md': 'two\n' })
      // The hook rewrites the reverted file and fails, printing nothing:
      // `MM f.md`, which `reset --merge` refuses.
      writeFileSync(
        join(fx.dir, '.git', 'hooks', 'pre-commit'),
        '#!/bin/sh\necho rewritten > f.md\nexit 1\n',
        { mode: 0o755 },
      )
      const failure = await failureOf(revertOnly(client, fx, bad))
      expect(failure?.kind, client).toBe('exit')
      expect(failure?.message, client).toBe(
        "typed-git: revertOnly: git commit: exit 1; the rollback failed too: git reset: error: Entry 'f.md' not uptodate. Cannot merge. (exit 128), so the revert is left in place: restore the files it names (git restore <path>), then run git revert --abort",
      )
      // The reset's own failure, with its real exit code.
      expect(failure?.exitCode, client).toBe(128)
      expect(failure?.argv.slice(-4), client).toEqual(['reset', '--merge', 'HEAD', '--'])
      expect(fx.git.repoState().reverting, client).toBe(true)
      expect(fx.git.statusPorcelain(), client).toEqual(['MM f.md'])
      // As the message says: restore the file it names, then abort.
      fx.git.raw(['restore', 'f.md'])
      fx.git.raw(['revert', '--abort'])
      expect(fx.git.statusPorcelain(), client).toEqual([])
      expect(fx.git.resolveRef('HEAD'), client).toBe(bad)
    }
  })

  test('from a subdirectory: commits the whole revert, and rolls back the whole tree', async () => {
    for (const client of CLIENTS) {
      const fx = fixture()
      fx.commit('base', { 'a.md': 'a\n', 'sub/b.md': 'b\n' })
      const bad = fx.commit('bad', { 'a.md': 'broken\n', 'sub/b.md': 'broken\n' })
      const sub = join(fx.dir, 'sub')
      const sha = await revertOnly(client, fx, bad, sub)
      expect(sha, client).toBe(fx.git.resolveRef('HEAD'))
      expect(fx.git.commitPaths('HEAD').sort(), client).toEqual(['a.md', 'sub/b.md'])
      expect(fx.git.statusPorcelain(), client).toEqual([])

      const again = fx.commit('bad again', { 'a.md': 'broken\n', 'sub/b.md': 'broken\n' })
      writeFileSync(join(fx.dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', {
        mode: 0o755,
      })
      expect(await failureOf(revertOnly(client, fx, again, sub)), client).not.toBeNull()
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
    // The cache is a clone of the test's own, so Git for Windows' system
    // `core.autocrlf = true` would check `a.md` out with CRLF.
    const git = new Git(parent, { config: [['core.autocrlf', 'false']] })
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
