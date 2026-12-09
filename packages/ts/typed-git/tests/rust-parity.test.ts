/**
 * Behaviour shared with the Rust twin: `--` after a revision in
 * `show` and `checkout`, `mergeBase`'s error-line guard, output a verb cannot
 * read throwing rather than reading as `NaN` or a dropped path,
 * `commitOnly`, and the remotes composites' early refusal and git failure.
 */

import { afterEach, describe, expect, test } from 'vitest'

import { FailureError } from '@osdlc/result'

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, normalize } from 'node:path'

import {
  AsyncGit,
  cliBackend,
  Git,
  type AsyncCommandRunner,
  type CommandResult,
  type CommandRunner,
} from '../src/index.ts'
import { thrownGitFailure } from '../src/failure.ts'
import { IDENTITY, makeGitFixture, makeOriginAndCheckout, type GitFixture } from '../src/testing.ts'
import { parseStatusV2 } from '../src/verbs.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

function fixture(): GitFixture {
  const fx = makeGitFixture()
  cleanups.push(() => fx.cleanup())
  return fx
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'typed-git-parity-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const OK = (stdout: string, stderr = ''): CommandResult => ({ exitCode: 0, stdout, stderr })

/** A runner that answers every call with `answer(argv)`, and records each argv. */
function scripted(answer: (argv: string[]) => CommandResult): {
  runner: CommandRunner
  async: AsyncCommandRunner
  calls: string[][]
} {
  const calls: string[][] = []
  const run = (argv: string[]): CommandResult => {
    if (argv.length === 1 && argv[0] === '--version') return OK('git version 2.50.1\n')
    calls.push(argv)
    return answer(argv)
  }
  return { runner: { run }, async: { run: async (argv) => run(argv) }, calls }
}

const clients = (fx: GitFixture) =>
  [
    ['sync', fx.git],
    ['async', new AsyncGit(fx.dir, { backend: cliBackend({ env: { ...IDENTITY } }) })],
  ] as const

describe('the `--` after a revision', () => {
  // Windows allows no `:` in a file name.
  test.skipIf(process.platform === 'win32')(
    'showAtRev reads a work-tree path spelled like its object name as the object',
    async () => {
      const fx = fixture()
      fx.commit('first', { 'docs/a.md': 'one\n' })
      // A folder `HEAD:docs` holding `a.md`: the bare `HEAD:docs/a.md` is now
      // both a revision and a file name, and git refuses it without `--`.
      const spelled = join(fx.dir, 'HEAD:docs')
      mkdirSync(spelled)
      writeFileSync(join(spelled, 'a.md'), 'not the blob\n')
      const bare = fx.git.raw(['show', 'HEAD:docs/a.md'])
      expect(bare.exitCode).toBe(128)
      expect(bare.stderr).toContain('both revision and filename')
      for (const [, git] of clients(fx)) {
        expect(await git.showAtRev('HEAD', 'docs/a.md')).toBe('one\n')
        expect(await git.showAtRevChecked('HEAD', 'docs/a.md')).toBe('one\n')
      }
    },
  )

  test('checkout of a name that is only a file is refused, not a restore of the file', async () => {
    const fx = fixture()
    fx.commit('first', { 'file.md': 'committed\n' })
    for (const [, git] of clients(fx)) {
      writeFileSync(join(fx.dir, 'file.md'), 'local edit\n')
      // Without `--`, git would restore file.md from the index and exit 0.
      await expect(Promise.resolve().then(() => git.checkout('file.md'))).rejects.toThrow(
        FailureError,
      )
      expect(readFileSync(join(fx.dir, 'file.md'), 'utf8')).toBe('local edit\n')
    }
    const { runner, calls } = scripted(() => OK(''))
    new Git('/r', { runner }).checkout('main', { force: true })
    expect(calls[0]).toEqual(['checkout', '--force', 'main', '--'])
  })
})

describe('mergeBase', () => {
  test('runs under LC_ALL=C and throws on exit 1 with an error line', async () => {
    const envs: Array<Record<string, string | undefined> | undefined> = []
    const runner: CommandRunner = {
      run: (argv, opts) => {
        envs.push(opts?.env)
        return { exitCode: 1, stdout: '', stderr: 'error: object abc is a tree\n' }
      },
    }
    expect(() => new Git('/r', { runner }).mergeBase('a', 'b')).toThrow(FailureError)
    expect(envs.at(-1)?.['LC_ALL']).toBe('C')
    const unrelated = scripted(() => ({ exitCode: 1, stdout: '', stderr: '' }))
    expect(new Git('/r', { runner: unrelated.runner }).mergeBase('a', 'b')).toBeNull()
    await expect(
      new AsyncGit('/r', {
        backend: cliBackend({
          runner: scripted(() => ({ exitCode: 1, stdout: '', stderr: 'fatal: x\n' })).async,
        }),
      }).mergeBase('a', 'b'),
    ).rejects.toThrow(FailureError)
  })
})

describe('output a verb cannot read throws', () => {
  test('a numstat count or an ignore line that is not a number', () => {
    const numstat = scripted(() => OK('x\t1\ta.md\0'))
    expect(() => new Git('/r', { runner: numstat.runner }).diffTreeNumstat('HEAD')).toThrow(
      FailureError,
    )
    const binary = scripted(() => OK('-\t-\tb.bin\0'))
    expect(new Git('/r', { runner: binary.runner }).diffTreeNumstat('HEAD')).toEqual([
      { path: 'b.bin', linesAdded: null, linesDeleted: null },
    ])
    const ignore = scripted(() => OK('x\0NaN\0p\0q\0'))
    expect(() => new Git('/r', { runner: ignore.runner }).checkIgnoreVerbose(['q'])).toThrow(
      FailureError,
    )
    const plus = scripted(() => OK('.gitignore\0+3\0p\0q\0'))
    expect(() => new Git('/r', { runner: plus.runner }).checkIgnoreVerbose(['q'])).toThrow(
      FailureError,
    )
  })

  test('gitPaths with a path more or fewer than the names asked for', () => {
    const short = scripted(() => OK('/r/.git/HEAD\n'))
    expect(() => new Git('/r', { runner: short.runner }).gitPaths(['HEAD', 'config'])).toThrow(
      FailureError,
    )
    const crlf = scripted(() => OK('/r/.git/HEAD\r\n/r/.git/config\r\n'))
    // In the platform's own form, as git's paths are given: `\r\.git\HEAD`
    // on Windows, as the Rust twin's `PathBuf` has it there.
    expect(new Git('/r', { runner: crlf.runner }).gitPaths(['HEAD', 'config'])).toEqual(
      ['/r/.git/HEAD', '/r/.git/config'].map(normalize),
    )
  })

  test('parseStatusV2 is null for records it cannot read, and statusReport throws', () => {
    const v2 = (...records: string[]) => records.map((r) => `${r}\0`).join('')
    for (const bad of [
      v2('1 MM N... 100644'),
      v2('1 Z. N... 100644 100644 100644 aaa bbb x'),
      v2('u XY N... 1 2 3 4 a b c x'),
      // A rename whose source record never came.
      v2('2 R. N... 100644 100644 100644 aaa aaa R100 after.md'),
      v2('2 R. N... 100644 100644 100644 aaa aaa R101 after.md', 'before.md'),
      v2('2 R. N... 100644 100644 100644 aaa aaa X50 after.md', 'before.md'),
    ]) {
      expect(parseStatusV2(bad), bad).toBeNull()
    }
    // A record kind it does not know is skipped, not a failure.
    expect(parseStatusV2(v2('# branch.head main', 'z new kind'))?.branch).toBe('main')
    // Both ahead/behind counts or neither.
    expect(parseStatusV2(v2('# branch.ab +1 -x'))).toMatchObject({ ahead: null, behind: null })
    const bad = scripted(() => OK('1 Z. N... 100644 100644 100644 aaa bbb x\0'))
    expect(() => new Git('/r', { runner: bad.runner }).statusReport()).toThrow(FailureError)
  })
})

describe('commitOnly', () => {
  test('commits only the paths, read literally, with an author, on both clients', async () => {
    const fx = fixture()
    fx.commit('first', { 'a.md': 'a\n' })
    // `[ab].md`, not `*.md`: Windows allows it as a file name.
    writeFileSync(join(fx.dir, '[ab].md'), 'glob\n')
    writeFileSync(join(fx.dir, 'a.md'), 'a2\n')
    writeFileSync(join(fx.dir, 'b.md'), 'b\n')
    fx.git.rawChecked(['add', '--', 'b.md'])
    // As a glob `[ab].md` would take a.md and b.md; read literally it is one
    // untracked file, which git refuses.
    expect(() => fx.git.commitOnly(['[ab].md'], 'glob')).toThrow(FailureError)
    const sha = fx.git.commitOnly(['a.md'], 'Add a', { author: 'Ada <ada@example.com>' })
    expect(fx.git.resolveRef('HEAD')).toBe(sha)
    expect(fx.git.rawChecked(['log', '-1', '--format=%an|%s']).stdout).toBe('Ada|Add a\n')
    // b.md stays staged and out of the commit.
    expect(fx.git.statusPorcelain()).toContain('A  b.md')
    const async = new AsyncGit(fx.dir, { backend: cliBackend({ env: { ...IDENTITY } }) })
    writeFileSync(join(fx.dir, 'a.md'), 'a3\n')
    const second = await async.commitOnly(['a.md'], 'Again')
    expect(await async.resolveRef('HEAD')).toBe(second)
    expect(() => fx.git.commitOnly([], 'nothing')).toThrow(TypeError)
  })

  test('a HEAD that names no commit after the commit is the classified git failure', () => {
    const { runner, calls } = scripted((argv) =>
      argv[0] === 'rev-parse' ? { exitCode: 1, stdout: '', stderr: '' } : OK(''),
    )
    let thrown: unknown
    try {
      new Git('/r', { runner }).commitOnly(['a.md'], 'msg')
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(FailureError)
    const failure = thrownGitFailure(thrown)!
    expect(failure.kind).toBe('exit')
    expect(failure.message).toContain('HEAD names no commit')
    expect(calls.map((c) => c.join(' '))).toEqual([
      'commit -m msg -- a.md',
      'rev-parse --verify --quiet HEAD',
    ])
  })

  test('revertOnly answers the new commit sha, and null for a commit that changes nothing', () => {
    const fx = fixture()
    fx.commit('first', { 'a.md': 'a\n' })
    const change = fx.commit('change', { 'a.md': 'b\n' })
    const sha = fx.git.revertOnly(change, 'Undo')
    expect(sha).toBe(fx.git.resolveRef('HEAD'))
    const empty = fx.commit('empty', {})
    expect(fx.git.revertOnly(empty, 'Undo')).toBeNull()
  })
})

describe('worktreeIsHealthy', () => {
  test('a worktree whose record was pruned is false on both clients', async () => {
    const fx = fixture()
    fx.commit('first', { 'a.md': 'a\n' })
    const wt = join(tempDir(), 'wt')
    fx.git.worktreeAdd(wt, { detach: true })
    for (const [, git] of clients(fx)) expect(await git.worktreeIsHealthy(wt)).toBe(true)
    rmSync(join(fx.dir, '.git', 'worktrees', 'wt'), { recursive: true, force: true })
    for (const [, git] of clients(fx)) expect(await git.worktreeIsHealthy(wt)).toBe(false)
  })
})

describe('the remotes composites', () => {
  test('cloneAtRef refuses a `-`-led ref before anything is cloned', async () => {
    const sync = scripted(() => OK(''))
    expect(() => new Git('/r', { runner: sync.runner }).cloneAtRef('u', 'd', '-x')).toThrow(
      TypeError,
    )
    expect(sync.calls).toEqual([])
    const async = scripted(() => OK(''))
    await expect(
      new AsyncGit('/r', { backend: cliBackend({ runner: async.async }) }).cloneAtRef(
        'u',
        'd',
        '-x',
      ),
    ).rejects.toThrow(TypeError)
    expect(async.calls).toEqual([])
  })

  test('cloneAtRef checks out a sha with `--`, and a folder named like the ref is no path', () => {
    const pair = makeOriginAndCheckout()
    cleanups.push(() => pair.cleanup())
    const sha = pair.origin.commit('docs', { 'docs/a.md': 'a\n' })
    pair.origin.git.rawChecked(['branch', 'docs'])
    const dest = join(tempDir(), 'clone')
    pair.checkout.git.cloneAtRef(pair.origin.dir, dest, sha)
    expect(new Git(dest).resolveRef('HEAD')).toBe(sha)
    const named = join(tempDir(), 'named')
    pair.checkout.git.cloneAtRef(pair.origin.dir, named, 'docs')
    expect(new Git(named).currentBranch()).toBe('docs')
  })

  test('cachedCheckout with no HEAD commit throws the classified git failure', async () => {
    const dir = tempDir()
    const dest = join(dir, 'cache')
    // The clone "succeeds" and HEAD then names no commit.
    const { runner, async } = scripted((argv) =>
      argv.includes('rev-parse') ? { exitCode: 1, stdout: '', stderr: '' } : OK(''),
    )
    const check = (thrown: unknown) => {
      expect(thrown).toBeInstanceOf(FailureError)
      const failure = thrownGitFailure(thrown)!
      expect(failure.kind).toBe('exit')
      expect(failure.message).toContain('has no HEAD commit')
    }
    let thrown: unknown
    try {
      new Git(dir, { runner }).cachedCheckout('u', dest)
    } catch (error) {
      thrown = error
    }
    check(thrown)
    await new AsyncGit(dir, { backend: cliBackend({ runner: async }) })
      .cachedCheckout('u', dest)
      .then(
        () => expect.unreachable(),
        (error: unknown) => check(error),
      )
  })
})
