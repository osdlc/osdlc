/**
 * `resolveGitDirs`: the git and common directories read from files, checked
 * against what git itself says for each layout.
 */

import { afterEach, describe, expect, test } from 'vitest'

import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

import { Git, nodeGitDirsFs, resolveGitDirs, type GitDirsFs } from '../src/index.ts'
import { makeGitFixture, type GitFixture } from '../src/testing.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

function fixture(): GitFixture {
  const fx = makeGitFixture()
  cleanups.push(() => fx.cleanup())
  fx.commit('one', { 'a.md': 'a\n' })
  return fx
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// The operating system's real path: through symbolic links (macOS's /var), and
// with a Windows 8.3 short name (`RUNNER~1`, in the runner's TEMP) made long,
// as git prints it. Node's own `realpathSync` keeps a short name.
const real = (p: string) => realpathSync.native(p)

describe('resolveGitDirs on real layouts', () => {
  test('a main checkout: .git is both directories, and the checkout is the main one', () => {
    const fx = fixture()
    const dirs = resolveGitDirs(fx.dir)!
    expect(dirs).toMatchObject({
      dotGitKind: 'directory',
      gitDir: join(fx.dir, '.git'),
      commonDir: join(fx.dir, '.git'),
      commonDirSource: 'self',
      linked: false,
      gitDirExists: true,
      backLink: null,
      backLinkMatches: null,
      mainCheckout: fx.dir,
    })
    expect(real(dirs.gitDir)).toBe(real(fx.git.gitDir()!))
    expect(real(dirs.commonDir)).toBe(real(fx.git.gitCommonDir()!))
  })

  test('a linked worktree: the record, its commondir, and a back-link that matches', () => {
    const fx = fixture()
    const wt = join(tempDir('typed-git-dirs-'), 'wt')
    fx.git.worktreeAdd(wt, { detach: true })
    const git = fx.git.at(wt)
    const dirs = resolveGitDirs(wt)!
    expect(dirs).toMatchObject({
      dotGitKind: 'file',
      commonDirSource: 'commondir',
      linked: true,
      gitDirExists: true,
      backLinkMatches: true,
    })
    expect(real(dirs.gitDir)).toBe(real(git.gitDir()!))
    expect(real(dirs.commonDir)).toBe(real(git.gitCommonDir()!))
    expect(real(dirs.mainCheckout!)).toBe(real(fx.dir))
  })

  test('a relative gitdir line, with CRLF, resolves against the worktree', () => {
    const fx = fixture()
    // A real path: git resolves the relative line against the folder's real
    // path, so through a symlinked temp folder (macOS's /var) the `..` steps
    // would land elsewhere for git.
    const wt = join(real(tempDir('typed-git-dirs-')), 'wt')
    fx.git.worktreeAdd(wt, { detach: true })
    const record = resolveGitDirs(wt)!.gitDir
    // Removed first: Git for Windows makes `.git` hidden, and Windows refuses
    // to open a hidden file for overwriting (EPERM).
    rmSync(join(wt, '.git'))
    writeFileSync(join(wt, '.git'), `gitdir: ${relative(wt, record)}\r\n`)
    expect(resolveGitDirs(wt)!.gitDir).toBe(record)
    expect(new Git(wt).gitDir()).not.toBeNull()
  })

  test('a pruned record: the common directory is inferred from the path', () => {
    const fx = fixture()
    const wt = join(tempDir('typed-git-dirs-'), 'wt')
    fx.git.worktreeAdd(wt, { detach: true })
    const record = resolveGitDirs(wt)!.gitDir
    rmSync(record, { recursive: true, force: true })
    expect(resolveGitDirs(wt)).toMatchObject({
      gitDirExists: false,
      commonDirSource: 'inferred',
      linked: true,
      backLink: null,
    })
    // git records the real path, which differs from fx.dir under a symlinked
    // temp folder (macOS's /var).
    const dirs = resolveGitDirs(wt)!
    expect(dirs.commonDir).toBe(real(join(fx.dir, '.git')))
    expect(dirs.mainCheckout).toBe(real(fx.dir))
  })

  test('a worktree folder copied elsewhere: the record points back at the original', () => {
    const fx = fixture()
    const parent = tempDir('typed-git-dirs-')
    fx.git.worktreeAdd(join(parent, 'wt'), { detach: true })
    cpSync(join(parent, 'wt'), join(parent, 'copy'), { recursive: true })
    expect(resolveGitDirs(join(parent, 'copy'))!.backLinkMatches).toBe(false)
    expect(resolveGitDirs(join(parent, 'wt'))!.backLinkMatches).toBe(true)
  })

  test('a separate git dir and a submodule: a .git file naming a whole repository', () => {
    const parent = tempDir('typed-git-dirs-')
    const work = join(parent, 'work')
    new Git(parent).init(work, { quiet: true })
    new Git(work).raw(['init', '-q', `--separate-git-dir=${join(parent, 'store')}`])
    const dirs = resolveGitDirs(work)!
    expect(dirs).toMatchObject({
      dotGitKind: 'file',
      commonDirSource: 'self',
      linked: false,
      mainCheckout: null,
    })
    expect(real(dirs.gitDir)).toBe(real(join(parent, 'store')))
    expect(dirs.commonDir).toBe(dirs.gitDir)

    const sub = fixture()
    const top = fixture()
    top.git.raw(['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub.dir, 'sub'])
    const subDirs = resolveGitDirs(join(top.dir, 'sub'))!
    expect(real(subDirs.gitDir)).toBe(real(join(top.dir, '.git', 'modules', 'sub')))
    expect(subDirs).toMatchObject({ linked: false, mainCheckout: null })
  })

  test('no .git is null; a .git file with no gitdir line throws, or is null on request', () => {
    const dir = tempDir('typed-git-dirs-')
    expect(resolveGitDirs(dir)).toBeNull()
    expect(resolveGitDirs(join(dir, 'missing'))).toBeNull()
    writeFileSync(join(dir, '.git'), 'not a link\n')
    expect(() => resolveGitDirs(dir)).toThrow(/does not name a git directory/)
    expect(resolveGitDirs(dir, { invalid: 'null' })).toBeNull()
  })

  test('a .git file must start with `gitdir: `, as git reads it', () => {
    const fx = fixture()
    const dir = tempDir('typed-git-dirs-')
    const gitDir = join(fx.dir, '.git')
    for (const text of [`junk\ngitdir: ${gitDir}\n`, `gitdir:${gitDir}\n`]) {
      writeFileSync(join(dir, '.git'), text)
      expect(resolveGitDirs(dir, { invalid: 'null' }), text).toBeNull()
      expect(new Git(dir).raw(['rev-parse', '--git-dir']).stderr, text).toContain(
        'invalid gitfile format',
      )
    }
    writeFileSync(join(dir, '.git'), `gitdir: ${gitDir}\r\n\n`)
    expect(real(resolveGitDirs(dir)!.gitDir)).toBe(real(new Git(dir).gitDir()!))
  })
})

describe('resolveGitDirs with its own reads', () => {
  function memoryFs(files: Record<string, string>, dirs: string[]): GitDirsFs {
    return {
      readText: (p) => files[p] ?? null,
      isDirectory: (p) => dirs.includes(p),
      exists: (p) => p in files || dirs.includes(p),
      realpath: (p) => (p in files || dirs.includes(p) ? p : null),
    }
  }

  // `/w` is not absolute on Windows, where `resolve` puts it on the current
  // drive, and `node:path` writes `\`: there the paths are `C:\w` and so on.
  const at = (p: string) => (process.platform === 'win32' ? `C:${p.replaceAll('/', '\\')}` : p)

  test('reads only through the given fs', () => {
    const fs = memoryFs(
      {
        [at('/w/.git')]: `gitdir: ${at('/m/.git/worktrees/w')}\n`,
        [at('/m/.git/worktrees/w/commondir')]: '../..\n',
        [at('/m/.git/worktrees/w/gitdir')]: `${at('/w/.git')}\n`,
      },
      [at('/m/.git/worktrees/w'), at('/m/.git')],
    )
    expect(resolveGitDirs(at('/w'), { fs })).toEqual({
      workTree: at('/w'),
      dotGit: at('/w/.git'),
      dotGitKind: 'file',
      gitDir: at('/m/.git/worktrees/w'),
      gitDirExists: true,
      commonDir: at('/m/.git'),
      commonDirSource: 'commondir',
      linked: true,
      backLink: at('/w/.git'),
      backLinkMatches: true,
      mainCheckout: at('/m'),
    })
  })

  test('a read that fails for another reason propagates', () => {
    const fs: GitDirsFs = {
      readText: () => {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      },
      isDirectory: () => false,
      exists: () => true,
      realpath: () => null,
    }
    expect(() => resolveGitDirs('/w', { fs })).toThrow('EACCES')
  })

  // A symbolic-link loop fails with ELOOP even as root, unlike a mode bit.
  test.skipIf(process.platform === 'win32')(
    'the default fs reports a symbolic-link loop rather than a missing path',
    () => {
      const dir = tempDir('typed-git-dirs-')
      const loop = join(dir, 'loop')
      symlinkSync(loop, loop)
      expect(() => nodeGitDirsFs.realpath(loop)).toThrow(expect.objectContaining({ code: 'ELOOP' }))
      expect(nodeGitDirsFs.realpath(join(dir, 'missing'))).toBeNull()
      expect(nodeGitDirsFs.realpath(join(dir, 'missing', 'below'))).toBeNull()

      // A record whose back-link cannot be resolved throws: it is not one that names another tree.
      const fx = fixture()
      const wt = join(dir, 'wt')
      fx.git.worktreeAdd(wt, { detach: true })
      writeFileSync(join(resolveGitDirs(wt)!.gitDir, 'gitdir'), `${join(loop, '.git')}\n`)
      expect(() => resolveGitDirs(wt)).toThrow(expect.objectContaining({ code: 'ELOOP' }))
    },
  )

  // Root reads through any mode, and Windows has no mode bits.
  const canDeny = process.platform !== 'win32' && process.getuid?.() !== 0
  test.skipIf(!canDeny)(
    'the default fs reports a permission error rather than a missing file',
    () => {
      const fx = fixture()
      const wt = join(tempDir('typed-git-dirs-'), 'wt')
      fx.git.worktreeAdd(wt, { detach: true })
      const record = resolveGitDirs(wt)!.gitDir
      mkdirSync(record, { recursive: true })
      chmodSync(record, 0o000)
      try {
        expect(() => resolveGitDirs(wt)).toThrow()
      } finally {
        chmodSync(record, 0o755)
      }
    },
  )
})
