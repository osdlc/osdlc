/**
 * Find a checkout's git directory and common directory by reading files, with
 * no git process: for callers that run where git may be missing, before it
 * is safe to spawn one, or too often to spawn one each time.
 *
 * git's own rules, as `setup.c` reads them:
 *
 * - `<dir>/.git` is a folder: it is the git directory, and the common
 *   directory too unless it holds a `commondir` file.
 * - `<dir>/.git` is a file: it starts with `gitdir: ` and names the git
 *   directory, relative to the folder the file is in. As in git's
 *   `read_gitfile_gently`, only the line endings at the end are dropped:
 *   anything else after `gitdir: ` is the path, and a file that does not
 *   start that way names nothing. A linked worktree's `.git` file names
 *   `<common>/worktrees/<id>`; `git init --separate-git-dir` and a
 *   submodule's name a whole repository.
 * - A git directory holding a `commondir` file is a linked worktree's: the
 *   file names the common directory (where the objects, the refs and the
 *   config live), relative to the git directory.
 *
 * Use `Git#gitDir()` and `Git#gitCommonDir()` instead when git can run:
 * they also honour `GIT_DIR`, `GIT_COMMON_DIR` and `core.worktree`.
 */

import { readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

/**
 * The reads {@link resolveGitDirs} makes, for a caller that reads files its
 * own way (a memoized context, a virtual file system, a test).
 */
export interface GitDirsFs {
  /**
   * The file's text, or `null` when there is no such file. Any other error,
   * such as a permission error, should throw: a git directory that cannot be
   * read is not one that is missing.
   */
  readText(path: string): string | null
  /** True when `path` is a folder, following a symbolic link. */
  isDirectory(path: string): boolean
  /** True when anything is at `path`, following a symbolic link. */
  exists(path: string): boolean
  /**
   * The real path, or `null` when nothing is at `path` (or a parent is not a
   * folder). Any other error, such as a symbolic-link loop (`ELOOP`) or a
   * permission error, should throw: a path that cannot be resolved is not
   * one that is missing.
   */
  realpath(path: string): string | null
}

/** Options for {@link resolveGitDirs}. */
export interface ResolveGitDirsOptions {
  /** How to read the files; Node's synchronous `fs` when omitted. */
  fs?: GitDirsFs | undefined
  /**
   * What a `.git` file that does not start with `gitdir: <path>` gives: `'throw'` (the default)
   * an `Error` naming the file, as git refuses such a checkout; `'null'`
   * the same `null` as no `.git` at all.
   */
  invalid?: 'throw' | 'null' | undefined
}

/** {@link resolveGitDirs}'s answer for a folder with a `.git`. */
export interface GitDirs {
  /** The folder asked about, resolved to an absolute path. */
  workTree: string
  /** `<workTree>/.git`. */
  dotGit: string
  /** Whether `.git` is a folder (a repository's own) or a file (a link to one). */
  dotGitKind: 'directory' | 'file'
  /**
   * The git directory: `.git` itself, or what its `gitdir:` line names,
   * resolved against `workTree`. In a linked worktree it is the record
   * `<common>/worktrees/<id>`, which holds that worktree's HEAD and index.
   */
  gitDir: string
  /** Whether {@link GitDirs.gitDir} is a folder. False for a worktree whose record was pruned. */
  gitDirExists: boolean
  /** The common directory: the objects, the refs and the config. */
  commonDir: string
  /**
   * Where {@link GitDirs.commonDir} came from: `'self'`, the git directory
   * has no `commondir` and is a whole repository; `'commondir'`, read from
   * its `commondir` file; `'inferred'`, the record is gone but its path is
   * `<common>/worktrees/<id>`, so the common directory is the folder two
   * above it.
   */
  commonDirSource: 'self' | 'commondir' | 'inferred'
  /** A linked worktree: the git directory names a common directory apart from itself (`commondir` or inferred). */
  linked: boolean
  /**
   * The record's back-pointer, its `gitdir` file, resolved against the git
   * directory: the `.git` file git expects to name this record. `null` when
   * the record has none, as a repository's own git directory has none.
   */
  backLink: string | null
  /**
   * Whether {@link GitDirs.backLink} names this `.git`, compared as real
   * paths. False means the record belongs to another tree (the folder was
   * copied or moved without `git worktree repair`). `null` when there is no
   * back-pointer.
   */
  backLinkMatches: boolean | null
  /**
   * The main checkout, the folder holding the common directory, when the
   * common directory is named `.git`; `null` for a bare repository or a
   * `--separate-git-dir` one. For a main checkout this is
   * {@link GitDirs.workTree} itself.
   */
  mainCheckout: string | null
}

/**
 * The path a `.git` file names, as git's `read_gitfile_gently` reads it: the
 * file must start with `gitdir: `, and the rest, with the CRs and LFs at its
 * end dropped, is the path, spaces and any other lines included. `undefined`
 * when the file does not start that way or names an empty path.
 */
function gitfilePath(text: string): string | undefined {
  if (!text.startsWith('gitdir: ')) return undefined
  const path = text.slice('gitdir: '.length).replace(/[\r\n]+$/, '')
  return path === '' ? undefined : path
}

/** Whether a read failed because nothing is at the path (or a parent is not a folder). */
function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** `read()`, or `missing` when nothing is at the path; any other error throws. */
function orWhenMissing<T>(read: () => T, missing: T): T {
  try {
    return read()
  } catch (error) {
    if (isMissing(error)) return missing
    throw error
  }
}

/**
 * Node's synchronous `fs`, with a missing path (`ENOENT`, `ENOTDIR`) as
 * `null` or `false`. Any other error, such as `ELOOP` or `EACCES`, throws.
 */
export const nodeGitDirsFs: GitDirsFs = {
  readText: (path) => orWhenMissing<string | null>(() => readFileSync(path, 'utf8'), null),
  isDirectory: (path) => orWhenMissing(() => statSync(path).isDirectory(), false),
  exists: (path) =>
    orWhenMissing(() => {
      statSync(path)
      return true
    }, false),
  realpath: (path) => orWhenMissing<string | null>(() => realpathSync.native(path), null),
}

/**
 * The git directory and the common directory of the checkout at `dir`, read
 * from `<dir>/.git`, the `gitdir:` line of a `.git` file, and the git
 * directory's `commondir` and `gitdir` files. No git runs.
 *
 * `null` when `dir` has no `.git`. It does not walk up: pass the checkout's
 * root, from `checkoutRoot(path)` when you have a path inside it. A `.git`
 * file that does not start with `gitdir: <path>` throws (see
 * {@link ResolveGitDirsOptions.invalid}), and so does a read that fails for a
 * reason other than a missing file.
 *
 * ```ts
 * const dirs = resolveGitDirs(worktree);
 * dirs?.gitDir;       // <main>/.git/worktrees/<id>: this worktree's HEAD and index
 * dirs?.commonDir;    // <main>/.git: objects, refs, config, info/exclude
 * dirs?.linked;       // true
 * dirs?.mainCheckout; // <main>
 * ```
 */
export function resolveGitDirs(dir: string, opts: ResolveGitDirsOptions = {}): GitDirs | null {
  const fs = opts.fs ?? nodeGitDirsFs
  const workTree = resolve(dir)
  const dotGit = join(workTree, '.git')
  if (!fs.exists(dotGit)) return null

  let dotGitKind: GitDirs['dotGitKind']
  let gitDir: string
  if (fs.isDirectory(dotGit)) {
    dotGitKind = 'directory'
    gitDir = dotGit
  } else {
    dotGitKind = 'file'
    const text = fs.readText(dotGit)
    const named = text === null ? undefined : gitfilePath(text)
    if (named === undefined) {
      if (opts.invalid === 'null') return null
      throw new Error(`typed-git: resolveGitDirs: ${dotGit} does not name a git directory`)
    }
    gitDir = resolve(workTree, named)
  }

  const gitDirExists = fs.isDirectory(gitDir)
  const commondir = fs.readText(join(gitDir, 'commondir'))
  let commonDir: string
  let commonDirSource: GitDirs['commonDirSource']
  if (commondir !== null && commondir.trim() !== '') {
    commonDir = resolve(gitDir, commondir.trim())
    commonDirSource = 'commondir'
  } else if (!gitDirExists && basename(dirname(gitDir)) === 'worktrees') {
    commonDir = dirname(dirname(gitDir))
    commonDirSource = 'inferred'
  } else {
    commonDir = gitDir
    commonDirSource = 'self'
  }

  const back = fs.readText(join(gitDir, 'gitdir'))
  const backLink = back === null || back.trim() === '' ? null : resolve(gitDir, back.trim())
  let backLinkMatches: boolean | null = null
  if (backLink !== null) {
    const a = fs.realpath(backLink)
    backLinkMatches = a !== null && a === fs.realpath(dotGit)
  }

  return {
    workTree,
    dotGit,
    dotGitKind,
    gitDir,
    gitDirExists,
    commonDir,
    commonDirSource,
    linked: commonDirSource !== 'self',
    backLink,
    backLinkMatches,
    mainCheckout: basename(commonDir) === '.git' ? dirname(commonDir) : null,
  }
}
