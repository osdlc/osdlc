/**
 * `hashObjectFile` and the empty-tree ids, `configAdd`,
 * `configGetRegexp`, `configUnsetAll`, `worktreeLock`, `worktreePrune` with
 * `dryRun`, `revListCount`, `reflog`, `log` with `patch`, `checkoutIndex`,
 * `pull`, clone `noCheckout`, `maintenanceRun`, `submoduleSync`,
 * `mergeBaseIndependent` / `mergeBaseOctopus`, `rmCached` and
 * `remotesWithUrls`.
 */

import { afterEach, describe, expect, test } from 'vitest'

import { FailureError } from '@osdlc/result'

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  AsyncGit,
  cliBackend,
  EMPTY_TREE_SHA1,
  EMPTY_TREE_SHA256,
  emptyTreeId,
  Git,
  type AsyncCommandRunner,
  type CommandResult,
  type CommandRunner,
  type GitFailure,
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

function fixture(opts: { objectFormat?: 'sha256' } = {}): GitFixture {
  const fx = makeGitFixture()
  if (opts.objectFormat === 'sha256') {
    rmSync(join(fx.dir, '.git'), { recursive: true, force: true })
    fx.git.raw(['init', '-q', '--object-format=sha256', '-b', 'main'])
  }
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

/** Records argv, and answers each command in a shape its parser takes. */
function recorder() {
  const calls: string[][] = []
  const reply = (argv: string[]): CommandResult => {
    const stdout =
      argv[0] === 'hash-object'
        ? `${'a'.repeat(40)}\n`
        : argv[0] === 'rev-list'
          ? '0\n'
          : argv[0] === 'rev-parse'
            ? 'sha1\n'
            : ''
    return { exitCode: 0, stdout, stderr: '' }
  }
  const sync: CommandRunner = {
    run(argv) {
      calls.push(argv)
      return reply(argv)
    },
  }
  const async: AsyncCommandRunner = {
    run(argv) {
      calls.push(argv)
      return Promise.resolve(reply(argv))
    },
  }
  return { calls, sync, async }
}

describe('argv, the same on both clients', () => {
  test('every new verb', async () => {
    const s = recorder()
    const a = recorder()
    const sync = new Git('/r', { runner: s.sync })
    const asyncGit = new AsyncGit('/r', { backend: cliBackend({ runner: a.async }) })
    for (const git of [sync, asyncGit]) {
      await git.hashObjectFile('a b.bin', { write: true, noFilters: true, type: 'blob' })
      await git.configAdd('x.y', 'v', { scope: 'local' })
      await git.configGetRegexp('^x\\.', { scope: 'global' })
      await git.configUnsetAll('x.y')
      await git.worktreeLock('/w', { reason: 'on usb' })
      await git.worktreePrune({ dryRun: true, expire: 'now' })
      await git.revListCount({ range: 'a..b', notRefs: ['c'], paths: ['d'] })
      await git.reflog()
      await git.reflog('main', { maxCount: 2 })
      await git.log({ rev: 'HEAD', patch: true, context: 1, relative: true })
      await git.checkoutIndex(['a'], { prefix: '/out/', force: true })
      await git.checkoutIndex(undefined, { all: true })
      await git.pull('origin', 'main', {
        ffOnly: true,
        rebase: false,
        autostash: true,
        quiet: true,
      })
      await git.pull()
      await git.clone('/u', 'd', { noCheckout: true })
      await git.maintenanceRun({ tasks: ['gc', 'commit-graph'], auto: true, quiet: true })
      await git.submoduleSync({ recursive: true, quiet: true, paths: ['s'] })
      await git.mergeBaseIndependent(['a', 'b'])
      await git.mergeBaseOctopus(['a', 'b', 'c'])
      await git.rmCached(['a'], { recursive: true, ignoreUnmatch: true, quiet: true })
      await git.remotesWithUrls()
      await git.objectFormat()
      await git.diffNameOnly({ noRenames: true })
    }
    const want = [
      ['hash-object', '-t', 'blob', '-w', '--no-filters', '--', 'a b.bin'],
      ['config', '--local', '--add', 'x.y', 'v'],
      ['config', '--global', '--get-regexp', '-z', '^x\\.'],
      ['config', '--unset-all', 'x.y'],
      ['worktree', 'lock', '--reason=on usb', '/w'],
      ['worktree', 'prune', '--verbose', '--dry-run', '--expire=now'],
      ['rev-list', '--count', 'a..b', '--not', 'c', '--', 'd'],
      ['log', '--no-show-signature', '-g', '-z', '--format=%H%x1f%gD%x1f%gs', 'HEAD', '--'],
      [
        'log',
        '--no-show-signature',
        '-g',
        '-z',
        '--format=%H%x1f%gD%x1f%gs',
        '--max-count=2',
        'main',
        '--',
      ],
      [
        'log',
        '--no-show-signature',
        '--relative',
        '--patch',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--src-prefix=a/',
        '--dst-prefix=b/',
        '--submodule=short',
        '--inter-hunk-context=0',
        '--unified=1',
        'HEAD',
        '--',
      ],
      ['checkout-index', '-f', '--prefix=/out/', '--', 'a'],
      ['checkout-index', '-a'],
      ['pull', '--no-edit', '--ff-only', '--no-rebase', '--autostash', '--quiet', 'origin', 'main'],
      ['pull', '--no-edit'],
      ['clone', '--no-checkout', '/u', 'd'],
      ['maintenance', 'run', '--auto', '--quiet', '--task=gc', '--task=commit-graph'],
      ['submodule', 'sync', '--recursive', '--quiet', '--', 's'],
      ['merge-base', '--independent', 'a', 'b'],
      ['merge-base', '--octopus', 'a', 'b', 'c'],
      ['rm', '--cached', '-r', '--ignore-unmatch', '-q', '--', 'a'],
      ['remote', '-v'],
      ['rev-parse', '--show-object-format'],
      ['diff', '--name-only', '-z', '--no-renames'],
    ]
    expect(s.calls).toEqual(want)
    expect(a.calls).toEqual(want)
  })

  test('bad arguments throw a TypeError before git runs', () => {
    const s = recorder()
    const git = new Git('/r', { runner: s.sync })
    expect(() => git.checkoutIndex()).toThrow(TypeError)
    expect(() => git.checkoutIndex(['a'], { all: true })).toThrow(TypeError)
    expect(() => git.revListCount({ notRefs: ['a'] })).toThrow(TypeError)
    expect(() => git.revListCount({ refSets: {} })).toThrow(TypeError)
    expect(() => git.revListCount({ refSets: { glob: [''] } })).toThrow(TypeError)
    expect(() => git.log({ refSets: { branches: '' } })).toThrow(TypeError)
    expect(() => git.mergeBaseIndependent([])).toThrow(TypeError)
    expect(() => git.mergeBaseOctopus(['a'])).toThrow(TypeError)
    expect(() => git.rmCached([])).toThrow(TypeError)
    expect(() => git.pull(undefined, 'main')).toThrow(TypeError)
    expect(() => git.log({ context: 2 })).toThrow(TypeError)
    expect(() => git.hashObjectFile('a', { type: 'blobby' as 'blob' })).toThrow(TypeError)
    expect(() => emptyTreeId('md5' as 'sha1')).toThrow(TypeError)
    expect(s.calls).toEqual([])
  })

  test('positive ref sets: after rev and range, before the one --not', async () => {
    for (const make of ['sync', 'async'] as const) {
      const r = recorder()
      const git =
        make === 'sync'
          ? new Git('/r', { runner: r.sync })
          : new AsyncGit('/r', { backend: cliBackend({ runner: r.async }) })
      await git.revListCount({
        rev: 'HEAD',
        refSets: { branches: true },
        notRefSets: { remotes: true },
      })
      await git.revListCount({ refSets: { tags: 'v1', glob: ['refs/x/*'] }, notRefs: ['a'] })
      await git.log({ range: 'a..b', refSets: { remotes: 'origin' }, paths: ['p'] })
      expect(r.calls).toEqual([
        ['rev-list', '--count', 'HEAD', '--branches', '--not', '--remotes', '--'],
        ['rev-list', '--count', '--tags=v1', '--glob=refs/x/*', '--not', 'a', '--'],
        ['log', '--no-show-signature', 'a..b', '--remotes=origin', '--', 'p'],
      ])
    }
  })

  test('revListCount reads digits only', () => {
    for (const stdout of ['1e3\n', '0x10\n', '+5\n', '\n', '-1\n']) {
      const git = new Git('/r', { runner: { run: () => ({ exitCode: 0, stdout, stderr: '' }) } })
      expect(() => git.revListCount({ rev: 'HEAD' }), stdout).toThrow(FailureError)
    }
    const git = new Git('/r', {
      runner: { run: () => ({ exitCode: 0, stdout: '12\n', stderr: '' }) },
    })
    expect(git.revListCount({ rev: 'HEAD' })).toBe(12)
  })
})

describe('objects', () => {
  test('hashObjectFile hashes the bytes, filtered or not, and writes on request', async () => {
    const fx = fixture()
    writeFileSync(join(fx.dir, 'crlf.txt'), 'x\r\n')
    const config: [string, string][] = [['core.autocrlf', 'true']]
    const filtered = fx.git.hashObjectFile('crlf.txt', { config })
    const raw = fx.git.hashObjectFile('crlf.txt', { config, noFilters: true })
    expect(filtered).toBe(fx.git.hashObject('x\n'))
    expect(raw).not.toBe(filtered)
    expect(fx.git.objectExists(raw)).toBe(false)
    expect(await asyncAt(fx.dir).hashObjectFile('crlf.txt', { noFilters: true, write: true })).toBe(
      raw,
    )
    expect(fx.git.objectExists(raw)).toBe(true)
    expect(() => fx.git.hashObjectFile('missing.txt')).toThrow(FailureError)
  })

  test('the empty tree ids match what git hashes, in both formats', async () => {
    const one = fixture()
    expect(one.git.objectFormat()).toBe('sha1')
    expect(one.git.hashObject('', { type: 'tree' })).toBe(EMPTY_TREE_SHA1)
    expect(emptyTreeId(one.git.objectFormat())).toBe(EMPTY_TREE_SHA1)
    const two = fixture({ objectFormat: 'sha256' })
    expect(await asyncAt(two.dir).objectFormat()).toBe('sha256')
    expect(two.git.hashObject('', { type: 'tree' })).toBe(EMPTY_TREE_SHA256)
    expect(emptyTreeId('sha256')).toBe(EMPTY_TREE_SHA256)
  })
})

describe('config', () => {
  test('add, read by pattern, and unset all', async () => {
    const fx = fixture()
    fx.git.configAdd('multi.v', 'one')
    fx.git.configAdd('multi.v', 'two\nlines')
    fx.git.raw(['config', 'multi.flag', 'x'])
    // A key with no `=` reads back as null.
    writeFileSync(
      join(fx.dir, '.git', 'config'),
      readFileSync(join(fx.dir, '.git', 'config'), 'utf8').replace('flag = x', 'flag'),
    )
    expect(fx.git.configGetRegexp('^multi\\.')).toEqual([
      { key: 'multi.v', value: 'one' },
      { key: 'multi.v', value: 'two\nlines' },
      { key: 'multi.flag', value: null },
    ])
    expect(await asyncAt(fx.dir).configGetRegexp('^none\\.')).toEqual([])
    expect(fx.git.configUnsetAll('multi.v')).toBe(true)
    expect(fx.git.configGetAll('multi.v')).toEqual([])
    expect(fx.git.configUnsetAll('multi.v')).toBe(false)
    expect(await asyncAt(fx.dir).configUnsetAll('multi.v')).toBe(false)
  })
})

describe('worktrees', () => {
  test('lock with a reason; prune a gone worktree, dry run first', async () => {
    const fx = fixture()
    fx.commit('one', { 'a.md': 'a\n' })
    const parent = tempDir('typed-git-prune-')
    fx.git.worktreeAdd(join(parent, 'gone'), { detach: true })
    fx.git.worktreeAdd(join(parent, 'kept'), { detach: true })
    fx.git.worktreeLock(join(parent, 'kept'), { reason: 'on usb' })
    expect(fx.git.worktrees().find((w) => w.path.endsWith('kept'))).toMatchObject({
      locked: true,
      lockReason: 'on usb',
    })
    expect(() => fx.git.worktreeLock(join(parent, 'kept'))).toThrow(FailureError)
    rmSync(join(parent, 'gone'), { recursive: true, force: true })
    rmSync(join(parent, 'kept'), { recursive: true, force: true })

    const gone = [{ name: 'gone', reason: 'gitdir file points to non-existent location' }]
    expect(fx.git.worktreePrune({ dryRun: true })).toEqual(gone)
    expect(fx.git.worktreePrune({ dryRun: true, strict: true })).toEqual(gone)
    expect(fx.git.worktreePrune({ dryRun: true, expire: 'never' })).toEqual([])
    expect(fx.git.worktrees()).toHaveLength(3)
    expect(await asyncAt(fx.dir).worktreePrune()).toEqual(gone)
    // The locked one stays.
    expect(fx.git.worktrees()).toHaveLength(2)
    expect(fx.git.worktreePrune()).toEqual([])
  })
  test('strict prune fails on a line it cannot read; the default skips it', async () => {
    const stderr =
      'Removing worktrees/gone: gitdir file points to non-existent location\r\n' +
      'warning: something else\n' +
      'Removing worktrees/a: b: invalid gitdir file\n'
    const answer = (out: { stdout?: string; stderr?: string }): CommandResult => ({
      exitCode: 0,
      stdout: out.stdout ?? '',
      stderr: out.stderr ?? '',
    })
    const at = (out: { stdout?: string; stderr?: string }) => ({
      sync: new Git('/r', { runner: { run: () => answer(out) } }),
      async: new AsyncGit('/r', {
        backend: cliBackend({ runner: { run: () => Promise.resolve(answer(out)) } }),
      }),
    })
    const read = [
      { name: 'gone', reason: 'gitdir file points to non-existent location' },
      // Greedy: the name runs to the last `: `.
      { name: 'a: b', reason: 'invalid gitdir file' },
    ]
    const noisy = at({ stderr })
    expect(noisy.sync.worktreePrune({ dryRun: true })).toEqual(read)
    expect(await noisy.async.worktreePrune({ dryRun: true })).toEqual(read)
    let thrown: unknown
    try {
      noisy.sync.worktreePrune({ dryRun: true, strict: true })
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(FailureError)
    expect((thrown as FailureError<GitFailure>).failure.kind).toBe('exit')
    expect((thrown as FailureError<GitFailure>).failure.unreadable).toBe('warning: something else')
    await expect(noisy.async.worktreePrune({ strict: true })).rejects.toMatchObject({
      failure: { unreadable: 'warning: something else' },
    })
    const tried = noisy.sync.try.worktreePrune({ strict: true })
    expect(tried.ok ? null : tried.error.unreadable).toBe('warning: something else')

    const clean = at({ stderr: stderr.replace('warning: something else\n', '\n  \n') })
    expect(clean.sync.worktreePrune({ strict: true })).toEqual(read)
    // stdout is read too, before stderr, and the line is named without its CR.
    const said = at({ stdout: 'hello\r\n', stderr: 'warning: later\n' })
    expect(() => said.sync.worktreePrune({ strict: true })).toThrow(
      expect.objectContaining({ failure: expect.objectContaining({ unreadable: 'hello' }) }),
    )
    expect(said.sync.worktreePrune()).toEqual([])
    // Other failures name no line.
    const broken = new Git('/r', {
      runner: {
        run: () => ({ exitCode: 128, stdout: '', stderr: 'fatal: not a git repository\n' }),
      },
    })
    const failed = broken.try.worktreePrune({ strict: true })
    expect(failed.ok ? null : failed.error.unreadable).toBeUndefined()
  })
  test("prune reads git 2.34's report from stdout", () => {
    // git 2.34 prints the lines on stdout; 2.35 and later on stderr.
    const git = new Git('/r', {
      runner: {
        run: () => ({
          exitCode: 0,
          stdout: 'Removing worktrees/old: gitdir file points to non-existent location\n',
          stderr: 'Removing worktrees/new: not a valid directory\n',
        }),
      },
    })
    expect(git.worktreePrune({ strict: true })).toEqual([
      { name: 'old', reason: 'gitdir file points to non-existent location' },
      { name: 'new', reason: 'not a valid directory' },
    ])
  })
})

describe('history', () => {
  test('reflog and log refuse a maxCount that is not a non-negative integer', async () => {
    const calls: string[][] = []
    const runner: CommandRunner = {
      run: (argv) => {
        calls.push([...argv])
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }
    const git = new Git('/r', { runner })
    const asyncGit = new AsyncGit('/r', {
      backend: cliBackend({ runner: { run: (a, o) => Promise.resolve(runner.run(a, o)) } }),
    })
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => git.reflog('HEAD', { maxCount: bad }), String(bad)).toThrow(TypeError)
      expect(() => git.log({ maxCount: bad }), String(bad)).toThrow(TypeError)
      await expect(asyncGit.reflog('HEAD', { maxCount: bad }), String(bad)).rejects.toThrow(
        TypeError,
      )
    }
    expect(calls).toEqual([])
    git.reflog('HEAD', { maxCount: 0 })
    expect(calls[0]).toContain('--max-count=0')
  })

  test('forEachRef refuses a count that is not a positive integer, 0 included', async () => {
    const calls: string[][] = []
    const runner: CommandRunner = {
      run: (argv) => {
        calls.push([...argv])
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }
    const git = new Git('/r', { runner })
    const asyncGit = new AsyncGit('/r', {
      backend: cliBackend({ runner: { run: (a, o) => Promise.resolve(runner.run(a, o)) } }),
    })
    // git reads `--count=0` as no limit.
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const message = `typed-git: forEachRef: count must be a positive integer (got ${String(bad)})`
      expect(() => git.forEachRef('refs/heads/', { count: bad }), String(bad)).toThrow(message)
      await expect(asyncGit.forEachRef('refs/heads/', { count: bad }), String(bad)).rejects.toThrow(
        message,
      )
    }
    expect(calls).toEqual([])
    git.forEachRef('refs/heads/', { count: 1 })
    expect(calls[0]).toContain('--count=1')
  })
  test('revListCount, reflog and log with a pinned patch', async () => {
    const fx = fixture()
    fx.commit('one', { 'a.md': 'a\n' })
    fx.git.raw(['branch', 'next'])
    fx.commit('two', { 'next/b.md': 'b\n' })
    fx.commit('three', { 'a.md': 'a2\n' })
    expect(fx.git.revListCount({ rev: 'HEAD' })).toBe(3)
    // A branch named like a folder is the branch.
    expect(fx.git.revListCount({ rev: 'next' })).toBe(1)
    expect(fx.git.revListCount({ range: 'next..HEAD', paths: ['a.md'] })).toBe(1)
    expect(await asyncAt(fx.dir).revListCount({ rev: 'HEAD', notRefs: ['next'] })).toBe(2)
    // What no remote has: `rev-list --count HEAD --branches --not --remotes`.
    fx.git.raw(['update-ref', 'refs/remotes/origin/main', 'HEAD~1'])
    const unpushed = { rev: 'HEAD', refSets: { branches: true }, notRefSets: { remotes: true } }
    expect(fx.git.revListCount(unpushed)).toBe(1)
    expect(await asyncAt(fx.dir).revListCount(unpushed)).toBe(1)
    // A pattern with no glob character is a prefix: `next` reads `refs/heads/next/*`.
    expect(fx.git.revListCount({ refSets: { branches: 'next' } })).toBe(0)
    expect(fx.git.revListCount({ refSets: { branches: 'n*' } })).toBe(1)

    const entries = fx.git.reflog('HEAD', { maxCount: 2 })
    expect(entries).toEqual([
      { sha: fx.git.resolveRef('HEAD'), selector: 'HEAD@{0}', message: 'commit: three' },
      { sha: fx.git.resolveRef('HEAD~1'), selector: 'HEAD@{1}', message: 'commit: two' },
    ])
    expect((await asyncAt(fx.dir).reflog()).length).toBe(3)
    expect(() => fx.git.reflog('refs/heads/nope')).toThrow(FailureError)

    const config: [string, string][] = [
      ['diff.noprefix', 'true'],
      ['diff.context', '9'],
    ]
    const patch = fx.git.log({ rev: 'HEAD', maxCount: 1, format: '%s', patch: true, config })
    expect(patch).toContain('diff --git a/a.md b/a.md')
    expect(patch).toContain('--- a/a.md\n+++ b/a.md\n@@ -1 +1 @@\n-a\n+a2\n')
  })
})

describe('index and files', () => {
  test('checkoutIndex writes index files under a prefix; rmCached untracks and keeps files', async () => {
    const fx = fixture()
    fx.commit('one', { 'a.md': 'a\n', 'd/b.md': 'b\n' })
    const out = tempDir('typed-git-ci-')
    fx.git.checkoutIndex(['a.md'], { prefix: `${out}/` })
    expect(readFileSync(join(out, 'a.md'), 'utf8')).toBe('a\n')
    // Without force, a file already there that differs is refused. Whether git
    // lets one it reads as unchanged stand depends on its stat check, which
    // differs by version, so that case is not asserted.
    writeFileSync(join(out, 'a.md'), 'changed\n')
    expect(() => fx.git.checkoutIndex(['a.md'], { prefix: `${out}/` })).toThrow(FailureError)
    await asyncAt(fx.dir).checkoutIndex(undefined, { all: true, force: true, prefix: `${out}/` })
    expect(readFileSync(join(out, 'd', 'b.md'), 'utf8')).toBe('b\n')

    expect(() => fx.git.rmCached(['d'])).toThrow(FailureError)
    fx.git.rmCached(['d'], { recursive: true, quiet: true })
    expect(fx.git.lsFiles()).toEqual(['a.md'])
    expect(existsSync(join(fx.dir, 'd', 'b.md'))).toBe(true)
    expect(() => fx.git.rmCached(['zzz'])).toThrow(FailureError)
    await asyncAt(fx.dir).rmCached(['zzz'], { ignoreUnmatch: true })
  })
})

describe('remotes, pull and clone', () => {
  test('remotesWithUrls: the first URL is the fetch URL, and a remote with no `url` is listed', () => {
    const fx = fixture()
    fx.git.remoteAdd('up', 'https://example.invalid/up.git')
    fx.git.configAdd('remote.up.url', 'https://example.invalid/two.git')
    fx.git.configSet('remote.nourl.fetch', '+refs/heads/*:refs/remotes/nourl/*')
    // Only a pushurl: git prints `ponly\t`, then the push line.
    fx.git.configSet('remote.ponly.pushurl', '/x/push')
    expect(fx.git.remotesWithUrls()).toEqual([
      { name: 'nourl', fetchUrls: [], pushUrls: [] },
      { name: 'ponly', fetchUrls: [], pushUrls: ['/x/push'] },
      {
        name: 'up',
        fetchUrls: ['https://example.invalid/up.git'],
        pushUrls: ['https://example.invalid/up.git', 'https://example.invalid/two.git'],
      },
    ])
  })
  test('remotesWithUrls groups fetch and push URLs per remote', async () => {
    const fx = fixture()
    fx.git.remoteAdd('o1', 'https://example.com/a.git')
    fx.git.raw(['remote', 'set-url', '--add', '--push', 'o1', 'git@example.com:a.git'])
    fx.git.raw(['remote', 'set-url', '--add', '--push', 'o1', 'git@example.com:b.git'])
    fx.git.remoteAdd('o2', '/x/y')
    const env = { GIT_CONFIG_COUNT: undefined }
    expect(fx.git.remotesWithUrls({ env })).toEqual([
      {
        name: 'o1',
        fetchUrls: ['https://example.com/a.git'],
        pushUrls: ['git@example.com:a.git', 'git@example.com:b.git'],
      },
      { name: 'o2', fetchUrls: ['/x/y'], pushUrls: ['/x/y'] },
    ])
    const rewritten = await asyncAt(fx.dir).remotesWithUrls({
      env,
      config: [['url.https://mirror.example/.insteadOf', 'https://example.com/']],
    })
    expect(rewritten[0]!.fetchUrls).toEqual(['https://mirror.example/a.git'])
  })

  test('pull fast-forwards, and ffOnly refuses a diverged branch', async () => {
    const pair = makeBareAndWorker()
    cleanups.push(() => pair.cleanup())
    pair.worker.commit('one', { 'a.md': 'a\n' })
    pair.worker.git.raw(['push', '-q', '-u', 'origin', 'main'])
    const other = join(pair.parent, 'other')
    new Git(pair.parent).clone(pair.bare.dir, other, { quiet: true })
    const otherGit = new Git(other, { env: { ...IDENTITY } })
    const remoteHead = pair.worker.commit('two', { 'a.md': 'b\n' })
    pair.worker.git.raw(['push', '-q'])
    otherGit.pull(undefined, undefined, { ffOnly: true, quiet: true })
    expect(otherGit.resolveRef('HEAD')).toBe(remoteHead)

    pair.worker.commit('three', { 'a.md': 'c\n' })
    pair.worker.git.raw(['push', '-q'])
    writeFileSync(join(other, 'b.md'), 'local\n')
    otherGit.add(['b.md'])
    otherGit.commit({ message: 'local' })
    await expect(
      new AsyncGit(other).pull('origin', 'main', { ffOnly: true, quiet: true }),
    ).rejects.toThrow(FailureError)
    otherGit.pull('origin', 'main', { rebase: true, quiet: true })
    expect(otherGit.logSubject('HEAD')).toBe('local')
    expect(otherGit.logSubject('HEAD~1')).toBe('three')
  })

  test('clone noCheckout leaves the work tree empty', () => {
    const pair = makeOriginAndCheckout()
    cleanups.push(() => pair.cleanup())
    const parent = tempDir('typed-git-nocheckout-')
    new Git(parent).clone(pair.origin.dir, 'c', { noCheckout: true, quiet: true })
    expect(existsSync(join(parent, 'c', 'README.md'))).toBe(false)
    expect(new Git(join(parent, 'c')).lsTree('HEAD').map((e) => e.path)).toEqual(['README.md'])
  })
})

describe('merge-base forms and maintenance', () => {
  test('independent tips, the octopus base, and null for unrelated histories', async () => {
    const fx = fixture()
    const base = fx.commit('base', { 'a.md': 'a\n' })
    fx.git.raw(['checkout', '-q', '-b', 'x'])
    const x = fx.commit('x', { 'x.md': 'x\n' })
    fx.git.raw(['checkout', '-q', 'main'])
    const main = fx.commit('m', { 'm.md': 'm\n' })
    expect(fx.git.mergeBaseIndependent(['main', 'x', 'main~1']).sort()).toEqual([main, x].sort())
    expect(fx.git.mergeBaseOctopus(['main', 'x'])).toBe(base)
    fx.git.raw(['checkout', '-q', '--orphan', 'lone'])
    fx.git.raw(['rm', '-rqf', '.'])
    fx.commit('lone', { 'l.md': 'l\n' })
    expect(await asyncAt(fx.dir).mergeBaseOctopus(['main', 'lone'])).toBeNull()
  })

  test('maintenanceRun runs a task; an unknown task throws; submoduleSync runs', async () => {
    const fx = fixture()
    fx.commit('one', { 'a.md': 'a\n' })
    fx.git.maintenanceRun({ tasks: ['pack-refs'], quiet: true })
    expect(() => fx.git.maintenanceRun({ tasks: ['nope'] })).toThrow(FailureError)
    await asyncAt(fx.dir).submoduleSync({ recursive: true, quiet: true })
  })
})

describe('diffNoIndex', () => {
  test('two paths with no repository: empty when the same, the diff when not', async () => {
    const dir = tempDir('typed-git-no-index-')
    writeFileSync(join(dir, 'x'), 'a\nb\n')
    writeFileSync(join(dir, 'y'), 'a\nc\n')
    writeFileSync(join(dir, 'z'), 'a\nb\n')
    mkdirSync(join(dir, 'd1'))
    mkdirSync(join(dir, 'd2'))
    writeFileSync(join(dir, 'd1', 'f'), 'a\nb\n')
    writeFileSync(join(dir, 'd2', 'f'), 'a\nc\n')
    const git = new Git(dir)
    // No repository here or above.
    expect(git.raw(['rev-parse', '--git-dir']).exitCode).toBe(128)

    expect(git.diffNoIndex('x', 'z')).toBe('')
    expect(await asyncAt(dir).diffNoIndex('x', 'z')).toBe('')
    const patch = git.diffNoIndex('x', 'y')
    expect(patch).toContain('diff --git a/x b/y\n')
    expect(patch).toContain('@@ -1,2 +1,2 @@\n a\n-b\n+c\n')
    expect(await asyncAt(dir).diffNoIndex('x', 'y')).toBe(patch)
    expect(git.diffNoIndex('x', 'y', { context: 0 })).toContain('@@ -2 +2 @@ a\n-b\n+c\n')
    expect(git.diffNoIndex('x', 'y', { numstat: true })).toBe('1\t1\tx => y\n')
    expect(await asyncAt(dir).diffNoIndex('x', 'y', { stat: true })).toContain('1 file changed')
    expect(git.diffNoIndex('d1', 'd2', { context: 0 })).toContain('diff --git a/d1/f b/d2/f\n')
    expect(git.diffNoIndex(join(dir, 'd1'), join(dir, 'd1'))).toBe('')

    expect(() => git.diffNoIndex('x', 'missing')).toThrow(FailureError)
    await expect(asyncAt(dir).diffNoIndex('missing', 'x')).rejects.toThrow(FailureError)
    expect(git.try.diffNoIndex('x', 'missing').ok).toBe(false)
  })

  test('inside a repository the pinned flags win over its diff config', () => {
    const fx = fixture()
    fx.commit('one', { 'a.md': 'a\n' })
    fx.git.configSet('diff.noprefix', 'true')
    fx.git.configSet('diff.context', '0')
    const outside = tempDir('typed-git-no-index-')
    writeFileSync(join(outside, 'b.md'), 'b\n')
    const patch = fx.git.diffNoIndex('a.md', join(outside, 'b.md'))
    expect(patch).toContain('--- a/a.md\n')
    expect(patch).toContain('@@ -1 +1 @@\n-a\n+b\n')
  })

  test('argv, and what it refuses before git runs', async () => {
    const s = recorder()
    const a = recorder()
    const sync = new Git('/r', { runner: s.sync })
    const asyncGit = new AsyncGit('/r', { backend: cliBackend({ runner: a.async }) })
    const pinned = [
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      '--no-relative',
      '--submodule=short',
      '--inter-hunk-context=0',
    ]
    for (const git of [sync, asyncGit]) {
      await git.diffNoIndex('-x', 'b', { context: 1, binary: true, findRenames: true })
      await git.diffNoIndex('a', './-', { numstat: true })
      await git.diffNoIndex('a', 'b', { stat: true })
    }
    const want = [
      ['diff', ...pinned, '--unified=1', '--binary', '-M', '--no-index', '--', '-x', 'b'],
      ['diff', ...pinned, '--numstat', '--no-index', '--', 'a', './-'],
      ['diff', ...pinned, '--stat', '--no-index', '--', 'a', 'b'],
    ]
    expect(s.calls).toEqual(want)
    expect(a.calls).toEqual(want)

    expect(() => sync.diffNoIndex('-', 'b')).toThrow(TypeError)
    expect(() => sync.diffNoIndex('a', '-')).toThrow(TypeError)
    expect(() => sync.diffNoIndex('a', 'b', { stat: true, numstat: true })).toThrow(TypeError)
    expect(() => sync.diffNoIndex('a', 'b', { stat: true, context: 1 })).toThrow(TypeError)
    expect(() => sync.diffNoIndex('a', 'b', { numstat: true, binary: true })).toThrow(TypeError)
    expect(() => sync.diffNoIndex('a', 'b', { context: -1 })).toThrow(TypeError)
    expect(s.calls).toHaveLength(3)
  })
})
