/**
 * Every commit that shaped a package, across its moves, grouped into release
 * units on the default branch, with a hint of which units touched the public
 * API.
 *
 * Classifying a unit as breaking, feature or fix stays with the caller. This
 * module only gathers and groups.
 *
 * How history is followed. The package directory is logged as a whole at the
 * ref. A commit that ADDS files to it is checked once with a whole-tree
 * `diff-tree -M`: each added file that git pairs with a deleted file elsewhere
 * was moved in, and its old location becomes an earlier home. A whole
 * directory that moved is one home; files that moved on their own are another
 * ({@link inferHomes}). An earlier home is logged from the ref too, with
 * `--full-history`, minus the move commit and its descendants: a branch that
 * forked before the move and merged after it edited the old path, and is an
 * ancestor of neither the move nor its parent. No `-S --all` scan is needed.
 * The cost: a move git does not detect as a rename (one rewritten past git's
 * 50% similarity, or a copy that left the original in place) is not followed.
 * The walk stops at {@link MAX_HOMES} homes and says so (`truncated`).
 *
 * Release units. A commit's unit is the oldest commit on the default branch's
 * first-parent line that has it as an ancestor: the merge or squash that
 * brought it in, so PRs merged into an integration branch share the unit of
 * the merge that landed that branch. The whole graph is assigned in one pass
 * ({@link firstParentLine}). `rev-list --first-parent --ancestry-path` does
 * not answer this: with `--first-parent` it prints nothing for a commit off
 * the first-parent line.
 *
 * Boilerplate never establishes a home. A file is boilerplate when its name is
 * on the list ({@link DEFAULT_BOILERPLATE}, plus the caller's `boilerplate`)
 * or its content at the ref is identical to
 * {@link SHARED_MIN} or more files outside the package. When several packages
 * move in one commit, git pairs identical files across packages at random, so
 * following a LICENSE would pull another package's history in. Commits are
 * still listed when they touch only boilerplate; their unit says so.
 *
 * Every git output this module parses is read under pinned settings
 * ({@link PINNED_CONFIG}), so a user's prefix, colour or signature settings
 * cannot change its shape.
 */

import { posix } from 'node:path'

import type { Git } from '@osdlc/typed-git'

import { PackageHistoryError } from './error.ts'

/**
 * File names treated as boilerplate in every package: licences, ignore files
 * and editor or formatter settings that ecosystems copy into each package.
 * `*` matches any run of characters. A caller adds more with `boilerplate`.
 *
 * @experimental
 */
export const DEFAULT_BOILERPLATE: readonly string[] = [
  'LICENSE*',
  'LICENCE*',
  'COPYING*',
  'NOTICE*',
  '.gitignore',
  '.gitattributes',
  '.npmignore',
  '.prettierignore',
  '.prettierrc*',
  '.editorconfig',
  'tsconfig*.json',
  'rustfmt.toml',
  '.rustfmt.toml',
  'clippy.toml',
]

/** A file whose blob appears at this many paths outside the package is boilerplate. */
export const SHARED_MIN = 2

/**
 * The most homes the walk follows, the current one included. Each home costs two `git log` calls; real
 * packages have a handful, so hitting this means a loop or a pathological
 * history, and the output says `truncated`.
 */
export const MAX_HOMES = 50

/** `-c` settings that change the shape of the output this module parses. */
export const PINNED_CONFIG: readonly string[] = [
  'core.quotePath=false',
  'diff.noprefix=false',
  'diff.mnemonicPrefix=false',
  'diff.srcPrefix=a/',
  'diff.dstPrefix=b/',
  'diff.relative=false',
  'color.ui=never',
  'color.diff=never',
  'log.showSignature=false',
]

/**
 * What kind of package it is, from the manifest at its root.
 *
 * @experimental
 */
export type Ecosystem = 'npm' | 'cargo' | 'unknown'

/**
 * One commit that touched the package.
 *
 * @experimental
 */
export interface HistoryCommit {
  sha: string
  date: string
  subject: string
}

/**
 * A line that declares something public, added or removed.
 *
 * @experimental
 */
export interface DeclChange {
  commit: string
  file: string
  change: '+' | '-'
  line: string
}

/**
 * The commits that one merge or squash brought to the default branch.
 *
 * @experimental
 */
export interface ReleaseUnit {
  /** The commit on the default branch's first-parent line that brought the commits in, or the commit itself when `onDefault` is false. */
  merge: string
  onDefault: boolean
  /** Committer date of `merge`. */
  date: string
  pr: number | null
  prSource: 'subject' | 'host' | null
  subject: string
  commits: HistoryCommit[]
  /** Package-relative paths, as named at the ref; deleted files keep their last name. */
  files: string[]
  touchesPublicApi: boolean
  /** Declaration lines changed in files public at the ref. A file deleted before the ref is not counted; it shows in `files`. */
  publicDeclChanges: DeclChange[]
  boilerplateOnly: boolean
}

/**
 * A place the package has been.
 *
 * @experimental
 */
export interface Home {
  /** A directory, or the old files when no single directory explains the move. */
  kind: 'dir' | 'files'
  paths: string[]
  /** The commit that moved the package out of this home; null for the current home. */
  movedAt: string | null
}

/**
 * What counted as boilerplate.
 *
 * @experimental
 */
export interface IgnoreRule {
  basenames: string[]
  sharedMin: number
  boilerplateFiles: string[]
}

/**
 * A package's history.
 *
 * @experimental
 */
export interface PackageHistory {
  /** Repo-relative package directory; empty for a package at the repository root. */
  package: string
  ref: string
  refSha: string
  defaultBranch: string
  ecosystem: Ecosystem
  publicFiles: string[]
  ignoreRule: IgnoreRule
  homes: Home[]
  /** True when the walk stopped at {@link MAX_HOMES}; older history may be missing. */
  truncated: boolean
  /** True in a shallow clone: commits before its cut-off are missing, and the oldest one it has looks as if it added everything. */
  shallow: boolean
  units: ReleaseUnit[]
}

/**
 * What to read, and how.
 *
 * @experimental
 */
export interface PackageHistoryOptions {
  /** The package directory from the repository's top level; empty or `.` for the top level itself. */
  packageDir: string
  /** The branch, tag or commit to read the package at. Defaults to `HEAD`. */
  ref?: string | undefined
  /** The default branch's name. Defaults to what {@link defaultBranchRef} finds. */
  defaultBranch?: string | undefined
  /** More file names to treat as boilerplate, on top of {@link DEFAULT_BOILERPLATE}. */
  boilerplate?: readonly string[] | undefined
  /**
   * Asked for the pull request of a unit whose subject names none, with the unit's commit. Return
   * null when there is none or it cannot be found.
   */
  hostPr?: ((sha: string) => number | null) | undefined
}

const RS = '\x1e'
const US = '\x1f'

// ── small helpers ───────────────────────────────────────────────────────────

function globToRegExp(glob: string): RegExp {
  const body = glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${body}$`)
}

/**
 * The PR number a squash (`… (#123)`) or merge (`Merge pull request #124 …`) subject names.
 *
 * @experimental
 */
export function prFromSubject(subject: string): number | null {
  const merge = /^Merge pull request #(\d+)\b/.exec(subject)
  if (merge) return Number(merge[1])
  const squash = /\(#(\d+)\)\s*$/.exec(subject)
  if (squash) return Number(squash[1])
  return null
}

function gitText(git: Git, argv: string[]): string {
  return git.rawChecked([
    '--literal-pathspecs',
    ...PINNED_CONFIG.flatMap((c) => ['-c', c]),
    ...argv,
  ]).stdout
}

/** The pathspec for a home path; the repository root is `.` (the client runs at the top level). */
function pathspecs(paths: string[]): string[] {
  return paths.map((p) => (p === '' ? '.' : p))
}

const ESCAPES: Record<string, string> = {
  a: '\x07',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
}

/**
 * A path as git prints it. Even with `core.quotePath=false`, git puts one that holds a quote, a
 * backslash or a control character in quotes, with C escapes.
 */
function unquote(path: string): string {
  if (!path.startsWith('"')) return path
  return path
    .slice(1, -1)
    .replace(/\\([0-7]{3}|.)/g, (_, e: string) =>
      e.length === 3 ? String.fromCharCode(Number.parseInt(e, 8)) : (ESCAPES[e] ?? e),
    )
}

/** The path of a `---` or `+++` line, without its `a/` or `b/`; empty for `/dev/null`. */
function headerPath(line: string): string {
  // git ends the line with a tab when the path has a space in it.
  const path = unquote(line.slice(4).replace(/\t$/, ''))
  return path === '/dev/null' ? '' : path.slice(2)
}

interface LogEntry {
  status: string
  path: string
  from?: string
}

interface LogRecord extends HistoryCommit {
  entries: LogEntry[]
}

/** How one home is logged: from which rev, how, and which commits to leave out. */
interface HomeWalk {
  rev: string
  fullHistory: boolean
  exclude: Set<string>
}

function logArgs(walk: HomeWalk): string[] {
  return ['-M', '--no-merges', ...(walk.fullHistory ? ['--full-history'] : []), walk.rev]
}

/** `git log --name-status` framed by RS/US, newest first. */
function logRecords(git: Git, walk: HomeWalk, paths: string[]): LogRecord[] {
  const out = gitText(git, [
    'log',
    ...logArgs(walk),
    '--name-status',
    `--format=${RS}%H${US}%as${US}%s`,
    '--',
    ...pathspecs(paths),
  ])
  const records: LogRecord[] = []
  for (const chunk of out.split(RS)) {
    if (chunk.trim() === '') continue
    const [head = '', ...rest] = chunk.split('\n')
    const [sha = '', date = '', subject = ''] = head.split(US)
    if (walk.exclude.has(sha)) continue
    const entries: LogEntry[] = []
    for (const line of rest) {
      if (line === '') continue
      const [status = '', a = '', b] = line.split('\t').map(unquote)
      entries.push(b === undefined ? { status, path: a } : { status, path: b, from: a })
    }
    records.push({ sha, date, subject, entries })
  }
  return records
}

/** Whole-tree rename pairs of one commit, destination → source. */
function renamesIn(git: Git, sha: string): Map<string, string> {
  const entries = git.diffTree(sha, { root: true, findRenames: true })
  return new Map(entries.filter((e) => e.status.startsWith('R')).map((e) => [e.path, e.from!]))
}

// ── path aliasing: historic path → package-relative path at the ref ────────

class Aliases {
  private readonly files = new Map<string, string>()
  private readonly prefixes: [string, string][] = []

  addPrefix(dir: string, mapped: string): void {
    this.prefixes.push([dir, mapped])
    this.prefixes.sort((a, b) => b[0].length - a[0].length)
  }

  addFile(path: string, mapped: string): void {
    if (!this.files.has(path)) this.files.set(path, mapped)
  }

  /** The package-relative path `path` is known by at the ref, or null when it lies in no home. */
  resolve(path: string): string | null {
    const file = this.files.get(path)
    if (file !== undefined) return file
    for (const [dir, mapped] of this.prefixes) {
      if (dir === '') return posix.join(mapped, path)
      if (path === dir) return mapped
      if (path.startsWith(`${dir}/`)) return posix.join(mapped, path.slice(dir.length + 1))
    }
    return null
  }
}

// ── public-API hint ─────────────────────────────────────────────────────────

const NPM_DECL_GIT = '^[[:space:]]*export[[:space:]]'
const NPM_DECL = /^\s*export\s/
const CARGO_DECL_GIT = '^[[:space:]]*pub[[:space:]]'
const CARGO_DECL = /^\s*pub\s/
const TS_EXT = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.jsx']

function isTestPath(rel: string): boolean {
  return (
    /(^|\/)(tests?|__tests__|fixtures|examples|benches)\//.test(rel) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(rel)
  )
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, out)
  else if (value !== null && typeof value === 'object')
    for (const v of Object.values(value as Record<string, unknown>)) collectStrings(v, out)
}

/** The source file a manifest target names: itself, or its source twin when it points into a build directory. */
function sourceFor(target: string, files: Set<string>): string | null {
  const rel = posix.normalize(target.replace(/^\.\//, ''))
  if (files.has(rel)) return rel
  const stem = rel.replace(/\.d\.[cm]?ts$/, '').replace(/\.[cm]?jsx?$/, '')
  const bases = [
    stem,
    stem.replace(/^(dist|build|lib|out)\//, ''),
    `src/${stem.replace(/^(dist|build|lib|out)\//, '')}`,
  ]
  for (const base of bases)
    for (const ext of TS_EXT) if (files.has(`${base}${ext}`)) return `${base}${ext}`
  return null
}

function resolveSpecifier(fromFile: string, spec: string, files: Set<string>): string | null {
  const base = posix.normalize(posix.join(posix.dirname(fromFile), spec))
  if (files.has(base)) return base
  const stem = base.replace(/\.[cm]?jsx?$/, '')
  for (const ext of TS_EXT) if (files.has(`${stem}${ext}`)) return `${stem}${ext}`
  for (const ext of TS_EXT) if (files.has(`${base}/index${ext}`)) return `${base}/index${ext}`
  return null
}

const REEXPORT =
  /export\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*['"](\.{1,2}\/[^'"]+)['"]/g

/**
 * npm: the files the manifest's `exports`, `main`, `module`, `types` and `bin`
 * name, mapped to source when they point into a build directory, followed
 * through relative re-exports (`export … from './x'`).
 */
function npmPublicFiles(git: Git, ref: string, pkg: string, files: Set<string>): string[] {
  const raw = git.showAtRev(ref, posix.join(pkg, 'package.json'))
  if (raw === null) return []
  let manifest: Record<string, unknown>
  try {
    manifest = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return []
  }
  const targets: string[] = []
  for (const key of ['exports', 'main', 'module', 'types', 'typings', 'bin'])
    collectStrings(manifest[key], targets)
  const queue = targets.map((t) => sourceFor(t, files)).filter((f): f is string => f !== null)
  const seen = new Set<string>()
  while (queue.length > 0) {
    const file = queue.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue
    const text = git.showAtRev(ref, posix.join(pkg, file)) ?? ''
    for (const m of text.matchAll(REEXPORT)) {
      const next = resolveSpecifier(file, m[1]!, files)
      if (next !== null && !seen.has(next)) queue.push(next)
    }
  }
  return [...seen].sort()
}

/** Cargo: every Rust source file under `src/`. A hint: `pub` items in a private module are counted too. */
function cargoPublicFiles(files: Set<string>): string[] {
  return [...files].filter((f) => f.startsWith('src/') && f.endsWith('.rs')).sort()
}

/** Declaration lines added or removed per commit, from `log -p -U0 -G`. */
function declChanges(
  git: Git,
  walk: HomeWalk,
  paths: string[],
  gitPattern: string,
  pattern: RegExp,
): { sha: string; path: string; change: '+' | '-'; line: string }[] {
  const out = gitText(git, [
    'log',
    ...logArgs(walk),
    '-p',
    '-U0',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    `-G${gitPattern}`,
    `--format=${RS}%H`,
    '--',
    ...pathspecs(paths),
  ])
  const found: { sha: string; path: string; change: '+' | '-'; line: string }[] = []
  for (const chunk of out.split(RS)) {
    if (chunk.trim() === '') continue
    const lines = chunk.split('\n')
    const sha = lines[0]!.trim()
    if (walk.exclude.has(sha)) continue
    let path = ''
    let oldPath = ''
    for (const line of lines.slice(1)) {
      if (line.startsWith('--- ')) {
        oldPath = headerPath(line)
        continue
      }
      if (line.startsWith('+++ ')) {
        path = headerPath(line) || oldPath
        continue
      }
      if (line.startsWith('diff --git') || line.startsWith('@@')) continue
      const sign = line[0]
      if ((sign === '+' || sign === '-') && pattern.test(line.slice(1))) {
        found.push({ sha, path, change: sign, line: line.slice(1).trim().slice(0, 200) })
      }
    }
  }
  return found
}

// ── units ───────────────────────────────────────────────────────────────────

interface FirstParentLine {
  /** Commit → the first-parent commit that brought it in. */
  unitOf: Map<string, string>
  info: Map<string, { date: string; subject: string; index: number }>
}

/**
 * Assign every commit reachable from the default branch to the oldest commit
 * on its first-parent line that contains it, for the whole graph in two git
 * calls. Walking the first-parent line oldest first, each commit claims the
 * unclaimed commits behind its other parents.
 */
function firstParentLine(git: Git, defaultSha: string): FirstParentLine {
  const parents = new Map<string, string[]>()
  for (const line of gitText(git, ['rev-list', '--parents', defaultSha]).split('\n')) {
    if (line === '') continue
    const [sha = '', ...ps] = line.split(' ')
    parents.set(sha, ps)
  }
  const fp: string[] = []
  const info = new Map<string, { date: string; subject: string; index: number }>()
  const out = gitText(git, [
    'log',
    '--first-parent',
    '--reverse',
    `--format=%H${US}%cs${US}%s`,
    defaultSha,
  ])
  for (const line of out.split('\n')) {
    if (line === '') continue
    const [sha = '', date = '', subject = ''] = line.split(US)
    info.set(sha, { date, subject, index: fp.length })
    fp.push(sha)
  }
  const unitOf = new Map<string, string>()
  for (const m of fp) {
    unitOf.set(m, m)
    const stack = (parents.get(m) ?? []).slice(1)
    while (stack.length > 0) {
      const c = stack.pop()!
      if (info.has(c) || unitOf.has(c)) continue
      unitOf.set(c, m)
      for (const p of parents.get(c) ?? []) stack.push(p)
    }
  }
  return { unitOf, info }
}

// ── the whole walk ──────────────────────────────────────────────────────────

/**
 * The ref of the default branch. With a name, `origin/<name>` when it exists, else `<name>`. With no
 * name, the branch that `origin/HEAD` points at, else the same for `main`.
 *
 * @experimental
 */
export function defaultBranchRef(git: Git, name?: string): string {
  const head = name === undefined ? git.symbolicRef('refs/remotes/origin/HEAD') : null
  // It can outlive the branch it points at.
  if (head !== null && git.resolveRef(head) !== null) return head.replace(/^refs\/remotes\//, '')
  const branch = name ?? 'main'
  return git.resolveRef(`refs/remotes/origin/${branch}`) !== null ? `origin/${branch}` : branch
}

function commitOf(git: Git, ref: string, what = 'ref'): string {
  const sha = git.resolveRef(`${ref}^{commit}`)
  if (sha === null) {
    throw new PackageHistoryError('REF_NOT_FOUND', `${what} does not resolve: ${ref}`)
  }
  return sha
}

/**
 * The history of the package at `packageDir`. `client` may be bound to any directory of the
 * repository. Throws a {@link PackageHistoryError} when there is no repository, no such ref or no
 * file in the package at that ref.
 *
 * @experimental
 */
export function packageHistory(client: Git, opts: PackageHistoryOptions): PackageHistory {
  // Every path below is relative to the repository, so git runs at its top level.
  const top = client.topLevel()
  if (top === null) throw new PackageHistoryError('NO_REPOSITORY', 'not in a git repository')
  const git = client.at(top)
  const pkg = posix
    .normalize(opts.packageDir)
    .replace(/(?<=.)\/$/, '')
    .replace(/^\.$/, '')
  if (posix.isAbsolute(pkg) || pkg === '..' || pkg.startsWith('../')) {
    throw new PackageHistoryError(
      'NO_FILES',
      `not a path inside the repository: ${opts.packageDir}`,
    )
  }
  const ref = opts.ref ?? 'HEAD'
  const refSha = commitOf(git, ref)
  const defaultRef = defaultBranchRef(git, opts.defaultBranch)
  const defaultSha =
    // The full name first: a tag may be called `origin/main` or `upstream/main` too. Not for a name
    // with no remote in it, which is a branch even where `refs/remotes/<name>` exists.
    (defaultRef.includes('/') ? git.resolveRef(`refs/remotes/${defaultRef}^{commit}`) : null) ??
    commitOf(git, defaultRef, 'default branch')
  const inPackage = (path: string): string | null =>
    pkg === '' ? path : path.startsWith(`${pkg}/`) ? path.slice(pkg.length + 1) : null

  // Files at the ref, and the boilerplate among them.
  const pkgFiles = new Map<string, string>()
  const blobPaths = new Map<string, number>()
  for (const e of git.lsTree(refSha, { recursive: true })) {
    if (e.type !== 'blob') continue
    const rel = inPackage(e.path)
    if (rel !== null) pkgFiles.set(rel, e.sha)
    else blobPaths.set(e.sha, (blobPaths.get(e.sha) ?? 0) + 1)
  }
  if (pkgFiles.size === 0) {
    throw new PackageHistoryError('NO_FILES', `no files under ${pkg || '.'} at ${ref}`)
  }
  const basenames = [...DEFAULT_BOILERPLATE, ...(opts.boilerplate ?? [])]
  const nameRules = basenames.map(globToRegExp)
  const isBoilerName = (rel: string): boolean => nameRules.some((r) => r.test(posix.basename(rel)))
  const boilerplate = new Set(
    [...pkgFiles]
      .filter(([rel, sha]) => isBoilerName(rel) || (blobPaths.get(sha) ?? 0) >= SHARED_MIN)
      .map(([rel]) => rel),
  )
  const isBoiler = (rel: string): boolean => boilerplate.has(rel) || isBoilerName(rel)

  const fileSet = new Set(pkgFiles.keys())
  const ecosystem: Ecosystem = fileSet.has('package.json')
    ? 'npm'
    : fileSet.has('Cargo.toml')
      ? 'cargo'
      : 'unknown'
  const publicFiles =
    ecosystem === 'npm'
      ? npmPublicFiles(git, refSha, pkg, fileSet)
      : ecosystem === 'cargo'
        ? cargoPublicFiles(fileSet)
        : []
  const publicSet = new Set(publicFiles)
  const decl =
    ecosystem === 'npm'
      ? { git: NPM_DECL_GIT, re: NPM_DECL }
      : ecosystem === 'cargo'
        ? { git: CARGO_DECL_GIT, re: CARGO_DECL }
        : null

  // Walk the homes.
  const aliases = new Aliases()
  aliases.addPrefix(pkg, '')
  const homes: Home[] = [{ kind: 'dir', paths: [pkg], movedAt: null }]
  const queue: { home: Home; walk: HomeWalk }[] = [
    { home: homes[0]!, walk: { rev: refSha, fullHistory: false, exclude: new Set() } },
  ]
  const commits = new Map<string, HistoryCommit & { files: Set<string> }>()
  const decls = new Map<string, DeclChange[]>()
  let truncated = false

  while (queue.length > 0) {
    const { home, walk } = queue.shift()!
    const addsBySha = new Map<string, string[]>()
    for (const rec of logRecords(git, walk, home.paths)) {
      const commit = commits.get(rec.sha) ?? {
        sha: rec.sha,
        date: rec.date,
        subject: rec.subject,
        files: new Set<string>(),
      }
      commits.set(rec.sha, commit)
      for (const e of rec.entries) {
        const mapped = aliases.resolve(e.path)
        if (e.status.startsWith('R') && e.from !== undefined && mapped !== null)
          aliases.addFile(e.from, mapped)
        if (mapped !== null) commit.files.add(mapped)
        if (e.status === 'A' && mapped !== null && !isBoiler(mapped)) {
          const list = addsBySha.get(rec.sha) ?? []
          list.push(e.path)
          addsBySha.set(rec.sha, list)
        }
      }
    }

    for (const [sha, added] of addsBySha) {
      const renames = renamesIn(git, sha)
      const pairs = added.flatMap((to) => {
        const from = renames.get(to)
        return from === undefined || aliases.resolve(from) !== null ? [] : [{ from, to }]
      })
      if (pairs.length === 0) continue
      const { dirs, files } = inferHomes(git, sha, pairs, (dir) => aliases.resolve(dir) !== null)
      const found: Home[] = []
      for (const d of dirs) {
        aliases.addPrefix(d.path, aliases.resolve(d.newDir) ?? '')
        found.push({ kind: 'dir', paths: [d.path], movedAt: sha })
      }
      for (const p of files) {
        const mapped = aliases.resolve(p.to)
        if (mapped !== null) aliases.addFile(p.from, mapped)
      }
      if (files.length > 0) {
        found.push({ kind: 'files', paths: files.map((p) => p.from).sort(), movedAt: sha })
      }
      // The move and everything after it is already logged under the newer home.
      const after = new Set(
        gitText(git, ['rev-list', '--ancestry-path', `${sha}..${refSha}`]).split('\n'),
      )
      after.add(sha)
      for (const h of found) {
        if (homes.some((o) => o.paths.join('\0') === h.paths.join('\0'))) continue
        if (homes.length >= MAX_HOMES) {
          truncated = true
          break
        }
        homes.push(h)
        queue.push({ home: h, walk: { rev: refSha, fullHistory: true, exclude: after } })
      }
    }

    if (decl !== null) {
      for (const d of declChanges(git, walk, home.paths, decl.git, decl.re)) {
        const file = aliases.resolve(d.path)
        if (file === null || isTestPath(file) || !publicSet.has(file)) continue
        const list = decls.get(d.sha) ?? []
        list.push({ commit: d.sha, file, change: d.change, line: d.line })
        decls.set(d.sha, list)
      }
    }
  }

  // Group into release units.
  const line = firstParentLine(git, defaultSha)
  type Building = Omit<ReleaseUnit, 'files' | 'touchesPublicApi' | 'boilerplateOnly'> & {
    files: Set<string>
    order: number
  }
  const units = new Map<string, Building>()
  for (const c of commits.values()) {
    const unitSha = line.unitOf.get(c.sha) ?? c.sha
    let unit = units.get(unitSha)
    if (unit === undefined) {
      const info = line.info.get(unitSha)
      const subject = info?.subject ?? c.subject
      const fromSubject = prFromSubject(subject)
      const fromHost =
        fromSubject === null && opts.hostPr !== undefined ? opts.hostPr(unitSha) : null
      unit = {
        merge: unitSha,
        onDefault: line.unitOf.has(c.sha),
        date: info?.date ?? c.date,
        pr: fromSubject ?? fromHost,
        prSource: fromSubject !== null ? 'subject' : fromHost !== null ? 'host' : null,
        subject,
        commits: [],
        files: new Set(),
        publicDeclChanges: [],
        order: info?.index ?? Number.MAX_SAFE_INTEGER,
      }
      units.set(unitSha, unit)
    }
    unit.commits.push({ sha: c.sha, date: c.date, subject: c.subject })
    for (const f of c.files) unit.files.add(f)
    unit.publicDeclChanges.push(...(decls.get(c.sha) ?? []))
  }

  const ordered = [...units.values()].sort(
    (a, b) => a.order - b.order || a.date.localeCompare(b.date),
  )
  return {
    package: pkg,
    ref,
    refSha,
    defaultBranch: defaultRef,
    ecosystem,
    publicFiles,
    ignoreRule: { basenames, sharedMin: SHARED_MIN, boilerplateFiles: [...boilerplate].sort() },
    homes,
    truncated,
    shallow: gitText(git, ['rev-parse', '--is-shallow-repository']).trim() === 'true',
    units: ordered.map(({ order: _order, files: fileSet, ...u }): ReleaseUnit => {
      const files = [...fileSet].sort()
      u.commits.sort((a, b) => a.date.localeCompare(b.date) || a.sha.localeCompare(b.sha))
      return {
        ...u,
        files,
        touchesPublicApi: u.publicDeclChanges.length > 0 || files.some((f) => publicSet.has(f)),
        boilerplateOnly: files.length > 0 && files.every(isBoiler),
      }
    }),
  }
}

/**
 * The old homes a set of moved-in files implies. Each pair is split at the
 * longest path suffix it keeps (`a/x/f.ts` → `b/x/f.ts` keeps `x/f.ts`, so
 * `a` became `b`), and pairs naming the same old and new directory form a
 * group. A group's old directory is a home when it no longer exists after the
 * move. The split descends into a subdirectory that every pair in the group
 * shares in two cases: the old directory still exists after the move (only
 * part of it moved), or the new directory lies above the package. A group
 * that cannot descend further, and a pair that keeps only its file name or
 * less, leaves its old files as the home.
 */
function inferHomes(
  git: Git,
  sha: string,
  pairs: { from: string; to: string }[],
  tracked: (dir: string) => boolean,
): { dirs: { path: string; newDir: string }[]; files: { from: string; to: string }[] } {
  type Member = { from: string; to: string; rel: string }
  const groups = new Map<string, { oldDir: string; newDir: string; members: Member[] }>()
  const files: { from: string; to: string }[] = []
  for (const pair of pairs) {
    const f = pair.from.split('/')
    const t = pair.to.split('/')
    let k = 0
    while (k < f.length && k < t.length && f[f.length - 1 - k] === t[t.length - 1 - k]) k++
    // The whole old path is kept when a top-level directory moved down: `a/f.ts` → `x/a/f.ts`.
    if (k === f.length && k > 1) k--
    if (k === 0 || k === f.length) {
      files.push(pair)
      continue
    }
    const oldDir = f.slice(0, f.length - k).join('/')
    const newDir = t.slice(0, t.length - k).join('/')
    const key = `${oldDir}\0${newDir}`
    const group = groups.get(key) ?? { oldDir, newDir, members: [] }
    group.members.push({ ...pair, rel: f.slice(f.length - k).join('/') })
    groups.set(key, group)
  }
  const dirs: { path: string; newDir: string }[] = []
  for (const group of groups.values()) {
    let { oldDir, newDir } = group
    let rels = group.members.map((m) => m.rel)
    for (;;) {
      // `./` keeps git from reading a name that starts with `:` as a pattern.
      if (tracked(newDir) && git.lsTree(sha, { paths: [`./${oldDir}`] }).length === 0) {
        dirs.push({ path: oldDir, newDir })
        break
      }
      const first = rels[0]!.split('/')[0]!
      if (!rels.every((r) => r.includes('/') && r.split('/')[0] === first)) {
        files.push(...group.members.map(({ from, to }) => ({ from, to })))
        break
      }
      oldDir = `${oldDir}/${first}`
      newDir = posix.join(newDir, first)
      rels = rels.map((r) => r.slice(first.length + 1))
    }
  }
  return { dirs, files }
}
