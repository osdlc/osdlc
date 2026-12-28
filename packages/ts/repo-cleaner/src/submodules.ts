/**
 * Submodules: what removing a worktree would take with them.
 *
 * A linked worktree's submodules keep their git dirs under the worktree's own
 * git dir (`<common>/worktrees/<id>/modules/<name>`), not the shared one. So
 * `git worktree remove --force` and `git worktree prune` delete each
 * submodule's history with the worktree: a commit made in a submodule and
 * never pushed, a local branch, a stash. Plain `git worktree remove` refuses
 * any worktree with a checked-out submodule, or with a submodule git dir left
 * behind (a `git submodule deinit` leaves one), whatever state it is in, so
 * removing one at all needs `--force`, which also skips git's own check for
 * modified and untracked files. It refuses one whose submodule directory is
 * missing too: git counts that as a change, though it is none to keep (see
 * {@link missingSubmodules}).
 *
 * {@link inspectSubmodules} reads every submodule, nested ones included, and
 * every left-over git dir, and reports what each holds that removal would
 * lose. The sweep turns that into the same risks the worktree's own work
 * carries (`discard-changes`, `abandon-unmerged`); `run` reads it again just
 * before each remove and refuses if anything changed.
 */

import { createHash } from 'node:crypto'
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  opendirSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'

import type { Git, GitSyncCallOptions } from '@osdlc/typed-git'

import { porcelainPath } from './porcelain.ts'
import type { SubmoduleEvidence } from './types.ts'
import { isDir, isFile, mayExist, plural, readErrorText } from './util.ts'

/** One submodule of a worktree, or a submodule git dir it keeps, and what removing the worktree would lose from it. */
export interface Submodule {
  /**
   * The path from the worktree root, `/`-separated, a nested submodule's
   * through its parents (`deps/lib/inner`). For a git dir no checkout uses,
   * its name under `modules/`, nested names joined the same way.
   */
  path: string
  /** The commit the enclosing repository's index records; null for a git dir no checkout uses. */
  recorded: string | null
  /** Checked out: its directory holds a `.git`. */
  populated: boolean
  /** The commit checked out; null when not populated or unreadable. */
  head: string | null
  /** Its git dir, absolute; null when it has none (never initialized, or initialized elsewhere). */
  gitDir: string | null
  /**
   * `git status --porcelain` lines inside it, a nested submodule's change
   * included, the lines of nested submodules that hold no change to keep
   * (see {@link gitlinkChanges}) left out. When not populated, the files in its
   * directory, which git shows nowhere.
   */
  dirtyFiles: number
  /**
   * Its submodules whose directory is missing, nested ones included, by their
   * path from it. See {@link missingSubmodules}.
   */
  missingSubmodules: string[]
  /** Commits that only its own refs hold, no remote-tracking one; see {@link unsharedWork}. */
  unpushedCommits: number
  /** Stash entries. A linked worktree's submodule stashes live in its private git dir. */
  stashes: number
  /**
   * Set when only tags hold commits that no remote-tracking ref has, and a remote
   * has each of those tags, so none of the commits is counted: a digest of the
   * tags. While it stays the same, a later look need not ask the remote.
   */
  fetchedTags?: string | undefined
  /** The {@link newestHeadMoves} of its git dir; null when it has none, or they could not be read. */
  headReflog: string[] | null
  /** Files marked skip-worktree or assume-unchanged, whose edits status hides. */
  hiddenIndexPaths: string[]
  /** Directories inside it that hold a repository of their own; see {@link readIndexHazards}. */
  nestedRepositories: string[]
  /** Why it could not be read; null when it was. An unreadable submodule could hold anything. */
  error: string | null
}

/** Everything {@link inspectSubmodules} found in one worktree. */
export interface SubmoduleReport {
  /** Every submodule, nested ones after their parent, then every left-over git dir. */
  submodules: Submodule[]
  /**
   * The worktree's own `git status --porcelain` lines, less those of
   * submodules that hold no change to keep (see {@link gitlinkChanges}); 0
   * when its directory is gone.
   */
  worktreeDirtyFiles: number
  /** Those lines themselves, the {@link worktreeDirtyFiles} counted. */
  worktreeDirtyLines: string[]
  /**
   * Every submodule whose directory is missing (see {@link missingSubmodules}), a
   * nested one by its path from the worktree root. None is a dirty file.
   */
  missing: string[]
  /**
   * True when plain `git worktree remove` refuses this worktree: a submodule
   * is checked out, the worktree's git dir keeps a `modules/` directory, or a
   * submodule directory is missing. Removing it then takes `--force`.
   */
  forceRequired: boolean
  /** Submodules with modified, staged or untracked files, or files where one is not checked out. Removal discards them. */
  dirty: Submodule[]
  /** Submodules holding commits or stashes no remote has. Removal deletes them. */
  unpushed: Submodule[]
  /** Submodules that could not be read, so nobody can say they are safe to lose. */
  unreadable: Submodule[]
  /**
   * Why the worktree itself could not be read; null when it was. Its own files
   * are then not known: {@link worktreeDirtyFiles} is 0 and says nothing. One
   * broken submodule is enough, since `git status` fails on it.
   */
  error: string | null
}

/**
 * What `status` cannot show in the checkout at `dir`: files marked
 * skip-worktree or assume-unchanged, whose edits status hides, and untracked
 * or ignored directories that hold a repository of their own: under an
 * untracked directory at any depth, but of an ignored one only the top is
 * checked, since listing what is under it (`node_modules`) is slow. So is a
 * directory with tracked files that someone ran `git init` in, which git lists
 * nowhere, and a repository in the place of a tracked file, which git shows as
 * a change of that file, not always the same one. A path the index has as a
 * submodule is not one of these. For a worktree and each submodule alike.
 *
 * Throws when a directory cannot be read ({@link assertReadable}): git leaves
 * out what is in it, with a warning at most.
 */
export function readIndexHazards(
  at: Git,
  dir: string,
): { hiddenIndexPaths: string[]; nestedRepositories: string[] } {
  const tagged = at.lsFilesTagged()
  const submodules = new Set(at.submodules().map((s) => s.path))
  const tracked = trackedDirectories(tagged.map((row) => row.path))
  const others = at.lsFiles({ others: true, directory: true })
  const modified = at
    .rawChecked(['ls-files', '-z', '--modified'])
    .stdout.split('\0')
    .filter((path) => path !== '' && !submodules.has(path))
    .map((path) => `${path}/`)
  // Sorted: a directory before those in it.
  for (const path of ['', ...tracked].sort()) assertReadable(dir, path)
  const stoppedAt = assertUntrackedReadable(at, dir, [
    ...others.filter((path) => path.endsWith('/')),
    // A directory in the place of a tracked file: git lists only the file.
    ...modified.filter((path) => isOwnDirectory(dir, path)),
  ])
  const listed = new Set([
    ...tracked,
    ...modified,
    ...others,
    ...stoppedAt,
    // git does not go into a repository, and lists it as a directory.
    ...at.lsFiles({ others: true, excludeStandard: true }),
    // Each ignored directory by its own name, also inside an untracked one.
    ...at
      .rawChecked(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'])
      .stdout.split('\0'),
  ])
  return {
    hiddenIndexPaths: tagged
      .filter((row) => row.tag === 'S' || row.tag !== row.tag.toUpperCase())
      .map((row) => row.path),
    nestedRepositories: [...listed].filter(
      (p) => p.endsWith('/') && holdsDotGit(dir, p) && !throughLink(dir, p),
    ),
  }
}

/** Whether `path` (a `dir/`) under `root` is a directory there, and not reached through a link. */
function isOwnDirectory(root: string, path: string): boolean {
  try {
    return (
      namedOnDisk(root, path.slice(0, -1)).some((dir) => lstatSync(dir).isDirectory()) &&
      !throughLink(root, path)
    )
  } catch {
    // Not there, or a file has taken the place of a directory above it.
    return false
  }
}

/**
 * Throws when the directory `path` (a `dir/`, or `''`) under `root` is there
 * and may not be listed or entered. One reached through a link is not `root`'s.
 */
function assertReadable(root: string, path: string): void {
  try {
    for (const dir of namedOnDisk(root, path)) {
      opendirSync(dir).closeSync()
      accessSync(dir, constants.X_OK)
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? String(err)
    if (code === 'ENOENT' || code === 'ENOTDIR' || throughLink(root, path)) return
    throw new Error(`its directory ${path === '' ? './' : path} cannot be read: ${code}`)
  }
}

/**
 * The directory `path` names under `root`, as its bytes on disk.
 * A name that is not valid UTF-8 has U+FFFD in it by now, which names nothing on
 * disk: every directory whose name reads the same stands for it, links left out.
 */
function namedOnDisk(root: string, path: string): Buffer[] {
  if (!path.includes('\uFFFD')) return [Buffer.from(join(root, path))]
  return path
    .split('/')
    .filter((part) => part !== '')
    .reduce(
      (dirs, part) =>
        dirs.flatMap((dir) =>
          readdirSync(dir, { encoding: 'buffer', withFileTypes: true })
            .filter((entry) => entry.isDirectory() && entry.name.toString() === part)
            .map((entry) => Buffer.concat([dir, Buffer.from('/'), entry.name])),
        ),
      [Buffer.from(root)],
    )
}

/** Whether the directory `path` (a `dir/`) under `root` has a `.git` in it. */
function holdsDotGit(root: string, path: string): boolean {
  if (!path.includes('\uFFFD')) return existsSync(join(root, path, '.git'))
  return namedOnDisk(root, path).some((dir) =>
    existsSync(Buffer.concat([dir, Buffer.from('/.git')])),
  )
}

/**
 * {@link assertReadable} for each directory `tops` of the checkout at `root`,
 * the untracked ones, and for each under it. Of an ignored one only the top is looked at,
 * as {@link readIndexHazards} does, and nothing in one that has a `.git`: those
 * are returned, since git lists one only when it takes it for a repository.
 */
function assertUntrackedReadable(at: Git, root: string, tops: readonly string[]): string[] {
  const stoppedAt: string[] = []
  let level = tops
  while (level.length > 0) {
    for (const path of level) assertReadable(root, path)
    // `./`: a name that starts with `:` would be read as a pattern. No `/` at
    // the end: with one, git takes a folder whose content `dir/*` ignores for
    // ignored itself, though a `!dir/keep/` may follow.
    const asked = (path: string): string => `./${path.slice(0, -1)}`
    const ignored = at.checkIgnore(level.map(asked))
    const open = level.filter((path) => !ignored.has(asked(path)))
    stoppedAt.push(...open.filter((path) => holdsDotGit(root, path)))
    level = open
      .filter((path) => !stoppedAt.includes(path))
      .flatMap((path) =>
        namedOnDisk(root, path).flatMap((dir) =>
          readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => `${path}${entry.name}/`),
        ),
      )
  }
  return stoppedAt
}

/** Whether `path`, a `dir/` under `root`, is reached through a symbolic link: what is there stays when `root` goes. */
function throughLink(root: string, path: string): boolean {
  let at = root
  return path
    .split('/')
    .filter((part) => part !== '')
    .some((part) => {
      at = join(at, part)
      return lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink() === true
    })
}

/** Every directory that holds one of `paths`, as `dir/`, but for the top. */
function trackedDirectories(paths: readonly string[]): Set<string> {
  const out = new Set<string>()
  for (const path of paths) {
    for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
      const dir = path.slice(0, end + 1)
      if (out.has(dir)) break
      out.add(dir)
    }
  }
  return out
}

/**
 * The private git dir of each linked worktree of the repository whose shared
 * git dir is `commonDir`, by the worktree's path; read once from every
 * `<commonDir>/worktrees/<id>/gitdir`. Works for a worktree whose directory is
 * gone, where `rev-parse` has nothing to run in.
 */
export function worktreeGitDirs(commonDir: string): Map<string, string> {
  const admin = join(commonDir, 'worktrees')
  const out = new Map<string, string>()
  let ids: string[]
  try {
    ids = readdirSync(admin)
  } catch {
    return out
  }
  for (const id of ids) {
    try {
      const pointer = readFileSync(join(admin, id, 'gitdir'), 'utf-8').trim()
      const dotGit = isAbsolute(pointer) ? pointer : join(admin, id, pointer)
      out.set(resolve(dirname(dotGit)), join(admin, id))
    } catch {
      // Not a worktree's admin dir, or one being written; not one of ours either way.
    }
  }
  return out
}

/** A repository's git dir: `HEAD` and `objects` side by side. */
const isGitDir = (dir: string): boolean =>
  existsSync(join(dir, 'HEAD')) && isDir(join(dir, 'objects'))

/** What macOS's Finder leaves in a folder someone opened. */
const FINDER_FILE = '.DS_Store'

/** What {@link moduleGitDirs} found: a git dir, or with `error`, something it cannot take for one. */
interface ModuleGitDir {
  name: string
  dir: string
  error: string | null
}

/**
 * Every git dir under `modules`, a nested submodule's (`<name>/modules/<name>`)
 * included. What is neither one nor a directory on the way to one has an
 * `error`: a git dir that lost its `HEAD` or `objects` may still hold work, and
 * so may a directory that cannot be read. An empty directory holds nothing.
 */
function moduleGitDirs(modules: string, prefix = ''): ModuleGitDir[] {
  const unreadable = (error: string): ModuleGitDir[] => [
    { name: prefix === '' ? 'modules' : prefix, dir: modules, error },
  ]
  let entries: string[]
  try {
    entries = readdirSync(modules)
      .filter((entry) => entry !== FINDER_FILE)
      .sort()
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException
    return code === 'ENOENT' ? [] : unreadable(readErrorText(err))
  }
  if (entries.some((entry) => !isDir(join(modules, entry)))) {
    return unreadable(`${modules} holds files, but is no git repository`)
  }
  const out: ModuleGitDir[] = []
  for (const entry of entries) {
    const dir = join(modules, entry)
    const name = prefix === '' ? entry : `${prefix}/${entry}`
    if (isGitDir(dir)) {
      out.push({ name, dir, error: null }, ...moduleGitDirs(join(dir, 'modules'), name))
    } else {
      // A submodule name may hold slashes: `modules/vendor/lib`.
      out.push(...moduleGitDirs(dir, name))
    }
  }
  return out
}

/** Every file under `dir`, by its `/`-separated path from it; none when `dir` is not there. */
function filesUnder(dir: string): string[] {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  return entries
    .filter((entry) => entry.name !== FINDER_FILE)
    .flatMap((entry) =>
      entry.isDirectory()
        ? filesUnder(join(dir, entry.name)).map((path) => `${entry.name}/${path}`)
        : [entry.name],
    )
}

/** Whether `a` and `b` are one file on disk. */
function isSameFile(a: string, b: string): boolean {
  try {
    const [x, y] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })]
    return x.ino === y.ino && x.dev === y.dev
  } catch {
    return false
  }
}

/** Whether the file at `path` holds anything; true when that cannot be told. */
function holdsText(path: string): boolean {
  try {
    return statSync(path).size > 0
  } catch {
    return mayExist(path)
  }
}

/**
 * Throws when the git dir `gitDir` lost a ref that work may hang on, which git
 * passes over without a word: a local branch or the stash whose reflog is still
 * there (git deletes the two together), or a directory of branches that cannot
 * be read. `refs` are the branches and the stash that git lists. The reftable
 * format has no such files, and git reads its one table or fails.
 */
function assertRefsWhole(gitDir: string, refs: readonly string[]): void {
  if (existsSync(join(gitDir, 'reftable'))) return
  const logs = join(gitDir, 'logs')
  // Where the file system ignores case, or how an accent is spelled, a reflog may
  // have its name in another form than the ref: it is then the ref's own file too.
  const plain = (ref: string): string => ref.normalize('NFC').toLowerCase()
  const listed = (ref: string): boolean =>
    refs.includes(ref) ||
    refs.some((r) => plain(r) === plain(ref) && isSameFile(join(logs, r), join(logs, ref)))
  // For its throw: git may list no branches where it cannot read their folder.
  filesUnder(join(gitDir, 'refs', 'heads'))
  const logged = filesUnder(join(logs, 'refs', 'heads')).map((path) => `refs/heads/${path}`)
  for (const ref of [...logged, 'refs/stash']) {
    if (listed(ref)) continue
    if (holdsText(join(logs, ref)) || (ref === 'refs/stash' && mayExist(join(gitDir, ref)))) {
      throw new Error(`its ${ref} is lost or damaged`)
    }
  }
}

/** The newest line in the HEAD reflog file of the git dir `gitDir`; null when there is none. */
function lastHeadLine(gitDir: string): string | null {
  const log = join(gitDir, 'logs', 'HEAD')
  return holdsText(log) ? readFileSync(log, 'utf-8').trimEnd().split('\n').at(-1)! : null
}

/**
 * The commit HEAD was last at, by the reflog of the git dir `gitDir`; null when
 * there is none. For a HEAD that names no commit: one that lost its branch, or
 * that `git checkout --orphan` took off one.
 */
function lastHead(gitDir: string): string | null {
  const last = lastHeadLine(gitDir)
  if (last === null) return null
  const sha = /^[0-9a-f]{40,64} ([0-9a-f]{40,64}) /.exec(last)?.[1]
  if (sha === undefined) throw new Error('its HEAD names no commit, and its reflog is damaged')
  return /^0+$/.test(sha) ? null : sha
}

/** Environment that has git read the git dir `dir` alone, with no working tree of its own. */
const bareCall = (dir: string): { env: Record<string, string> } => ({
  env: { GIT_DIR: dir, GIT_WORK_TREE: dir },
})

/**
 * The newest reflog entry of HEAD in the git dir `gitDir`, and of HEAD in each
 * worktree linked to it: the commit, the time and what moved it, with the linked
 * worktree's id in front. git adds an entry each time HEAD moves, also when it
 * goes back where it was, and a commit it left behind may be in no ref; compare
 * two of these with {@link headsMoved}. Asked of git, which reads every format
 * of refs. A HEAD that has no reflog, or an expired one, has the newest entry of
 * its branch, or none. git shows no entry of a HEAD on a branch with no commit:
 * the list then says so, and has the reflog file's line.
 *
 * Throws when one cannot be read.
 */
export function newestHeadMoves(git: Git, gitDir: string): string[] {
  let linked: string[] = []
  try {
    linked = readdirSync(join(gitDir, 'worktrees')).sort()
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err
  }
  const moves = (dir: string): string[] => {
    const call = bareCall(dir)
    if (git.resolveRef('HEAD', call) === null) return ['no commit', lastHeadLine(dir) ?? '']
    const { stdout } = git.rawChecked(
      ['log', '--no-show-signature', '-g', '-1', '--date=raw', '--format=%H %gD %gs', 'HEAD', '--'],
      call,
    )
    return [stdout.trimEnd()]
  }
  return [
    ...moves(gitDir),
    ...linked
      .map((id) => ({ id, dir: join(gitDir, 'worktrees', id) }))
      .filter(({ dir }) => mayExist(join(dir, 'HEAD')))
      .flatMap(({ id, dir }) => moves(dir).map((move) => (move === '' ? '' : `${id}: ${move}`))),
  ].filter((move) => move !== '')
}

/**
 * Whether a HEAD moved between `was` and `now`, two answers of
 * {@link newestHeadMoves}, null for one that could not be read: `now` has an
 * entry that `was` has not. An entry that is only gone has expired, as `git gc`
 * makes it, and says nothing.
 */
export function headsMoved(was: unknown, now: unknown): boolean {
  if (Array.isArray(was) && Array.isArray(now)) return now.some((move) => !was.includes(move))
  return (was ?? null) !== (now ?? null)
}

/** The tags that the remotes of the repository `git` and `call` name have, each as `<object> refs/tags/<name>`. */
export type RemoteTags = (git: Git, call: GitSyncCallOptions) => ReadonlySet<string>

/**
 * Asks each remote for its tags with `git ls-remote --tags`, once per address:
 * `answers` holds what was said. One that does not answer within `timeoutMs`,
 * or cannot be asked, has none.
 */
export function remoteTagsReader(
  answers: Map<string, ReadonlySet<string>>,
  timeoutMs: number,
): RemoteTags {
  const none: ReadonlySet<string> = new Set()
  const ask = (git: Git, remote: string, call: GitSyncCallOptions): ReadonlySet<string> => {
    const found = git.try.lsRemote(remote, undefined, { ...call, tags: true, timeoutMs })
    return found.ok ? new Set(found.value.map(({ sha, ref }) => `${sha} ${ref}`)) : none
  }
  return (git, call) => {
    const remotes = git.try.remotes(call)
    const tags = new Set<string>()
    for (const remote of remotes.ok ? remotes.value : []) {
      const address = git.soft.remoteGetUrl(remote, call)
      if (address === null) continue
      // A relative path is another place from each repository.
      const shared = isAbsolute(address) || address.includes(':')
      const answer = (shared ? answers.get(address) : undefined) ?? ask(git, remote, call)
      if (shared) answers.set(address, answer)
      for (const tag of answer) tags.add(tag)
    }
    return tags
  }
}

/** How a tag is told to be on a remote: by asking, or by what the sweep that asked has recorded. */
interface TagSource {
  remoteTags?: RemoteTags | undefined
  /** {@link Submodule.fetchedTags} as recorded. */
  judged?: string | undefined
}

/** The part of a {@link Submodule} that {@link unsharedWork} reads. */
type UnsharedWork = Pick<Submodule, 'unpushedCommits' | 'stashes' | 'fetchedTags'>

/**
 * What only the git dir `gitDir` holds: the commits that a ref of any kind (a
 * branch, a tag, ...) has, or HEAD here or in a worktree linked to it, but no
 * remote-tracking ref, and the stash's entries. git does not record where a tag
 * came from. So when only tags hold such commits, a tag that a remote has at the
 * same object, by `tags`, is not counted; without an answer it is. `call` goes
 * with each git command: for a git dir with no checkout, `GIT_DIR` and `GIT_WORK_TREE`, as `--git-dir`
 * and `--work-tree` set them. `hasHead` is asked of git when the caller does
 * not know it already. Throws when a ref is lost ({@link assertRefsWhole}).
 */
function unsharedWork(
  git: Git,
  gitDir: string,
  tags: TagSource,
  call: GitSyncCallOptions = {},
  hasHead = git.soft.hasHistory(call),
): UnsharedWork {
  const refs = git.forEachRef(['refs/heads/', 'refs/stash'], { ...call, format: '%(refname)' })
  assertRefsWhole(gitDir, refs)
  // An unborn HEAD (a git dir whose clone never finished) has no commits of its
  // own, so it is left out; one that was born stands for the commit it was last at.
  const head = hasHead ? 'HEAD' : lastHead(gitDir)
  const count = (what: string[], input?: string): number => {
    const { stdout } = git.rawChecked(
      ['rev-list', '--count', ...what, '--not', '--remotes', '--'],
      {
        ...call,
        input,
      },
    )
    if (!/^\d+\n?$/.test(stdout)) throw new Error('its unpushed commits could not be counted')
    return Number(stdout)
  }
  // Every ref, and HEAD in each linked worktree.
  const held = [...(head === null ? [] : [head]), '--exclude=refs/stash']
  let unpushedCommits = count([...held, '--all'])
  let fetchedTags: string | undefined
  if (unpushedCommits > 0 && (tags.judged ?? tags.remoteTags) !== undefined) {
    if (count([...held, '--exclude=refs/tags/*', '--all']) === 0) {
      const own = git.forEachRef(['refs/tags/'], { ...call, format: '%(objectname) %(refname)' })
      const digest = createHash('sha256')
        .update([unpushedCommits, ...own].join('\n'))
        .digest('hex')
      const fetched = digest === tags.judged ? new Set(own) : tags.remoteTags?.(git, call)
      const local = own.filter((tag) => fetched?.has(tag) !== true)
      if (local.length < own.length) {
        const objects = local.map((tag) => `${tag.split(' ')[0]!}\n`).join('')
        unpushedCommits = local.length === 0 ? 0 : count(['--stdin'], objects)
      }
      if (unpushedCommits === 0) fetchedTags = digest
    }
  }
  // Entries in `refs/stash`'s reflog, one per `git stash list` line. The ref
  // itself holds the newest, also when the reflog is gone.
  const stashes = refs.includes('refs/stash')
    ? Math.max(1, git.soft.reflog('refs/stash', call).length)
    : 0
  return { unpushedCommits, stashes, fetchedTags }
}

function blank(path: string, recorded: string | null): Submodule {
  return {
    path,
    recorded,
    populated: false,
    head: null,
    gitDir: null,
    dirtyFiles: 0,
    missingSubmodules: [],
    unpushedCommits: 0,
    stashes: 0,
    headReflog: null,
    hiddenIndexPaths: [],
    nestedRepositories: [],
    error: null,
  }
}

/**
 * Throws when git would read another repository than the checkout at `dir`:
 * where the `.git` in it is no repository, git goes on to the one around
 * `dir`, and `dir` is then a directory in that one, with a prefix. Not asked
 * for a regular `.git` file, as nearly every worktree and submodule has: git
 * itself fails on one that leads nowhere.
 */
function assertOwnRepository(at: Git, dir: string): void {
  if (!isFile(join(dir, '.git')) && at.revParse('--show-prefix') !== null) {
    throw new Error('its .git is not a git repository')
  }
}

/** Read the checked-out submodule at `dir`, then its own submodules. */
function readCheckout(
  git: Git,
  dir: string,
  entry: Submodule,
  out: Submodule[],
  tagsOf: (path: string) => TagSource,
): void {
  const at = git.at(dir)
  out.push(entry)
  try {
    assertOwnRepository(at, dir)
    entry.head = at.resolveRef('HEAD')
    entry.gitDir = at.gitDir()
    if (entry.gitDir === null) throw new Error('its git dir was not found')
    // First, so that a HEAD that moves during the reads below shows later.
    entry.headReflog = newestHeadMoves(at, entry.gitDir)
    Object.assign(
      entry,
      unsharedWork(at, entry.gitDir, tagsOf(entry.path), {}, entry.head !== null),
    )
    Object.assign(entry, readIndexHazards(at, dir))
    // Children first: how this level counts a child's line depends on what the child holds.
    const children = at
      .submodules()
      .map((child) =>
        readSubmodule(
          git,
          dir,
          `${entry.path}/${child.path}`,
          child.path,
          child.commit,
          out,
          tagsOf,
        ),
      )
    const status = readStatus(at, dir, children)
    entry.dirtyFiles = status.dirtyFiles
    entry.missingSubmodules = withNested(status.missing, children)
  } catch (err) {
    entry.error = readErrorText(err)
  }
}

/**
 * What the directory of a submodule that is not checked out holds. It is
 * empty when git makes it, and git shows nothing put there, neither in
 * `status` nor in `ls-files --others`, but a removed worktree takes it along.
 * Links are counted, not followed.
 */
function strayContent(dir: string): { dirtyFiles: number; nestedRepositories: string[] } {
  const found = { dirtyFiles: 0, nestedRepositories: [] as string[] }
  if (!isDir(dir)) return found
  const walk = (under: string): void => {
    for (const entry of readdirSync(join(dir, under), { withFileTypes: true })) {
      const path = `${under}${entry.name}`
      if (!entry.isDirectory()) found.dirtyFiles += 1
      else if (existsSync(join(dir, path, '.git'))) found.nestedRepositories.push(`${path}/`)
      else walk(`${path}/`)
    }
  }
  walk('')
  return found
}

function readSubmodule(
  git: Git,
  parentDir: string,
  label: string,
  path: string,
  recorded: string,
  out: Submodule[],
  tagsOf: (path: string) => TagSource,
): { path: string; entry: Submodule } {
  const dir = submoduleDir(parentDir, path)
  const entry = blank(label, recorded)
  if (!mayExist(join(dir, '.git'))) {
    try {
      if (!throughLink(parentDir, path)) Object.assign(entry, strayContent(dir))
    } catch (err) {
      entry.error = readErrorText(err)
    }
    out.push(entry)
    return { path, entry }
  }
  entry.populated = true
  readCheckout(git, dir, entry, out, tagsOf)
  return { path, entry }
}

/**
 * Every submodule of the worktree at `worktree`, nested ones included, and
 * every submodule git dir its private git dir keeps that no checkout uses.
 *
 * `gitDir` is the worktree's private git dir. Without it, it is asked of git
 * when the directory is there. A worktree whose directory is gone has no
 * checkouts to read, but its git dir may still hold submodule history: find it
 * with {@link worktreeGitDirs}. Without it, such a worktree counts as unreadable.
 *
 * `remoteTags` says which tags the remotes of a submodule have: it is asked when
 * only tags hold commits no remote-tracking ref has. `judged` is what an earlier
 * look with it found, taken in place of asking while the tags are the same.
 *
 * Never throws for a submodule it cannot read: that submodule comes back with
 * `error` set, and in `unreadable`. Nor for the worktree itself: the report's
 * own `error` says that git could not read it. One worktree nobody can read
 * must not keep the repository's others from being judged.
 */
export function inspectSubmodules(
  git: Git,
  worktree: string,
  opts: {
    gitDir?: string | null | undefined
    remoteTags?: RemoteTags | undefined
    judged?: readonly SubmoduleEvidence[] | undefined
  } = {},
): SubmoduleReport {
  const tagsOf = (path: string): TagSource => ({
    remoteTags: opts.remoteTags,
    judged: opts.judged?.find((s) => s.path === path && s.fetchedTags !== undefined)?.fetchedTags,
  })
  const out: Submodule[] = []
  const onDisk = mayExist(join(worktree, '.git'))
  let gitDir = opts.gitDir ?? null
  let error: string | null = null
  let top = { dirtyFiles: 0, lines: [] as string[], missing: [] as string[] }
  const children: { path: string; entry: Submodule }[] = []
  if (onDisk) {
    const at = git.at(worktree)
    try {
      assertOwnRepository(at, worktree)
      gitDir ??= at.gitDir()
      for (const sub of at.submodules()) {
        children.push(readSubmodule(git, worktree, sub.path, sub.path, sub.commit, out, tagsOf))
      }
      top = readStatus(at, worktree, children)
    } catch (err) {
      error = readErrorText(err)
    }
  } else if (gitDir === null) {
    error = 'its directory is gone, and its git dir was not found'
  }

  // A git dir under `modules/` that no checkout above uses: a deinit leaves
  // one, and so does a worktree whose directory was deleted. Its history goes
  // with the worktree's git dir all the same.
  const modules = gitDir === null ? null : join(gitDir, 'modules')
  const used = new Set(out.flatMap((s) => (s.gitDir === null ? [] : [resolve(s.gitDir)])))
  if (modules !== null) {
    for (const { name, dir, error: why } of moduleGitDirs(modules)) {
      if (used.has(resolve(dir))) continue
      // Said already by the checkout that uses it.
      if (why !== null && out.some((s) => s.error !== null && s.path === name)) continue
      const entry = blank(name, null)
      entry.gitDir = dir
      try {
        if (why !== null) throw new Error(why)
        entry.headReflog = newestHeadMoves(git, dir)
        // `--work-tree`: the git dir's `core.worktree` may name a directory
        // that is gone, and git would fail to enter it. These reads never
        // touch a working tree, so the git dir itself stands in.
        Object.assign(entry, unsharedWork(git, dir, tagsOf(name), bareCall(dir)))
      } catch (err) {
        entry.error = readErrorText(err)
      }
      out.push(entry)
    }
  }

  return {
    submodules: out,
    worktreeDirtyFiles: top.dirtyFiles,
    worktreeDirtyLines: top.lines,
    missing: withNested(top.missing, children),
    forceRequired:
      out.some((s) => s.populated) ||
      (modules !== null && isDir(modules)) ||
      top.missing.length > 0,
    dirty: out.filter((s) => s.dirtyFiles > 0),
    unpushed: out.filter((s) => s.unpushedCommits > 0 || s.stashes > 0),
    unreadable: out.filter((s) => s.error !== null),
    error,
  }
}

/** `missing` at one level, then each child's own, by their path from that level. */
function withNested(
  missing: readonly string[],
  children: readonly { path: string; entry: Submodule }[],
): string[] {
  return [
    ...missing,
    ...children.flatMap((c) => c.entry.missingSubmodules.map((p) => `${c.path}/${p}`)),
  ]
}

/** The directory of submodule `path` (`/`-separated, as the index has it) under `root`. */
const submoduleDir = (root: string, path: string): string => join(root, ...path.split('/'))

/**
 * The submodules of the checkout at `dir` whose directory is missing while
 * the index records the commit HEAD does: ` D <path>` for a gitlink in
 * `git status`. A worktree added without `--recurse-submodules` has an empty
 * directory for each submodule; once that is removed, status shows this. It
 * is no change to keep: the gitlink is in the commit, and the submodule's
 * history is read from its git dirs by {@link inspectSubmodules}.
 *
 * Any other change to a gitlink is not one: a different commit staged (`MD`),
 * the directory replaced by a file (` T`), a modified checkout (` M`).
 * Asks git only when the directory of one of the checkout's submodules is gone.
 */
export function missingSubmodules(at: Git, dir: string): string[] {
  return gitlinkChanges(
    at,
    dir,
    at.submodules().map((g) => ({ path: g.path, entry: null })),
  ).missing
}

/**
 * Status lines of the checkout at `dir` for its submodules `children` that
 * hold no change to keep: a submodule whose directory is missing, and a
 * checked-out one at its recorded commit whose only changes are such missing
 * submodules of its own (status shows it as ` M <path>`). `entry` is what was
 * read of each child; null when it was not read.
 */
function gitlinkChanges(
  at: Git,
  dir: string,
  children: readonly { path: string; entry: Submodule | null }[],
): { missing: string[]; hollow: string[] } {
  const absent = new Set<string>()
  const hollow = new Set<string>()
  for (const { path, entry } of children) {
    if (lstatSync(submoduleDir(dir, path), { throwIfNoEntry: false }) === undefined) {
      absent.add(path)
    } else if (
      entry !== null &&
      entry.populated &&
      entry.error === null &&
      entry.head === entry.recorded &&
      entry.dirtyFiles === 0 &&
      entry.missingSubmodules.length > 0
    ) {
      hollow.add(path)
    }
  }
  if (absent.size === 0 && hollow.size === 0) return { missing: [], hollow: [] }
  const paths = [...absent, ...hollow].map((p) => `:(literal)${p}`)
  const entries = at.statusReport({ paths, untrackedFiles: 'no' }).entries
  const unchanged = entries.filter((e) => e.kind === 'changed' && e.x === '.')
  return {
    missing: unchanged.filter((e) => e.y === 'D' && absent.has(e.path)).map((e) => e.path),
    hollow: unchanged
      .filter(
        (e) =>
          e.y === 'M' &&
          hollow.has(e.path) &&
          e.submodule !== null &&
          !e.submodule.commitChanged &&
          !e.submodule.untracked,
      )
      .map((e) => e.path),
  }
}

/**
 * The checkout's `git status --porcelain` lines and their count, less the
 * lines of submodules that hold no change to keep ({@link gitlinkChanges}),
 * and the submodules whose directory is missing.
 */
function readStatus(
  at: Git,
  dir: string,
  children: readonly { path: string; entry: Submodule | null }[],
): { dirtyFiles: number; lines: string[]; missing: string[] } {
  const all = at.statusPorcelain()
  if (all.length === 0) return { dirtyFiles: 0, lines: [], missing: [] }
  const { missing, hollow } = gitlinkChanges(at, dir, children)
  const skip = new Set([...missing, ...hollow])
  const lines = skip.size === 0 ? all : all.filter((line) => !skip.has(porcelainPath(line)))
  return { dirtyFiles: lines.length, lines, missing }
}

/** `submodule sub is not checked out`, or `submodules a, b are not checked out`. */
export function missingSubmodulesPhrase(paths: readonly string[]): string {
  return paths.length === 1
    ? `submodule ${paths[0]} is not checked out`
    : `submodules ${paths.join(', ')} are not checked out`
}

/** `Submodule sub is not checked out (its directory is missing); not counted as a dirty file.` */
export function missingSubmodulesNote(paths: readonly string[]): string {
  return paths.length === 1
    ? `Submodule ${paths[0]} is not checked out (its directory is missing); not counted as a dirty file.`
    : `Submodules ${paths.join(', ')} are not checked out (their directories are missing); not counted as dirty files.`
}

/** `Submodule sub is not checked out, but its directory holds 2 files; git status does not show them.` */
export function strayFilesNote({ path, dirtyFiles }: Submodule): string {
  return `Submodule ${path} is not checked out, but its directory holds ${plural(dirtyFiles, 'file', 'files')}; git status does not show ${dirtyFiles === 1 ? 'it' : 'them'}.`
}

/** The report as `evidence.submodules`, for a row and its plan fingerprint. */
export function submoduleFacts(report: SubmoduleReport): SubmoduleEvidence[] {
  return report.submodules.map((s) => ({
    path: s.path,
    populated: s.populated,
    head: s.head,
    recorded: s.recorded,
    dirtyFiles: s.dirtyFiles,
    unpushedCommits: s.unpushedCommits,
    stashes: s.stashes,
    headReflog: s.headReflog,
    ...(s.fetchedTags === undefined ? {} : { fetchedTags: s.fetchedTags }),
    ...(s.error === null ? {} : { error: s.error }),
  }))
}

/**
 * Why the remove of a worktree with this report would lose something,
 * one sentence each; empty when it would lose nothing. The grants accept what
 * they accept in the worktree itself: `discard` (`discard-changes`) modified
 * and untracked files, `abandon` (`abandon-unmerged`) commits and stashes no
 * remote has. A worktree or submodule that could not be read, hidden index
 * flags and nested repositories are never accepted.
 */
export function submoduleHazards(
  report: SubmoduleReport,
  opts: { discard?: boolean; abandon?: boolean } = {},
): string[] {
  const out: string[] = []
  const names = (subs: Submodule[]): string => subs.map((s) => s.path).join(', ')
  if (report.unreadable.length > 0)
    out.push(`could not read ${unreadablePhrase(report.unreadable)}`)
  else if (report.error !== null) out.push(`could not read the worktree (${report.error})`)
  if (opts.abandon !== true && report.unpushed.length > 0) {
    const hold = report.unpushed.length === 1 ? 'holds' : 'hold'
    out.push(`${unpushedPhrase(report.unpushed)} ${hold} work no remote has`)
  }
  const hidden = report.submodules.filter((s) => s.hiddenIndexPaths.length > 0)
  if (hidden.length > 0) out.push(`submodule(s) ${names(hidden)} hide edits behind index flags`)
  const nested = report.submodules.filter((s) => s.nestedRepositories.length > 0)
  if (nested.length > 0) out.push(`submodule(s) ${names(nested)} hold nested repositories`)
  if (opts.discard !== true && report.dirty.length > 0) {
    out.push(`submodule(s) ${names(report.dirty)} have uncommitted changes`)
  }
  return out
}

/** `submodule sub (1 unpushed commit)`, or `submodules sub (1 unpushed commit), deps/x (2 stashes)`. */
export function unpushedPhrase(subs: readonly Submodule[]): string {
  const which = subs.length === 1 ? 'submodule' : 'submodules'
  return `${which} ${subs.map((s) => `${s.path} (${unsharedPhrase(s)})`).join(', ')}`
}

/** `submodule(s) sub (<why it could not be read>)`. */
export function unreadablePhrase(subs: readonly Submodule[]): string {
  return `submodule(s) ${subs.map((s) => `${s.path} (${s.error})`).join(', ')}`
}

/** `2 unpushed commits, 1 stash`. */
export function unsharedPhrase(s: Pick<Submodule, 'unpushedCommits' | 'stashes'>): string {
  const parts: string[] = []
  if (s.unpushedCommits > 0)
    parts.push(plural(s.unpushedCommits, 'unpushed commit', 'unpushed commits'))
  if (s.stashes > 0) parts.push(plural(s.stashes, 'stash', 'stashes'))
  return parts.join(', ')
}
