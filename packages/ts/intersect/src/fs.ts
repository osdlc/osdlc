/**
 * The filesystem entry (`@osdlc/intersect/fs`).
 *
 * The only entry that reads the disk, and the only one with a runtime
 * dependency (`tinyglobby`). It lists real files with `tinyglobby`, then
 * filters them with the path API. It does not match patterns itself.
 *
 * Matching works as in the path API: a bare path is an exact match and a
 * subtree needs `**`. `tinyglobby`'s own glob rules never affect the result.
 *
 * The arguments are globs and the listed names are file names. The path API
 * reads the names literally, so a file named `pages/[id].vue` is that name and
 * not a character class. To match such a file, escape the glob characters in
 * your pattern too (`pages/\[id\].vue`). A literal path passed unescaped
 * matches nothing, with no error.
 *
 * The walk lists the whole tree under `cwd` before it filters. The patterns do
 * not narrow it. Symbolic links are neither followed nor listed. Anything the
 * walk cannot read throws an `IntersectError` with code `IO_ERROR`.
 *
 * Only this file imports `tinyglobby`. The other modules (`./index`,
 * `./segments`, `./parse`, `./registry`) never do, so the other two entries
 * have no dependencies.
 *
 * @module fs
 */
import { readdir } from 'node:fs'
import { join, resolve } from 'node:path'
import { glob } from 'tinyglobby'
import { describe } from './parse.ts'
import { compile, IntersectError, type Matcher, type Options, type Patterns } from './index.ts'

/** Options for the filesystem entry: the matching options, plus where and what to list. */
export interface FsOptions extends Options {
  /**
   * Directory the globs resolve against. Default `process.cwd()`. It is passed
   * through `path.resolve`, so `link/..` is the directory that holds `link`,
   * also when `link` is a symbolic link. A directory that is missing, is not a
   * directory, or cannot be read throws `IntersectError` with code `IO_ERROR`,
   * and one that is not a string throws `INVALID_ARGUMENT`.
   */
  cwd?: string
  /**
   * Globs to exclude from results, with the same rules as the patterns:
   * `ignore: ['node_modules']` excludes only a path named exactly `node_modules`
   * (write `node_modules/**` for the folder's contents), a pattern with a
   * leading `./` or `/` matches no file, and `!` is not negation.
   */
  ignore?: readonly string[]
  /** Return files only (skip directories). Default `true`. */
  onlyFiles?: boolean
  /** Return absolute paths, `resolve(cwd, path)`, also when `cwd` is relative. Default `false`. */
  absolute?: boolean
}

/**
 * The tinyglobby pattern that lists everything: any run of characters and
 * separators. `**` is not enough, because picomatch compiles it to a `.` that
 * matches no line break, so tinyglobby would skip a directory named `a\nb` and
 * everything in it, with no error.
 */
const EVERY_PATH = '([^/]|/)+'

/** Order strings by code point, which is also UTF-8 byte order. (`Array.sort` orders by UTF-16 unit.) */
function byCodePoint(a: string, b: string): number {
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    const x = a.codePointAt(i)!
    const y = b.codePointAt(j)!
    if (x !== y) return x < y ? -1 : 1
    i += x > 0xffff ? 2 : 1
    j += y > 0xffff ? 2 : 1
  }
  return a.length - i - (b.length - j)
}

/**
 * List every file under `cwd`, then keep those the path API says match
 * `patterns` and not `ignore`. Returns paths relative to `cwd`, sorted by code
 * point, or absolute ones when `opts.absolute` is set. The listing always runs
 * with `dot: true`, so dotfiles reach the filter. Whether a wildcard matches a
 * leading `.` is then decided by the path API's `dot` option, in one place.
 *
 * `opts` is passed to `compile` as its `Options`. `FsOptions` extends
 * `Options`, and the path API reads only the matching keys. It ignores the
 * fs-only ones (`cwd`, `ignore`, and so on).
 */
async function filesMatching(
  patterns: Patterns,
  opts: FsOptions | undefined,
  also?: Matcher,
): Promise<string[]> {
  // Compile first: a bad pattern or argument must fail before the walk starts.
  const include = compile(patterns, opts)
  const ignore = compile(opts?.ignore ?? [], opts)
  const given: unknown = opts?.cwd ?? process.cwd()
  if (typeof given !== 'string') {
    throw new IntersectError(
      'INVALID_ARGUMENT',
      `expected cwd to be a string, got ${describe(given)}`,
    )
  }
  const cwd = resolve(given)
  // Two jobs for the `readdir` given to tinyglobby. It ignores read errors, so
  // record them and throw once the walk is done. And it turns each `\` of `cwd`
  // into `/`, on POSIX too, where `\` is part of a name, so put the real `cwd`
  // back in front (it has the same length), or it would read another directory.
  // `join`, because a `cwd` that ends in `\` leaves no `/` before the rest.
  const failures: { path: string; error: NodeJS.ErrnoException }[] = []
  const found = await glob(EVERY_PATH, {
    cwd,
    dot: true,
    expandDirectories: false,
    followSymbolicLinks: false,
    onlyFiles: opts?.onlyFiles ?? true,
    absolute: false,
    fs: {
      readdir: ((walked: string, options: object, callback: (...args: unknown[]) => void) => {
        const path = join(cwd, walked.slice(cwd.length))
        readdir(path, options, (error, entries) => {
          if (error) failures.push({ path, error })
          callback(error, entries)
        })
      }) as never,
    },
  })
  const first = failures[0]
  if (first) {
    throw new IntersectError(
      'IO_ERROR',
      `cannot read directory '${first.path}': ${first.error.code ?? first.error.message}`,
      { cause: first.error },
    )
  }
  // Under `onlyFiles: false`, tinyglobby returns `cwd` itself as `.`, which is
  // not an entry under it, and directories with a trailing separator
  // (`src/api/`). Strip that, so every returned path is a plain path.
  const entries = found
    .filter((rel) => rel !== '.')
    .map((rel) => (rel.endsWith('/') ? rel.slice(0, -1) : rel))
  // `matches` reads each name literally, so a file called `[id].vue` is that name.
  const survivors = entries.filter((rel) => {
    if (!include.matches(rel)) return false
    if (also && !also.matches(rel)) return false
    return !ignore.matches(rel)
  })
  survivors.sort(byCodePoint)
  // Sorted first: `resolve` uses the platform separator. This `cwd`, not a new
  // `resolve(opts.cwd)`, which would differ if the process changed directory.
  return opts?.absolute ? survivors.map((rel) => resolve(cwd, rel)) : survivors
}

/**
 * The files on disk that match `patterns`.
 *
 * @param patterns - The scope to resolve ({@link Patterns}).
 * @param opts - {@link FsOptions}: the matching options, plus `cwd` / `ignore` /
 * `onlyFiles` / `absolute`.
 * @returns The matching files, sorted by code point. Paths are relative to
 * `cwd`, unless `opts.absolute` is set, which gives `resolve(cwd, path)`.
 * @throws {@link IntersectError} with code `IO_ERROR` when `cwd` is missing, is
 * not a directory, or when any directory under it cannot be read. Also with
 * the codes `compile` throws, for `patterns` and `ignore`, and with
 * `INVALID_ARGUMENT` for a `cwd` that is not a string.
 * @remarks Matching works as in the path API: a bare path is an exact match and
 * a subtree needs `**`. tinyglobby only lists the tree. The path API decides
 * every include and exclude. `patterns` are globs, not file names: escape
 * `*?[]{}` to name a file that contains them (`pages/\[id\].vue`), or the file
 * is not returned.
 *
 * The call lists the whole tree under `cwd` before it filters. The patterns do
 * not narrow it. Symbolic links are neither followed nor listed.
 * `ignore: ['node_modules']` matches only a path named exactly `node_modules`.
 * To exclude the folder's contents, write `node_modules/**`. A pattern that
 * starts with `./` or `/` matches no file, and `!` is not negation.
 * @example
 * ```ts
 * const context = await filesInScope(["src/api/**", "src/db/**"], { cwd: repoRoot });
 * // → ["src/api/routes/list.ts", "src/api/user.ts", "src/db/pool.ts"]  (sorted, cwd-relative)
 * ```
 */
export async function filesInScope(patterns: Patterns, opts?: FsOptions): Promise<string[]> {
  return filesMatching(patterns, opts)
}

/**
 * The files on disk that match both `a` and `b`.
 *
 * @param a - The first scope ({@link Patterns}).
 * @param b - The second scope ({@link Patterns}).
 * @param opts - {@link FsOptions}: the matching options, plus where and what to list.
 * @returns The files matching both `a` and `b`, sorted by code point. Paths are
 * relative to `cwd` unless `opts.absolute` is set.
 * @throws {@link IntersectError}, as {@link filesInScope}.
 * @remarks The same rules as {@link filesInScope}: the patterns are globs, not
 * file names, the whole tree is listed, and symbolic links are skipped.
 * @example
 * ```ts
 * const both = await resolveIntersection(["src/**"], ["src/api/**"], { cwd: repoRoot });
 * // → ["src/api/routes/list.ts", "src/api/user.ts"]  (only files under both scopes)
 * ```
 */
export async function resolveIntersection(
  a: Patterns,
  b: Patterns,
  opts?: FsOptions,
): Promise<string[]> {
  return filesMatching(a, opts, compile(b, opts))
}
