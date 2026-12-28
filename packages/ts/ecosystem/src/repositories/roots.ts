/**
 * The roots to scan for checkouts: the ones `repositories.yaml` lists, or,
 * when it sets no `roots`, the default roots worked out from the caller's own
 * checkout.
 */

import { existsSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import type { CommandRunner } from '@osdlc/command-seam'
import { homeDir } from '@osdlc/tiered-dirs'
import { Git, readRemote, withoutRepositoryVars, type SshAliasResolver } from '@osdlc/typed-git'

import { expandRoot, repositoriesFile, type RepositoriesFileOptions } from './file.ts'

/** Options shared by {@link resolveRoots}, {@link defaultRoots} and the locator. */
export interface RootsOptions extends RepositoriesFileOptions {
  /**
   * A path inside the caller's own checkout, such as a project root or a file in it. The
   * default roots are worked out from it. Without it there are none.
   */
  caller?: string | undefined
  /**
   * Looks up the host an SSH config alias stands for, when an `origin` uses
   * one. Defaults to typed-git's, which runs `ssh -G`. Tests pass a fake.
   */
  resolveAlias?: SshAliasResolver | undefined
  /**
   * Runs git. Defaults to typed-git's, which spawns the `git` on an absolute
   * `PATH` entry. Either way, every call unsets the inherited variables that
   * pick a repository, such as the `GIT_DIR` a git hook exports.
   */
  runner?: CommandRunner | undefined
  /**
   * Called with each warning: a relative root, or a part of the file the
   * loader dropped, each naming the file; or, during a locator's scan,
   * typed-git's warning that a root is very large. Defaults to a line on stderr.
   */
  onWarn?: ((message: string) => void) | undefined
}

/** Where the roots came from. */
export type RootsSource = 'file' | 'default'

/** The roots to scan, and where they came from. */
export interface ResolvedRoots {
  /** Existing directories to scan, absolute, in the order listed, each once. */
  roots: string[]
  /** `file` when `repositories.yaml` sets `roots`, `default` otherwise. */
  source: RootsSource
  /** The path of `repositories.yaml`, which may not exist. */
  file: string
}

/**
 * The roots to scan for checkouts.
 *
 * | `repositories.yaml`                     | Roots                                         |
 * | --------------------------------------- | --------------------------------------------- |
 * | An absolute path, `~`, or one with `~/` | That directory. `~` is expanded               |
 * | A relative path, or `~user/…`           | Dropped, with a warning naming the file       |
 * | A directory that does not exist         | Skipped silently: it may be another machine's |
 * | `roots: []`                             | None                                          |
 * | No file, or no `roots`                  | {@link defaultRoots} of `caller`              |
 *
 * Throws when `OSDLC_REPOSITORIES` is relative.
 */
export function resolveRoots(opts: RootsOptions = {}): ResolvedRoots {
  const warn = opts.onWarn ?? defaultWarn
  const loaded = repositoriesFile(opts).load()
  for (const issue of loaded.issues) {
    const at = issue.path.length === 0 ? '' : `${issue.path.join('.')}: `
    warn(`${loaded.path}: ${at}${issue.message}`)
  }
  const listed = loaded.value.roots
  if (listed === undefined) {
    return { roots: defaultRoots(opts), source: 'default', file: loaded.path }
  }
  const home = homeOf(opts)
  const roots: string[] = []
  for (const entry of listed) {
    const root = expandRoot(entry, home)
    if (root === null) {
      warn(`${loaded.path}: root '${entry}' is not an absolute path; ignored`)
      continue
    }
    if (isDirectory(root) && !roots.includes(root)) roots.push(root)
  }
  return { roots, source: 'file', file: loaded.path }
}

/**
 * The roots to scan when `repositories.yaml` sets no `roots`: the directory that
 * holds the caller's main checkout, or the one above it when that directory
 * is named after the owner in the caller's own `origin` (in any letter case),
 * so an `<owner>/<name>` layout resolves to the directory above every owner.
 * A caller in a repository kept as a bare store, which has no main checkout,
 * uses the store's folder in its place (see {@link storeFolder}). A caller
 * inside the store itself gives none when git's `safe.bareRepository` is
 * `explicit`, since git reads no repository there.
 *
 * It never steps to or above the home directory. A checkout directly in the
 * home directory keeps the home directory, an owner directory directly in it
 * keeps the owner directory, and a checkout that is the home directory (or
 * holds it) gives none. No `caller`, or a `caller` outside any checkout,
 * gives none.
 *
 * Outside the home directory, a root others can write to gives none, nor does
 * a holder others can write to: for a checkout at `/tmp/proj` the root would
 * be `/tmp`, where anyone can put a checkout whose `origin` claims any
 * repository. Checked on POSIX only, from the mode's `o+w` bit, sticky or not.
 */
export function defaultRoots(opts: RootsOptions = {}): string[] {
  if (opts.caller === undefined || !existsSync(opts.caller)) return []
  const caller = resolve(opts.caller)
  // git runs in a directory, so for a file, in the one that holds it.
  const cwd = isDirectory(caller) ? caller : dirname(caller)
  // No ceiling here: the caller may be a subdirectory of its checkout.
  const git = new Git(cwd, { runner: withoutRepositoryVars(opts.runner) })
  const found = mainCheckoutOf(git) ?? storeFolder(git)
  if (found === null) return []
  // Compare real paths on both sides: git reports them, and a home reached
  // through a symlink, or not made yet, would otherwise never match.
  const main = realpathOr(found)
  const home = realpathOr(homeOf(opts))
  // The checkout is the home directory, or holds it.
  if (within(home, main)) return []
  const holder = dirname(main)
  // The holder is above the home directory, as `/` is for a checkout at `/widgets`.
  if (holder !== home && within(home, holder)) return []
  if (!within(holder, home) && othersCanWrite(holder)) return []
  const above = dirname(holder)
  if (within(home, above)) return [holder]
  // Read where the caller is, not in `main`: in a store folder with no `.git` file, git would
  // search upward and answer with a repository around it, such as one at the home directory.
  const owner = originOwner(git, opts.resolveAlias)
  const named = owner !== null && basename(holder).toLowerCase() === owner.toLowerCase()
  const root = named ? above : holder
  if (root !== holder && !within(root, home) && othersCanWrite(root)) return []
  return [root]
}

/**
 * The main checkout of the repository `git` is in, or null when it has none.
 * git before 2.49 lists a bare store as an ordinary worktree, at the store's
 * own path, when `core.bare` sits in the store's `config.worktree`, where
 * `git sparse-checkout` moves it. So an answer that is the common directory itself
 * counts as none.
 */
function mainCheckoutOf(git: Git): string | null {
  const main = git.mainCheckout()
  if (main === null) return null
  const common = git.gitCommonDir()
  return common !== null && realpathOr(main) === realpathOr(common) ? null : main
}

/**
 * The folder of the bare store the repository `git` is in belongs to, for a
 * caller with no main checkout: `proj` for a store at `proj/.bare` or
 * `proj/.git`, the folder its worktrees sit beside, and the store itself
 * when its name has no leading dot (`widgets.git`). Null outside a
 * repository.
 */
function storeFolder(git: Git): string | null {
  const common = git.gitCommonDir()
  if (common === null) return null
  return basename(common).startsWith('.') ? dirname(common) : common
}

/**
 * Whether others can write to `dir` (`o+w`). Never on Windows, whose modes
 * do not say. A folder that cannot be read counts as one they can.
 */
function othersCanWrite(dir: string): boolean {
  if (process.platform === 'win32') return false
  try {
    return (statSync(dir).mode & 0o002) !== 0
  } catch {
    return true
  }
}

/** The owner the `origin` of the repository `git` is in names, or null when it names none. */
function originOwner(git: Git, resolveAlias: SshAliasResolver | undefined): string | null {
  const url = git.try.remoteGetUrl('origin')
  if (!url.ok || url.value === null) return null
  return readRemote(url.value, resolveAlias)?.owner ?? null
}

/** The home directory: `home`, else `HOME` (`USERPROFILE` on Windows) in `env`. */
function homeOf(opts: RootsOptions): string {
  return opts.home ?? homeDir(opts.env === undefined ? {} : { env: opts.env })
}

/** Whether `path` is `dir` or inside it. */
function within(path: string, dir: string): boolean {
  const rel = relative(dir, path)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/**
 * `path` with every symlink resolved, in the letter case stored on disk, as
 * git reports paths. A part that does not exist yet is kept as written on top
 * of its nearest existing parent, resolved: a missing home directory under
 * macOS's `/var`, which is `/private/var`, must still compare with git's
 * paths.
 */
function realpathOr(path: string): string {
  let at = resolve(path)
  const rest: string[] = []
  for (;;) {
    try {
      return join(realpathSync.native(at), ...rest)
    } catch {
      const parent = dirname(at)
      if (parent === at) return resolve(path)
      rest.unshift(basename(at))
      at = parent
    }
  }
}

/** Whether `path` is a directory, or a symlink to one. Never throws. */
export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

// stderr directly, as typed-git's checkout walk does: a library's warning must
// not land in a host's structured stdout.
function defaultWarn(message: string): void {
  process.stderr.write(`${message}\n`)
}
