/**
 * The checkouts a run's targets lead to, for the plugins that clean inside one:
 * `cargo`, `node` and a descriptor's `project` entries.
 *
 * A target may be in a repository, or be a folder of them, such as
 * `~/dev/repos` over `<owner>/<repo>`. Each repository found gives all its
 * worktrees, wherever they are, and each checkout is walked for the clones
 * nested in it and the folders in it that hold a `Cargo.toml`. A target that
 * leads nowhere, and a search that stopped early, is warned of.
 */

import { readdirSync, type Dirent } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

import { asAsync, type CommandRunner } from '@osdlc/command-seam'
import {
  AsyncGit,
  DEFAULT_MAX_DEPTH,
  REPOSITORY_VARS,
  checkoutRoot,
  cliBackend,
  type Worktree,
} from '@osdlc/typed-git'

import { errorText, isUnder, realOr, yieldToLimit } from './helpers.ts'
import { coveredBy, present, type Kit } from './kit.ts'
import type { Ctx } from './types.ts'

/** A checkout a run covers: a repository's primary checkout or one of its linked worktrees. */
export interface Checkout {
  path: string
  /** True for a repository's own checkout, and for one git could not tell apart from it. */
  primary: boolean
  /** Where a cargo `target/` may sit: the checkout itself, then each folder below it that holds a `Cargo.toml`. */
  projects: readonly string[]
}

/** What a search works with. */
export interface SearchEnv {
  /** Its time budget limits each walk. */
  kit: Kit
  /** The git runner worktrees are listed with; the default one when undefined. */
  git: CommandRunner | undefined
  ctx: Ctx
}

/** How long git may take to answer one question about one repository, in milliseconds, so a stuck one does not hold up the rest. */
export const GIT_LIMIT_MS = 10_000

/** The file that makes a folder a Rust project. */
const MANIFEST = 'Cargo.toml'

/** How many folders a walk reads at once: twice as fast as one by one, and few enough to stop soon after a limit. */
const READ_AT_ONCE = 64

/** What changes how git reads a pathspec. `git --literal-pathspecs commit` hands the first to its hooks. */
const PATHSPEC_VARS = [
  'GIT_LITERAL_PATHSPECS',
  'GIT_GLOB_PATHSPECS',
  'GIT_NOGLOB_PATHSPECS',
  'GIT_ICASE_PATHSPECS',
]

/**
 * Unsets what makes git act on another repository or index than the folder it
 * runs in, such as the `GIT_INDEX_FILE` a hook hands on, or read the pathspec
 * `:(literal,icase)target` as a file name: with either, git would say that
 * nothing in a folder is tracked.
 */
const OWN_REPOSITORY = Object.fromEntries(
  [...REPOSITORY_VARS, ...PATHSPEC_VARS].map((name) => [name, undefined]),
)

// One client per runner, since each asks git its version once.
const clients = new WeakMap<CommandRunner, AsyncGit>()
const defaultClient = new AsyncGit('.', { backend: cliBackend({ env: OWN_REPOSITORY }) })

/** The git client for `dir`, on the run's runner. */
export function gitAt({ git }: Pick<SearchEnv, 'git'>, dir: string): AsyncGit {
  if (git === undefined) return defaultClient.at(dir)
  const client =
    clients.get(git) ??
    new AsyncGit(dir, { backend: cliBackend({ runner: asAsync(git), env: OWN_REPOSITORY }) })
  clients.set(git, client)
  return client.at(dir)
}

/** What every git call of a hook is given. */
export const gitCall = (ctx: Pick<Ctx, 'signal'>) => ({
  signal: ctx.signal,
  timeoutMs: GIT_LIMIT_MS,
})

const listWorktrees = (env: SearchEnv, dir: string): Promise<Worktree[]> =>
  gitAt(env, dir).worktrees(gitCall(env.ctx))

const samePath = (a: string, b: string): boolean => a === b || realOr(a) === realOr(b)

/** Whether `inner` is `outer` or sits below it, by real paths. */
const holds = (outer: string, inner: string): boolean => isUnder(realOr(inner), realOr(outer))

/**
 * The folders of `checkout` that a walk covers: all of a linked worktree, but
 * of a primary checkout only the targets inside it, since a target inside a
 * repository holds only what is inside the target.
 */
export function walkedIn(
  checkout: Pick<Checkout, 'path' | 'primary'>,
  targets: readonly string[],
): string[] {
  if (!checkout.primary || targets.some((t) => holds(t, checkout.path))) return [checkout.path]
  return targets.filter((t) => holds(checkout.path, t))
}

interface Walked {
  /** The folders below the start that hold a `.git`; not entered. */
  checkouts: string[]
  /** The folders that hold a `Cargo.toml`, the start among them. */
  projects: string[]
  /** The folders at the depth limit with more folders in them, which were not entered. */
  deeper: string[]
  /** The folders that could not be read. */
  unreadable: string[]
  /** The time budget ran out. */
  late: boolean
}

/**
 * Reads the folders below `roots`, nearest first, within one time budget.
 * Links, folders whose name starts with a dot, those named in `skip` and
 * ignored ones are not entered; one that cannot be read is named.
 */
async function walk(
  { kit, ctx }: SearchEnv,
  roots: readonly string[],
  { maxDepth, skip }: { maxDepth: number; skip: readonly string[] },
): Promise<Walked> {
  const out: Walked = { checkouts: [], projects: [], deeper: [], unreadable: [], late: false }
  const ignore = ctx.ignore ?? []
  const late = kit.overBudget()
  const read = async (dir: string): Promise<Dirent[]> => {
    try {
      return await readdir(dir, { withFileTypes: true })
    } catch (err) {
      // One removed since its parent was read hides nothing.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') out.unreadable.push(dir)
      return []
    }
  }
  let level = [...roots]
  for (let depth = 0; level.length > 0; depth++) {
    const next: string[] = []
    for (let from = 0; from < level.length; from += READ_AT_ONCE) {
      ctx.signal.throwIfAborted()
      if (late()) return { ...out, late: true }
      const dirs = level.slice(from, from + READ_AT_ONCE)
      const listed = await Promise.all(dirs.map(read))
      for (const [i, dir] of dirs.entries()) {
        const entries = listed[i]!
        if (depth > 0 && entries.some((e) => e.name === '.git')) {
          out.checkouts.push(dir)
          continue
        }
        if (entries.some((e) => e.name === MANIFEST && !e.isDirectory())) out.projects.push(dir)
        const below = entries
          .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !skip.includes(e.name))
          .map((e) => join(dir, e.name))
          .filter((path) => !ignore.includes(path))
        if (depth < maxDepth) next.push(...below)
        else if (below.length > 0) out.deeper.push(dir)
      }
    }
    level = next
  }
  return out
}

/** The checkouts in a folder of checkouts, as deep as `git`'s sweep looks. */
const walkFolder = (env: SearchEnv, dir: string): Promise<Walked> =>
  walk(env, [dir], { maxDepth: DEFAULT_MAX_DEPTH, skip: ['node_modules'] })

/** The first few of `names`, and how many more there are. */
export const someOf = (names: readonly string[]): string =>
  names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '')

/** Why a walk of a folder of checkouts may have missed one; empty when it read all of it. */
const cutShort = ({ late, deeper, unreadable }: Walked): string =>
  [
    ...(late ? ['the search ran out of time'] : []),
    ...(deeper.length > 0
      ? [
          `the folders in ${someOf(deeper)}, more than ${DEFAULT_MAX_DEPTH} levels down, were not searched (name such a folder as a target, or ignore it)`,
        ]
      : []),
    ...(unreadable.length > 0 ? [`${someOf(unreadable)} could not be read`] : []),
  ].join('; ')

/** Whether `path` is a folder that can be read. */
const readable = (path: string): boolean => {
  try {
    readdirSync(path)
    return true
  } catch {
    return false
  }
}

/** Every checkout the targets lead to, and why one, or a project in one, may be missing. */
interface Search {
  checkouts: Checkout[]
  problems: string[]
}

async function search(env: SearchEnv): Promise<Search> {
  const { ctx } = env
  const ignore = ctx.ignore ?? []
  const checkouts: Checkout[] = []
  const problems: string[] = []
  const seen = new Set<string>()

  const add = (path: string, primary: boolean): void => {
    const real = realOr(path)
    if (seen.has(real) || !present(path) || coveredBy(path, ignore) !== undefined) return
    seen.add(real)
    checkouts.push({ path, primary, projects: [path] })
  }

  /**
   * Adds the worktrees of the repository the checkout `dir` is of. One git
   * does not list is added as a primary checkout, which `node` leaves alone:
   * git gives a submodule's folder in `.git/modules` in place of its checkout,
   * and may not answer at all.
   */
  const addRepository = async (dir: string): Promise<void> => {
    if (seen.has(realOr(dir)) || coveredBy(dir, ignore) !== undefined) return
    let trees: Worktree[] = []
    try {
      trees = await listWorktrees(env, dir)
    } catch (err) {
      ctx.signal.throwIfAborted()
      problems.push(
        `the worktrees of ${dir} could not be listed, so any it has elsewhere are missing: ${errorText(err)}`,
      )
    }
    const listed = trees.some((t) => samePath(t.path, dir))
    for (const [i, tree] of trees.entries()) {
      if (!tree.bare && (listed || i > 0)) add(tree.path, i === 0)
    }
    if (!listed) add(dir, true)
  }

  for (const target of ctx.targets) {
    await yieldToLimit(ctx)
    if (!readable(target)) {
      problems.push(
        `the target ${target} is not a folder that can be read; nothing in it was swept`,
      )
      continue
    }
    const root = checkoutRoot(target)
    if (root !== null) {
      await addRepository(root)
      continue
    }
    try {
      // A bare repository has no checkout of its own, but may have worktrees.
      const trees = await listWorktrees(env, target)
      for (const [i, tree] of trees.entries()) if (!tree.bare) add(tree.path, i === 0)
      continue
    } catch {
      ctx.signal.throwIfAborted()
    }
    const found = await walkFolder(env, target)
    for (const dir of found.checkouts) await addRepository(dir)
    const missed = cutShort(found)
    if (found.checkouts.length === 0) {
      // A person who gave no target did not ask for the folder they are in.
      if (!ctx.targetsGiven && missed === '') continue
      problems.push(
        `no git checkout was found under the target ${target}${missed === '' ? '' : `; ${missed}`}`,
      )
    } else if (missed !== '') {
      problems.push(`a checkout under the target ${target} may be missing: ${missed}`)
    }
  }

  // Grows as nested checkouts are found.
  for (const checkout of checkouts) {
    await yieldToLimit(ctx)
    const found = await walk(env, walkedIn(checkout, ctx.targets), {
      maxDepth: Infinity,
      skip: ['node_modules', 'target'],
    })
    checkout.projects = [
      checkout.path,
      ...found.projects.filter((dir) => !samePath(dir, checkout.path)),
    ]
    if (found.late) {
      problems.push(
        `the search of ${checkout.path} for Cargo.toml files and nested checkouts ran out of time; some may be missing`,
      )
    }
    if (found.unreadable.length > 0) {
      problems.push(
        `${someOf(found.unreadable)} could not be read, so Cargo.toml files and nested checkouts in ${checkout.path} may be missing`,
      )
    }
    for (const dir of found.checkouts) await addRepository(dir)
  }
  return { checkouts, problems }
}

/** A search, the time limit it runs under, and the kits of the plugins that have used it. */
interface Shared {
  search: Promise<Search>
  signal: AbortSignal
  usedBy: Set<Kit>
}

// One search per survey for every plugin: a survey's hooks share its targets,
// and each survey makes its own list.
const searches = new WeakMap<readonly string[], Shared>()

/**
 * The checkouts of every repository the run's targets lead to, each once, for
 * a plugin's `discover`. Bare, missing and ignored ones are left out. The first
 * plugin of a survey to ask searches, and warns of what the search could not
 * cover; the others get its answer. One that asks again gets a new search, and
 * so does one that comes after a search its plugin's time limit has stopped.
 */
export async function checkoutsOf(env: SearchEnv): Promise<Checkout[]> {
  const { targets } = env.ctx
  let shared = searches.get(targets)
  if (shared === undefined || shared.signal.aborted || shared.usedBy.has(env.kit)) {
    shared = { search: search(env), signal: env.ctx.signal, usedBy: new Set() }
    searches.set(targets, shared)
  }
  const first = shared.usedBy.size === 0
  shared.usedBy.add(env.kit)
  let found: Search
  try {
    found = await shared.search
  } catch (err) {
    // The next plugin searches itself, unless another already does.
    if (searches.get(targets) === shared) searches.delete(targets)
    throw err
  }
  if (first) for (const problem of found.problems) env.ctx.warn?.(problem)
  return found.checkouts
}

/**
 * Whether a plugin has checkouts to look in, for its `detect`: a checkout
 * `marked` holds of, among the worktrees of the repository a target is in and,
 * failing those, the checkouts nested in them. True as well for a given target
 * that is in no repository, so that `discover` searches it, or says it leads
 * nowhere; for the folder the run is in, taken because none was given, only when
 * there is something to find or say.
 */
export async function anyCheckout(
  env: SearchEnv,
  marked: (c: Checkout) => boolean,
): Promise<boolean> {
  const unmarked: string[] = []
  for (const target of env.ctx.targets) {
    let trees: Worktree[] = []
    try {
      trees = await listWorktrees(env, target)
    } catch {
      env.ctx.signal.throwIfAborted()
      if (checkoutRoot(target) === null) {
        if (env.ctx.targetsGiven) return true
        const found = await walkFolder(env, target)
        if (found.checkouts.length > 0 || cutShort(found) !== '') return true
        continue
      }
    }
    const here = trees.filter((t) => !t.bare && present(t.path))
    if (here.some((t) => marked({ path: t.path, primary: false, projects: [t.path] }))) return true
    unmarked.push(target)
  }
  if (unmarked.length === 0) return false
  const { checkouts } = await search({ ...env, ctx: { ...env.ctx, targets: unmarked } })
  return checkouts.some(marked)
}

/**
 * The checkout at `path` as git has it now, for the check right before a
 * delete, or undefined when it is gone or ignored. Only its own repository is
 * asked; the core checks that it is still inside the targets. Throws when git
 * does not answer, so that nothing is deleted on what git said before. Its
 * `projects` is the one folder whose `target/` holds `artifact`, else the checkout.
 */
export async function checkoutAt(
  env: SearchEnv,
  path: string,
  artifact: string,
): Promise<Checkout | undefined> {
  if (!present(join(path, '.git')) || coveredBy(path, env.ctx.ignore ?? []) !== undefined) {
    return undefined
  }
  let trees: Worktree[]
  try {
    trees = await listWorktrees(env, path)
  } catch (err) {
    env.ctx.signal.throwIfAborted()
    throw new Error(`git could not list the worktrees of ${path}: ${errorText(err)}`, {
      cause: err,
    })
  }
  const at = trees.findIndex((t) => samePath(t.path, path))
  const parts = relative(path, artifact).split(sep)
  const target = parts.indexOf('target')
  return {
    path,
    // As in the search: one that is not in git's list, such as a submodule, counts as primary.
    primary: at <= 0,
    projects: [target <= 0 ? path : join(path, ...parts.slice(0, target))],
  }
}
