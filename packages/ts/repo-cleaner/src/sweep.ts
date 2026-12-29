/**
 * The sweep: resolve the targets, then inventory every repository they name.
 *
 * Every row carries the commands that would act on it, and running them is
 * the caller's decision. What it writes: what `git fetch --prune` writes, when
 * it sweeps remote branches or is asked to fetch; the clone a remote URL target
 * is swept through; and the unreferenced commit of a patch check (landing.ts).
 */

import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'

import type { CommandRunner } from '@osdlc/command-seam'
import {
  checkoutRoot,
  sshAliasResolver,
  type Git,
  type GitFailure,
  type SshAliasResolver,
} from '@osdlc/typed-git'

import { ownerJudge, parseAuthors, type Owners } from './authors.ts'
import { HELD_BY_WORKTREE, gatherLocalBranches, gatherRemoteBranches } from './branches.ts'
import { discoverRepo, probedOnce, resolveRemoteDefaults, withCanonicalNames } from './discover.ts'
import { gitClient } from './git-client.ts'
import type { Annotate } from './hooks.ts'
import { defaultProcessProbe, type ProcessProbe } from './processes.ts'
import { lookupPrs, prFinder, prsFix, prsUnchecked, repositorySpelling, spelledBy } from './prs.ts'
import {
  ghClient,
  providers,
  type PrProvider,
  type ProviderChoice,
  type ProviderName,
} from './providers/index.ts'
import type { ForgeTarget, ForgeUser, ProviderStatus } from './providers/types.ts'
import { defaultCacheDir, ensureMirror } from './remote-mirror.ts'
import { addressOf } from './repository.ts'
import { sizeOf } from './size.ts'
import { resolveEntries, type Resolution } from './resolve.ts'
import { sweptWith } from './scope.ts'
import { remoteTagsReader } from './submodules.ts'
import {
  RepoCleanerError,
  judgedRemotes,
  landedFor,
  countRows,
  emptyScan,
  reclaimableOf,
  findDuplicateCheckouts,
  type Kind,
  type PRInfo,
  type RepoInfo,
  type Reclaimable,
  type RepoSweep,
  type Row,
  type Sweep,
  type SweepProgress,
  type WorktreeRow,
} from './types.ts'
import { errorText, isDir, redactUrl } from './util.ts'
import { gatherWorktrees } from './worktrees.ts'

/** Runners and the process probe: what a test or a host injects. */
export interface Runners {
  /** Defaults spawn the real `git`, `gh` and `glab`. */
  git?: CommandRunner | undefined
  gh?: CommandRunner | undefined
  glab?: CommandRunner | undefined
  /**
   * Runs `ssh -G`, which says what host an SSH alias in a remote URL stands
   * for. Default spawns the real one.
   */
  ssh?: CommandRunner | undefined
  /**
   * Answers whether a worktree lock's owner is alive and which processes work
   * inside a worktree. Defaults to {@link defaultProcessProbe}, over `ps` and
   * `lsof`.
   */
  probe?: ProcessProbe | undefined
  /**
   * Runs `du`: for `sizes`, and for each worktree `run` removes. Default
   * spawns the real one.
   */
  du?: CommandRunner | undefined
}

export interface SweepOptions extends Runners {
  /**
   * Only these kinds of row. Default: `worktree` and `branch`, and `remote`
   * with `remotes`. Naming `remote` alone judges the default remote's branches.
   */
  only?: readonly Kind[] | undefined
  /**
   * Also judge these remotes' branches: a name, `''` for the default remote,
   * `*` for every remote. Each is fetched first, and its pull requests looked
   * up.
   */
  remotes?: readonly string[] | undefined
  /** Fetch the default remote before judging local rows. Remote rows fetch their remotes anyway. */
  fetch?: boolean | undefined
  /**
   * How long one repository's fetch may take, in ms, before it is stopped and
   * the repository fails. Each `ls-remote` has the same limit. Defaults to
   * {@link DEFAULT_FETCH_TIMEOUT_MS}.
   */
  fetchTimeoutMs?: number | undefined
  /** With `remotes`: do not fetch; judge against the remote-tracking refs on disk. */
  offline?: boolean | undefined
  /**
   * Judge every row against this remote's default branch, as a fork against
   * its parent. Without it, a remote's branches are judged against its own
   * default branch, and local rows against the default remote's.
   */
  against?: string | undefined
  /**
   * Where pull requests come from, for the remote rows and for the local rows
   * (the default remote's). Default `auto`, by each remote's host; `none`
   * looks nothing up.
   */
  provider?: ProviderChoice | undefined
  /**
   * One branch only: its worktree, its local branch, and its remote branches
   * with `remotes`. `HEAD` is the branch checked out at the target. Takes at
   * most one target, no remote URL, and never the default branch.
   */
  branch?: string | undefined
  /**
   * With remote rows: show only the remote branches of the signed-in forge
   * account and `git config user.email`, as `isOwned` in authors.ts judges
   * them. Local rows, each remote's default branch, and branches whose owner
   * cannot be told are not filtered; the rest left out are counted in
   * `othersLeftOut`.
   */
  mine?: boolean | undefined
  /**
   * With remote rows: show only these people's remote branches, as `mine`
   * does for one's own. Each is a login, or an email when it holds an `@`.
   * With `mine`, theirs and one's own.
   */
  authors?: readonly string[] | undefined
  /**
   * Where the caller is standing: the base for relative targets, the target
   * when none is given, and, without `branch`, a worktree that is never
   * offered for removal. Defaults to the process's cwd.
   */
  cwd?: string | undefined
  /** Where remote URL targets' clones are kept. Defaults to {@link defaultCacheDir}. */
  cacheDir?: string | undefined
  /**
   * Read each on-disk worktree's size into `evidence.sizeBytes`, rank rows
   * largest first, and total what the `delete` and `review` rows free. Off by
   * default: it reads every file under every worktree. Not part of a plan.
   */
  sizes?: boolean | undefined
  /** How long one worktree's size may take, in ms. Defaults to {@link sizeOf}'s cap. */
  sizeTimeoutMs?: number | undefined
  /** A host's re-ranking of each repository's rows. */
  annotate?: Annotate | undefined
  /** Told before each step, and before each row of a step that walks many. For a status line. */
  onProgress?: ((progress: SweepProgress) => void) | undefined
  /** Told, mid-walk, that a target directory is enormous. Defaults to stderr. */
  onWarn?: ((message: string) => void) | undefined
  /**
   * How many levels below a directory target a checkout may sit and still be
   * found. Defaults to `DEFAULT_MAX_DEPTH`, 3.
   */
  maxDepth?: number | undefined
}

/**
 * Whether the checkout `dir` is in tracks any file under it. True as well when
 * git cannot say: then widening to that checkout reports why it cannot be
 * read, which says more than "no git checkouts under it".
 */
function tracksFilesIn(dir: string, git: Git): boolean {
  const listed = git.at(dir).try.lsFiles({ cached: true })
  return !listed.ok || listed.value.length > 0
}

/**
 * Sweep `targets`: checkouts, directories to search for checkouts, or remote
 * URLs (swept through a clone kept in `cacheDir`, remote branches only). No
 * targets means `[cwd]`, resolved the same way, except that a `cwd` where the
 * search finds no checkout, and whose checkout tracks files in it, sweeps
 * that checkout.
 *
 * Never throws for a repository it cannot read: that one comes back with
 * `error` set, because a fan-out must not end on its first bad entry. Throws a
 * {@link RepoCleanerError} for options that contradict each other, before
 * reading anything.
 */
export function sweep(targets: readonly string[], opts: SweepOptions = {}): Sweep {
  const cwd = opts.cwd ?? process.cwd()
  const { urls, ...options } = sweptWith(targets, opts)
  const branch = options.branch ?? undefined
  const owners: OwnersOption | undefined =
    options.mine === true || options.authors !== undefined
      ? {
          mine: options.mine === true,
          authors: parseAuthors(options.authors ?? []),
          users: new Map(),
          said: new Set(),
        }
      : undefined

  const failed: RepoSweep[] = []
  let entries: string[] = targets.length > 0 ? [...targets] : [cwd]
  if (urls) {
    const cache = opts.cacheDir ?? defaultCacheDir()
    entries = []
    for (const url of targets) {
      try {
        entries.push(ensureMirror(url, cache, { git: opts.git }))
      } catch (err) {
        failed.push(errorSweep(redactUrl(url), err))
      }
    }
  }
  const resolveOpts = {
    git: gitClient(cwd, opts.git),
    baseDir: cwd,
    ...(opts.onWarn === undefined ? {} : { onWarn: opts.onWarn }),
    ...(opts.maxDepth === undefined ? {} : { maxDepth: opts.maxDepth }),
  }
  let resolution: Resolution =
    entries.length === 0
      ? { repos: [], unresolved: [], scan: emptyScan() }
      : resolveEntries(entries, resolveOpts)
  // With no target, a directory the checkout around it tracks files in means
  // that checkout, as it does for git itself. The search comes first, and a
  // directory the checkout tracks nothing in is not part of it: a home
  // directory kept in git does not track ~/Developer, so a search there that
  // finds nothing is reported as it is. So is a search that found checkouts
  // it could not read.
  const around =
    targets.length === 0 && resolution.repos.length === 0 && resolution.scan.checkoutsFound === 0
      ? checkoutRoot(cwd)
      : null
  if (around !== null && around !== resolve(cwd) && tracksFilesIn(cwd, resolveOpts.git)) {
    resolution = resolveEntries([around], resolveOpts)
  }
  if (branch !== undefined && resolution.repos.length > 1) {
    throw new RepoCleanerError(
      'conflict',
      `--branch sweeps one repository; ${resolution.repos.length} found under ${entries[0]}`,
    )
  }
  const of = resolution.repos.length
  // One set of providers for the whole sweep, so each host's CLI is probed
  // once, not once per checkout.
  const asked = probedOnce(providers({ gh: ghClient(cwd, opts.gh), glab: opts.glab }))
  const shared: SweepShared = {
    checkouts: of,
    names: new Map(),
    resolveAlias: sshAliasResolver(opts.ssh),
    judgedIn: new Map(),
    submoduleTags: new Map(),
    once: !options.offline,
  }
  const repos = [
    ...failed,
    // In path order, so the first checkout of a repository judges its remote branches.
    ...resolution.repos.map((root, i) => {
      const swept = sweepRepo(root, {
        ...opts,
        only: options.only,
        remotes: options.remotes,
        against: options.against ?? undefined,
        provider: options.provider,
        fetch: options.offline ? [] : options.fetch ? 'local' : 'scope',
        branch,
        cwd,
        providers: asked,
        owners,
        position: { index: i + 1, of },
        shared,
      })
      // A checkout that failed judged nothing: the next one judges its remotes.
      if (swept.error === null && swept.repo != null) {
        for (const r of judgedRemotes(swept.repo)) {
          const key = addressOf(r)
          if (key !== null && !shared.judgedIn.has(key)) {
            shared.judgedIn.set(key, { root: swept.repo.root, remote: r.name })
          }
        }
      }
      return swept
    }),
  ]
  return {
    repos,
    unresolved: resolution.unresolved,
    scan: resolution.scan,
    duplicates: findDuplicateCheckouts(repos.map(({ repo }) => repo)),
    counts: countRows(repos.flatMap((s) => s.rows)),
    reclaimableBytes: opts.sizes === true ? sumReclaimable(repos) : null,
    ...(owners === undefined
      ? {}
      : { othersLeftOut: repos.reduce((n, r) => n + (r.othersLeftOut ?? 0), 0) }),
    options,
  }
}

/**
 * The repository's note about its pull request lookup, or null when the
 * provider answered or nothing hangs on it. A failed or an incomplete listing
 * is always noted, with its reason; a CLI that is missing or signed out only
 * when a remote branch could be deleted on its account, which then needs
 * confirm-open-pr. Local rows alone have that said once for the whole sweep.
 */
function providerNote(
  status: ProviderStatus | null,
  kinds: ReadonlySet<Kind>,
  choice: ProviderChoice,
): string | null {
  const unchecked = status === null ? null : prsUnchecked(status)
  if (status === null || unchecked === null) return null
  // A local remote names no forge, and `auto` asks GitHub for any host that
  // is not GitLab's, so a host that is not a forge lands here too. github.com
  // is a forge: there the cause is access, not the provider.
  const hint =
    status.host === null ||
    (choice === 'auto' && status.name === 'github' && status.host !== 'github.com')
      ? ` Pass \`--provider none\` if this remote has no ${status.noun}s.`
      : ''
  if (unchecked.kind === 'list-failed') {
    return `Listing ${status.noun}s with \`${status.listing}\` failed (${status.listError}); judged on git evidence alone.${hint}`
  }
  if (unchecked.kind === 'incomplete' && !kinds.has('remote')) {
    return `The ${status.noun} listing from \`${status.listing}\` is incomplete (${status.incomplete}), so a local branch or worktree with no ${status.noun} found may still have an open one.${hint}`
  }
  // The rest matters only to a remote branch: the local rows' own notes say a
  // lookup was not made.
  if (!kinds.has('remote')) return null
  if (unchecked.kind === 'incomplete') {
    return `The ${status.noun} listing from \`${status.listing}\` is incomplete (${status.incomplete}), so a remote branch with no ${status.noun} found needs confirm-open-pr to delete.${hint}`
  }
  const fix = prsFix(unchecked.kind, status.tool).replace(/^./, (c) => c.toUpperCase())
  return `Could not check for open ${status.noun}s: ${unchecked.why}, so deleting a remote branch needs confirm-open-pr. ${fix}, or pass \`--allow confirm-open-pr\` once you have checked.${hint}`
}

/**
 * Each worktree whose directory exists (by `isDir`, so one that lost its `.git`
 * too) gets its size in its evidence; null when `du` could not say. A gone
 * worktree has none.
 */
function readSizes(
  rows: readonly WorktreeRow[],
  opts: Pick<RepoSweepOptions, 'du' | 'sizeTimeoutMs'>,
  tick: (done: number, total: number) => void,
): void {
  const onDisk = rows.filter((row) => isDir(row.evidence.path))
  for (const [i, row] of onDisk.entries()) {
    tick(i, onDisk.length)
    row.evidence.sizeBytes = sizeOf(row.evidence.path, {
      du: opts.du,
      timeoutMs: opts.sizeTimeoutMs,
    })
  }
}

/** The repositories' `reclaimableBytes` added up; an unreadable one counts for nothing. */
function sumReclaimable(repos: readonly RepoSweep[]): Reclaimable {
  const total: Reclaimable = { delete: 0, review: 0, unsized: 0 }
  for (const repo of repos) {
    total.delete += repo.reclaimableBytes?.delete ?? 0
    total.review += repo.reclaimableBytes?.review ?? 0
    total.unsized += repo.reclaimableBytes?.unsized ?? 0
  }
  return total
}

function errorSweep(path: string, err: unknown): RepoSweep {
  return {
    path,
    repo: null,
    rows: [],
    counts: countRows([]),
    reclaimableBytes: null,
    notes: [],
    error: err instanceof Error ? err.message : String(err),
  }
}

/** What one sweep's repositories share. */
interface SweepShared {
  /** How many checkouts the sweep reads. */
  checkouts: number
  /** The provider's answers by address; see {@link withCanonicalNames}. */
  names: Map<string, ForgeTarget | null>
  resolveAlias: SshAliasResolver
  /** The checkout and remote judging each remote repository's branches, by {@link addressOf}. */
  judgedIn: Map<string, { root: string; remote: string }>
  /** The tags of each submodule remote asked so far, by its address. */
  submoduleTags: Map<string, ReadonlySet<string>>
  /**
   * Judge each remote repository once. Not offline: there each remote's
   * branches are read from its own tracking refs, and another's can be missing
   * or older.
   */
  once: boolean
}

/** Whose remote branches to keep. */
interface OwnersOption {
  mine: boolean
  authors: Owners
  /** The signed-in account by provider and host, looked up once for every repository swept. */
  users: Map<string, ForgeUser | null>
  /** The notes already given this sweep (`said` in authors.ts), shared by every repository. */
  said: Set<string>
}

/** What {@link sweepRepo} takes: a sweep's options, already resolved. */
interface RepoSweepOptions extends Runners {
  only: readonly Kind[]
  /** As {@link SweepOptions.remotes}; a plan's re-check passes the names it resolved. */
  remotes: readonly string[]
  against?: string | undefined
  provider: ProviderChoice
  sizes?: boolean | undefined
  sizeTimeoutMs?: number | undefined
  /**
   * What to fetch first. `scope`: every remote whose branches are judged, and
   * the `against` remote with them. `local`: those, and the default remote.
   * A list: exactly those remotes, as a plan's re-check does. `[]`: nothing.
   */
  fetch: 'scope' | 'local' | readonly string[]
  /** As {@link SweepOptions.fetchTimeoutMs}. */
  fetchTimeoutMs?: number | undefined
  /**
   * Read remote tips with `ls-remote` even without a fetch: `clean`'s
   * re-check, which must not delete on the strength of a stale tracking ref.
   * Without a fetch, a failed `ls-remote` then fails the repository rather
   * than fall back to those refs.
   */
  liveRemoteTips?: boolean | undefined
  branch?: string | undefined
  /** The providers to ask, shared across a sweep's repositories. Defaults to new ones. */
  providers?: Record<ProviderName, PrProvider> | undefined
  /** Keep only these owners' remote branches; every remote branch when absent. */
  owners?: OwnersOption | undefined
  /** Only the worktree at this path; for {@link inspectWorktree}. */
  worktree?: string | undefined
  cwd: string
  annotate?: Annotate | undefined
  onProgress?: ((progress: SweepProgress) => void) | undefined
  position?: { index: number; of: number } | undefined
  /**
   * Set by {@link sweep}: with remote rows, ask each remote's canonical name,
   * and leave a remote repository another remote already judges to that one.
   */
  shared?: SweepShared | undefined
}

/**
 * Inventory one repository, annotated and with freed branches held, as
 * {@link sweep} does for each. The engine `check` and `run` re-sweep with.
 * Never throws for a repository it cannot read; throws a `conflict` for a
 * `branch` that is the default branch.
 *
 * A failed fetch fails the repository, and so does one that runs past
 * `fetchTimeoutMs`; `ls-remote` has the same limit. No git call here may
 * prompt (see `noPromptEnv`): a credential git cannot get without asking
 * fails at once. A lookup that only adds evidence does
 * not: a remote whose branches `ls-remote` cannot list is read from the
 * remote-tracking refs the fetch just wrote, and a provider whose listing
 * fails leaves no pull request evidence. Each is a sentence in `notes`, and
 * every row is judged on the evidence that is left.
 */
export function sweepRepo(path: string, opts: RepoSweepOptions): RepoSweep {
  const kinds = new Set<Kind>(opts.only)
  const git = gitClient(path, opts.git)
  const gh = ghClient(path, opts.gh)
  const known = opts.providers ?? providers({ gh, glab: opts.glab })
  const only = opts.branch
  const at = opts.position ?? { index: 1, of: 1 }
  const report = (
    step: SweepProgress['step'],
    done?: number,
    total?: number,
    tool?: string,
  ): void =>
    opts.onProgress?.({
      repo: path,
      ...at,
      step,
      ...(done === undefined || total === undefined ? {} : { done, total }),
      ...(tool === undefined ? {} : { tool }),
    })
  const ticker =
    (step: SweepProgress['step']) =>
    (done: number, total: number): void =>
      report(step, done, total)

  report('discover')
  let repo
  try {
    repo = discoverRepo(path, {
      remotes: opts.remotes,
      against: opts.against ?? null,
      // A plan's fetched remotes, so its re-check finds a worktree's work where the sweep did.
      alsoRead: Array.isArray(opts.fetch) ? opts.fetch : [],
      allowProvider: opts.provider !== 'none',
      provider: opts.provider,
      git,
      gh,
      providers: known,
    })
  } catch (err) {
    // A `DiscoveryFailed`, or anything else that kept the repository from being read.
    return errorSweep(path, err)
  }

  if (only === repo.mainBranch) {
    throw new RepoCleanerError(
      'conflict',
      `--branch ${only} is the default branch, which is never a candidate for deletion`,
    )
  }
  // A branch sweep judges the worktree on its own evidence, wherever the caller stands.
  const cwd = only === undefined ? opts.cwd : repo.root

  let toFetch = fetchSet(repo, opts.fetch)
  // Remotes whose repository another remote judges, in an earlier checkout of
  // this sweep or earlier in this one: their branches are listed and counted
  // there only.
  const elsewhere = new Map<string, { root: string; remote: string }>()
  const unanswered: string[] = []
  if (opts.shared !== undefined && kinds.has('remote')) {
    const { shared } = opts
    // Canonical names are asked only for remote rows, and only where there is
    // something to match: another checkout, or another remote judged or
    // fetched here, whose branches `clean` must know apart from the judged ones.
    const inUse = new Set([...judgedRemotes(repo).map((r) => r.name), ...toFetch])
    if (shared.checkouts > 1 || inUse.size > 1) {
      const named = withCanonicalNames(repo, known, {
        ask: shared.checkouts > 1 ? new Set(repo.remotes.map((r) => r.name)) : inUse,
        names: shared.names,
        choice: opts.provider,
        git,
        resolveAlias: shared.resolveAlias,
      })
      repo = named.info
      unanswered.push(...named.unanswered)
    }
    const here = new Map<string, string>()
    for (const r of shared.once ? judgedRemotes(repo) : []) {
      const key = addressOf(r)
      if (key === null) continue
      const first = shared.judgedIn.get(key)
      const mine = here.get(key)
      if (first !== undefined) elsewhere.set(r.name, first)
      else if (mine !== undefined) elsewhere.set(r.name, { root: repo.root, remote: mine })
      else here.set(key, r.name)
    }
  }
  if (elsewhere.size > 0) {
    const { remote, against } = repo
    // Local rows read every remote as they would have without this: a worktree's
    // work can be on any of them. Without local rows, only what the remotes
    // still judged here need is read and fetched, so a checkout left with none
    // needs no `against` remote it never fetched.
    const local = kinds.has('worktree') || kinds.has('branch')
    const left = judgedRemotes(repo).some((r) => !elsewhere.has(r.name))
    const needed = (name: string): boolean =>
      local || (name === against ? left : !elsewhere.has(name))
    toFetch = toFetch.filter(needed)
    repo = {
      ...repo,
      remotes: repo.remotes
        .filter((r) => needed(r.name) || r.name === remote)
        .map((r) =>
          elsewhere.has(r.name)
            ? { ...r, judged: false, provider: r.name === remote ? r.provider : null }
            : r,
        ),
    }
  }
  const timeoutMs = opts.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS
  if (toFetch.length > 0) {
    report('fetch')
    // Several remotes in one `git fetch --multiple`, fetched at once, so one
    // `timeoutMs` bounds them together rather than each remote.
    const flags = {
      prune: true,
      quiet: true,
      noWriteFetchHead: true,
      timeoutMs,
      // git goes on into the submodules of the main checkout, whose commits no
      // row is judged by, and fails when it cannot read one.
      config: [['fetch.recurseSubmodules', 'false'] as const],
    }
    const at = git.at(repo.root)
    const fetched =
      toFetch.length === 1
        ? at.try.fetch(toFetch[0]!, undefined, flags)
        : at.try.fetchMany(toFetch, { ...flags, jobs: Math.min(toFetch.length, FETCH_JOBS) })
    // Unlike the lookups below, a failed fetch fails the repository: every
    // row, local ones included, would be judged against a default branch
    // older than the one asked for. Git names the remote that failed.
    if (!fetched.ok) {
      return {
        ...errorSweep(path, new Error(fetchFailure(toFetch, fetched.error, timeoutMs))),
        repo,
      }
    }
  }
  repo = {
    ...repo,
    fetchedRemotes: toFetch,
  }
  try {
    repo = resolveRemoteDefaults(repo, git)
  } catch (err) {
    return { ...errorSweep(path, err), repo }
  }
  if (only !== undefined && repo.remotes.some((r) => r.defaultBranch === only)) {
    throw new RepoCleanerError(
      'conflict',
      `--branch ${only} is a remote's default branch, which is never a candidate for deletion`,
    )
  }

  const notes: string[] = []
  for (const [name, first] of elsewhere) {
    notes.push(
      first.root === repo.root
        ? `Remote branches of \`${name}\` are judged as \`${first.remote}\`'s: both name the same repository.`
        : `Remote branches of \`${name}\` are judged in ${first.root}, a checkout of the same repository.`,
    )
  }
  for (const slug of unanswered) {
    notes.push(
      `The provider did not give the current name of ${slug}, so its checkouts are matched by the name in the remote URL.`,
    )
  }
  if (
    repo.remote === null &&
    repo.against === null &&
    (kinds.has('worktree') || kinds.has('branch')) &&
    repo.allRemotes.length > 0
  ) {
    notes.push(
      `No default remote (no origin, and the default branch tracks none), so local rows are judged against the local \`${repo.mainBranch}\`; pass \`--against <remote>\` to judge them against a remote.`,
    )
  }
  try {
    // One lookup per remote: the default remote's answer serves both its
    // own branches and the local rows. A repository with no default remote
    // keys its local rows' lookup by ''.
    const root = repo.root
    // The default remote's pull requests are for the local rows: with none in
    // scope, it is asked only when it is judged itself.
    const local = kinds.has('worktree') || kinds.has('branch')
    const statuses = new Map<string, ProviderStatus | null>(
      local ? [[repo.remote ?? '', repo.provider]] : [],
    )
    for (const r of judgedRemotes(repo)) if (!statuses.has(r.name)) statuses.set(r.name, r.provider)
    let asked = known
    const answered = new Map<string, { prs: Map<string, PRInfo>; status: ProviderStatus | null }>()
    if ([...statuses.values()].some((s) => s?.authenticated === true)) {
      const spelling = repositorySpelling(
        repo.remotes,
        opts.shared?.resolveAlias ?? sshAliasResolver(opts.ssh),
      )
      repo = {
        ...repo,
        remotes: repo.remotes.map((r) =>
          r.repository == null ? r : { ...r, repository: spelling(r.repository) },
        ),
      }
      asked = {
        github: spelledBy(known.github, spelling),
        gitlab: spelledBy(known.gitlab, spelling),
      }
    }
    for (const [name, status] of statuses) {
      if (status === null) {
        answered.set(name, { prs: new Map(), status })
        continue
      }
      if (status.authenticated) report('prs', undefined, undefined, status.tool)
      const landsOn = landedFor(
        repo,
        repo.remotes.find((r) => r.name === name),
      ).remote
      const looked = lookupPrs(
        { root, provider: status },
        asked[status.name],
        only,
        repo.remotes.find((r) => r.name === landsOn)?.repository,
      )
      const after: ProviderStatus =
        looked.error !== null
          ? { ...status, listError: looked.error }
          : looked.incomplete !== null
            ? { ...status, incomplete: looked.incomplete }
            : status
      answered.set(name, { prs: looked.prs, status: after })
      // With no default remote, the local rows' lookup has no remote branch to
      // gate: only a listing that failed or left some out is worth a note, and
      // not even that with no remote at all, where it could not have answered.
      const note =
        name === '' && repo.allRemotes.length === 0
          ? null
          : providerNote(after, name === '' ? new Set<Kind>() : kinds, opts.provider)
      if (note !== null) notes.push(statuses.size > 1 ? `${name}: ${note}` : note)
    }
    const localAnswer = answered.get(repo.remote ?? '')
    const localStatus = localAnswer?.status ?? null
    const prs = prFinder({
      prs: localAnswer?.prs ?? new Map<string, PRInfo>(),
      at: { root, provider: localStatus },
      provider: localStatus === null ? undefined : asked[localStatus.name],
      narrowed: only,
      landsIn: repo.remotes.find((r) => r.name === landedFor(repo!).remote)?.repository,
      remote: repo.remote,
      defaultBranch: repo.mainBranch,
      against: landedFor(repo),
      git: git.at(root),
    })
    repo = {
      ...repo,
      provider: localStatus ?? repo.provider,
      remotes: repo.remotes.map((r) => ({
        ...r,
        provider: answered.get(r.name)?.status ?? r.provider,
      })),
    }
    const rows: Row[] = []

    // Worktrees are gathered whenever local branches are, even if they are not
    // reported: a branch checked out in one must not be judged on its own.
    let worktreeRows: WorktreeRow[] = []
    let worktreeBranches = new Set<string>()
    if (kinds.has('worktree') || kinds.has('branch')) {
      ;[worktreeRows, worktreeBranches] = gatherWorktrees(
        repo,
        kinds.has('worktree') ? prs : prs.namesOnly(),
        cwd,
        git,
        { branch: only, path: opts.worktree },
        opts.probe ?? defaultProcessProbe(),
        toFetch.length === 0
          ? undefined
          : remoteTagsReader(opts.shared?.submoduleTags ?? new Map(), timeoutMs),
        ticker('worktree'),
      )
    }
    if (kinds.has('worktree')) {
      if (opts.sizes === true) readSizes(worktreeRows, opts, ticker('size'))
      rows.push(...worktreeRows)
    }

    let localBranchNames = new Set<string>()
    if (kinds.has('branch') || kinds.has('remote')) {
      // A branch whose worktree goes in the same run is judged on its own:
      // a run removes worktrees before it deletes branches.
      const freed = new Map<string, string>()
      if (kinds.has('worktree')) {
        for (const row of worktreeRows) {
          const branch = row.evidence.branch
          if (freesBranch(row, only !== undefined) && branch !== null) freed.set(branch, row.name)
        }
      }
      const pinned = new Set([...worktreeBranches].filter((name) => !freed.has(name)))
      const localRows = gatherLocalBranches(
        repo,
        kinds.has('branch') ? prs : prs.namesOnly(),
        pinned,
        git,
        only,
        ticker('branch'),
      )
      // A run drops a freed branch unless it also removes the worktree.
      for (const row of localRows) {
        const worktree = freed.get(row.name)
        if (worktree !== undefined) row.evidence.worktree = worktree
      }
      localBranchNames = new Set(localRows.map((row) => row.name))
      if (kinds.has('branch')) rows.push(...localRows)
    }
    notes.push(...prs.notes())

    // Whose remote branches to keep, judged before they are classified.
    const owners = opts.owners
    const judge =
      owners === undefined || !kinds.has('remote')
        ? undefined
        : ownerJudge(
            repo,
            {
              mine: owners.mine,
              authors: owners.authors,
              said: owners.said,
              user: (remote) => {
                const status = remote.provider!
                const key = `${status.name}\0${status.host ?? ''}`
                if (!owners.users.has(key)) {
                  owners.users.set(key, known[status.name].whoami?.(root, status) ?? null)
                }
                return owners.users.get(key)!
              },
            },
            git,
          )
    if (kinds.has('remote')) {
      for (const remote of judgedRemotes(repo)) {
        const gathered = gatherRemoteBranches(
          repo,
          remote,
          answered.get(remote.name)!.prs,
          localBranchNames,
          git,
          {
            live: toFetch.includes(remote.name) || opts.liveRemoteTips === true,
            strict: opts.liveRemoteTips === true && !toFetch.includes(remote.name),
            only,
            timeoutMs,
            tick: ticker('remote'),
            owned: judge === undefined ? undefined : (tips) => judge.judge(remote, tips),
          },
        )
        rows.push(...gathered.rows)
        if (gathered.note !== null) notes.push(gathered.note)
      }
    }

    const annotated =
      opts.annotate === undefined
        ? rows
        : holdFreedBranches(opts.annotate(repo, rows).map(blockedHasNoAction), only !== undefined)
    const judged = judge?.result()
    if (judged !== undefined) notes.push(...judged.notes)
    return {
      path,
      repo,
      rows: annotated,
      counts: countRows(annotated),
      reclaimableBytes: opts.sizes === true ? reclaimableOf(annotated) : null,
      notes,
      ...(judged === undefined ? {} : { othersLeftOut: judged.leftOut }),
      error: null,
    }
  } catch (err) {
    if (err instanceof RepoCleanerError) throw err
    return { ...errorSweep(path, err), repo, notes }
  }
}

/**
 * Whether worktree row `row` frees its branch to be judged on its own. A full
 * sweep frees it only for a worktree judged `delete`; a branch sweep, where the
 * caller named the branch, for any worktree that can be removed.
 */
function freesBranch(row: Row, branchScoped: boolean): boolean {
  return row.action !== null && (branchScoped || row.verdict === 'delete')
}

/** A row a host marked `blocked` can never be deleted: it keeps no action and no command. */
function blockedHasNoAction(row: Row): Row {
  return row.verdict === 'blocked' && row.action !== null
    ? { ...row, action: null, commands: [] }
    : row
}

/**
 * Keep again each branch the sweep freed for its worktree's removal when that
 * worktree no longer frees it: a host's `annotate` held it back, demoted it,
 * or dropped its row. Running it twice changes nothing.
 */
export function holdFreedBranches(rows: Row[], branchScoped: boolean): Row[] {
  const going = new Set(
    rows.filter((r) => r.kind === 'worktree' && freesBranch(r, branchScoped)).map((r) => r.name),
  )
  return rows.map((row) => {
    if (row.kind !== 'branch' || row.evidence.worktree === undefined) return row
    if (going.has(row.evidence.worktree)) return row
    const { worktree: _, ...evidence } = row.evidence
    return {
      ...row,
      verdict: 'keep',
      action: null,
      why: HELD_BY_WORKTREE,
      evidence,
      commands: [],
      notes: [],
      risks: [],
    }
  })
}

/**
 * The worktree at `path`, judged as a sweep judges it: its verdict, risks,
 * blockers and evidence, submodules included. Reads git and the process
 * table; asks no provider.
 *
 * The main checkout is a worktree too: it comes back as its `keep` row
 * ("primary worktree").
 *
 * @throws RepoCleanerError (`not-found`) when `path` is not a worktree of a
 *   repository git can read.
 */
export function inspectWorktree(
  path: string,
  opts: Runners & { cwd?: string | undefined; annotate?: Annotate | undefined } = {},
): WorktreeRow {
  const cwd = opts.cwd ?? process.cwd()
  const abs = isAbsolute(path) ? path : resolve(cwd, path)
  const there = existsSync(abs)
  const real = there ? realpathSync(abs) : resolve(abs)
  // From the worktree itself when it is there; a gone one is read from the
  // repository the caller stands in. The sweep finds the main checkout.
  const swept = sweepRepo(there ? real : cwd, {
    ...opts,
    only: ['worktree'],
    remotes: [],
    provider: 'none',
    fetch: [],
    cwd,
    worktree: real,
  })
  if (swept.error !== null) throw new RepoCleanerError('not-found', swept.error)
  const row = swept.rows.find((r): r is WorktreeRow => r.kind === 'worktree')
  if (row === undefined) {
    throw new RepoCleanerError(
      'not-found',
      `${path} is not a worktree of ${swept.repo?.root ?? cwd}`,
    )
  }
  return row
}

/** The most remotes one repository fetches at once. */
const FETCH_JOBS = 8

/** How long one repository's fetch may take by default: three minutes. */
export const DEFAULT_FETCH_TIMEOUT_MS = 180_000

/**
 * The `GitFailure` kinds a failed fetch names in a word, and how to find the
 * line of git's output that says why. typed-git's `tls` is not here: there
 * the host was reached.
 */
const FETCH_CAUSES: Partial<Record<GitFailure['kind'], { word: string; line: RegExp }>> = {
  'not-authenticated': {
    word: 'auth',
    line: /Authentication failed|Permission denied|could not read (Username|Password)|returned error: 40[13]/i,
  },
  'remote-unreachable': {
    word: 'network',
    line: /Could not resolve host|unable to access|Connection (refused|timed out|reset)|Network is unreachable|Could not read from remote repository/i,
  },
}

/**
 * A failed fetch as one sentence: the remotes, the cause in a word when it is
 * `timeout`, `auth` or `network`, and git's own account. For `auth` and
 * `network` that is the first line of git's output that says why (ssh's
 * `Permission denied (publickey)` comes before git's own `fatal:` line), which
 * says more than the kind's message: which URL, and that git could not ask
 * rather than was refused.
 */
function fetchFailure(remotes: readonly string[], error: GitFailure, timeoutMs: number): string {
  const what = `fetch of ${remotes.join(', ')} failed`
  if (error.kind === 'timeout') {
    return `${what} (timeout): no answer in ${timeoutMs / 1000}s, so it was stopped; a credential helper may be waiting on a prompt, or the fetch needs a longer time limit.`
  }
  const cause = FETCH_CAUSES[error.kind]
  if (cause === undefined) return `${what}: ${errorText(error)}`
  const said = (error.detail ?? '')
    .split('\n')
    .find((l) => cause.line.test(l))
    ?.replace(/^(fatal|error): /, '')
    .trim()
  return `${what} (${cause.word}): ${redactUrl(said || errorText(error))}`
}

/** The remotes `fetch` names for `repo`; see {@link RepoSweepOptions.fetch}. */
function fetchSet(repo: RepoInfo, fetch: RepoSweepOptions['fetch']): string[] {
  if (Array.isArray(fetch)) return [...fetch]
  const names = judgedRemotes(repo).map((r) => r.name)
  if (fetch === 'local' && repo.remote !== null) names.unshift(repo.remote)
  if ((names.length > 0 || fetch === 'local') && repo.against !== null) names.push(repo.against)
  return [...new Set(names)]
}
