/**
 * Bringing one PR up to date, and a run of them.
 *
 * Two facts about updating many PRs at once decide the design.
 *
 * One worktree, reused. A checkout of a monorepo is expensive, and one per PR
 * is too slow at fifty PRs. So the run creates one temporary worktree and
 * resets it between PRs. Nothing here touches the user's checkout. The run
 * works on one scratch branch, moved with `checkout -B`, never on the PR's own
 * branch. This matters because a PR's branch may be checked out in someone's
 * worktree, and git refuses to check out the same branch twice. Working on a
 * scratch branch and pushing `HEAD:<head>` avoids that problem.
 *
 * One stuck PR must not end the run. Every failure is a recorded outcome,
 * never a throw: a conflict nothing claims, a rebuild verb that fails, a push
 * rejected by a concurrent update. The run continues, and the report says
 * what happened to each PR. Stopping at the first hard PR would leave the
 * other forty-nine not updated.
 *
 * Rebase, then merge, then repair. A rebase replays every commit, so it can
 * stop once per commit. The fixed resolvers (rerere, lockfile, resolvers,
 * generators) run at every stop; rerere only with `apply`, and only in a
 * repository whose `rr-cache/` pr-update owns, a managed clone
 * (`UpdateSettings.rerere`, `integrationEnv`). A stop they cannot clear aborts
 * the rebase, and the PR is retried as a merge, which meets the same conflict
 * once. Only then is `repair` called, so an agent is never asked to fix twenty
 * versions of one conflict. The outcome records the change of strategy, so a
 * reader does not mistake the push for a rebase. Which resolutions a run may
 * replay, and when the cache is emptied: `./rerere.ts`.
 *
 * With `on_rebase_conflict: repair`, a repository that refuses merges repairs
 * each stop instead, up to a cap, and never falls back to a merge. With
 * `handoff`, one repair finishes the rebase itself (`./handoff.ts`).
 *
 * The caller decides the order. A stack must be updated parent first, because
 * updating a child before its parent is work that has to be redone as soon as
 * the parent moves.
 *
 * Nothing is pushed, kept or recorded without `apply`. A dry run runs the same
 * code, with its worktree, scratch branch, commits, resolvers and verify, and
 * pushes nothing. It calls no repair and does not use rerere, so it can report a
 * conflict an `apply` run would clear.
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import {
  absolutePathEntries,
  firstLine,
  forwardedSignal,
  isCommandFailed,
  stderrOrError,
  type AsyncCommandRunner,
  type CommandRunner,
} from '@osdlc/command-seam'
import {
  AsyncGit,
  CommandFailed,
  type Git,
  REPOSITORY_VARS,
  cliBackend,
  gitConfigEnv,
  withoutRepositoryVars,
  type PushRefResult,
  type PushRejection,
  type PushReport,
  type UnmergedEntry,
} from '@osdlc/typed-git'

import { NO_MAINTENANCE } from '../clone-maintenance.ts'
import { NothingDetectedError } from '../detect.ts'
import { FOLDER_MODE } from '../folders.ts'
import {
  RUN_NAME,
  WORK_BRANCH,
  holdRunTree,
  isRunning,
  isScratchBranch,
  letGoRunTree,
  runAlive,
} from '../run-trees.ts'
import { trackingRef } from '../tracking-ref.ts'
import { keepWorktree, type KeptPlace } from './kept.ts'
import { PRUNE_ALL, removeWorktree, type WorktreeRecords } from './registrations.ts'
import { checkHandoff, planHandoff } from './handoff.ts'
import { takeRerere, type RerereCache } from './rerere.ts'
import type {
  ConfirmPush,
  BranchLease,
  Generator,
  PushPreview,
  Repair,
  RepairKind,
  RepairRequest,
  RepairResult,
  RepairSessionMode,
  RunVerb,
} from '../ports.ts'
import {
  generatorNames,
  planPaths,
  rebuildVerbs,
  unclaimed,
  type PathPlan,
  type RegenerateRule,
} from './resolvers.ts'

export type { RunVerb } from '../ports.ts'

export { WORK_BRANCH }

/**
 * The scratch branch checked out in `worktree`. One per worktree, named for its
 * directory (`<pid>.<time>`, unique to a run), because two runs in one
 * repository at once, such as a host updating several PRs in parallel, cannot
 * both hold one branch name.
 */
export function scratchBranch(worktree: string): string {
  return `${WORK_BRANCH}-${basename(worktree)}`
}

/** What the executor needs to know about one PR. Gathered by the survey. */
export interface UpdateTarget {
  /** `owner/name`. */
  repo: string
  number: number
  head: string
  base: string
  /**
   * The head sha seen when the run started. A rebase force-push is pinned to
   * it, so if someone pushes to the PR during the run, the force-push is
   * rejected instead of overwriting their work.
   */
  headOid: string | null
  /** The base sha seen when the run started. Part of the failed-attempt key. */
  baseOid: string | null
  strategy: 'rebase' | 'merge'
  /**
   * Set on a stacked PR that a restack run updates after its parent: the
   * parent's number. Such a target waits for its parent's outcome.
   */
  stackParent?: number | undefined
  /**
   * Set when the parent moved earlier in this run. The base is integrated
   * from `oid`, the parent's new head, not from `<remote>/<base>`, which a
   * rehearsal never moves. A rebase replays only the commits after
   * `upstream`, the parent's head before the run, so the parent's old
   * commits are left behind rather than replayed onto its new ones.
   */
  onto?: { parent: number; oid: string; upstream: string | null } | undefined
}

/** The ref a target's base is integrated from. */
function baseRef(target: UpdateTarget, remote: string): string {
  return target.onto?.oid ?? trackingRef(remote, target.base)
}

/** {@link baseRef} as messages and a repair's request name it: `<remote>/<base>`, or the sha. */
function baseLabel(target: UpdateTarget, remote: string): string {
  return target.onto?.oid ?? `${remote}/${target.base}`
}

export interface UpdateSettings {
  remote: string
  resolvers: readonly RegenerateRule[]
  lockfileInstall: string | null
  /**
   * Shell verbs that must pass before a push; empty means push unverified. A function resolves
   * them from the PR's own update worktree, after checkout, and a throw fails that PR, not the run.
   */
  verifyVerbs: readonly string[] | ((worktree: string, pr: number) => Promise<readonly string[]>)
  generators?: readonly Generator[] | undefined
  repair?: Repair | undefined
  /** The kinds `repair` is called for. */
  repairOn?: readonly RepairKind[] | undefined
  /** Asked before each rebase force-push. False leaves the branch alone. */
  confirmPush?: ConfirmPush | undefined
  /** Taken around each PR's update when `apply` is set. See `Ports.lease`. */
  lease?: BranchLease | undefined
  /**
   * What a rebase does when the fixed resolvers cannot clear a stop: `merge`
   * (the default) retries the PR as a merge, `fail` reports it, and `repair`
   * calls `repair` at up to `maxRebaseStops` stops, then reports it.
   * `handoff` calls it once, to finish the rebase itself.
   */
  onRebaseConflict?: 'merge' | 'fail' | 'repair' | 'handoff' | undefined
  /** With `onRebaseConflict` `repair` or `handoff`, how many stops one rebase may repair. Absent means 3. */
  maxRebaseStops?: number | undefined
  /** With `onRebaseConflict: 'repair'`, whether a PR's stops share one session. Absent means `new`. */
  repairSession?: 'new' | 'resume' | undefined
  /** `pr_update.submodules`; see `submodules` in config.ts. Absent means `auto`. */
  submodules?: 'auto' | 'off' | undefined
  /**
   * Whether an `apply` run of {@link updateAll} uses git's rerere here: set only for a repository
   * whose `rr-cache/` pr-update owns, a managed clone, and only when `pr_update.rerere` allows it
   * (see `rerere` in config.ts and {@link integrationEnv}). Absent means off.
   * {@link updateOne} alone never uses it.
   */
  rerere?: boolean | undefined
}

/** A problem the repair fixed, for the report. */
export interface Repaired {
  kind: RepairKind
  note: string
  /** Set for a rebase stop: how the agent was used. */
  mode?: RepairSessionMode
  /** The agent's id of the session it kept, with `mode: 'resume'`. */
  session?: string
  /** Set for a rebase stop: how many stops this repair covers. */
  stops?: number
}

/**
 * Set on an outcome when a rebase was abandoned and the PR retried as a merge:
 * why, in one line. Absent means the planned strategy ran.
 */
export interface StrategyFallback {
  strategyFallback?: string
}

/** How one PR's update ended. Every arm is a report, never an exception. */
export type UpdateOutcome =
  | { status: 'up-to-date' }
  | ({
      status: 'updated'
      resolved: PathPlan[]
      /**
       * Conflicted paths git's rerere resolved with a resolution recorded earlier, which no
       * resolver claims, in the order met. Absent means none. A path a resolver claims is rebuilt
       * as usual, and is in `resolved` instead.
       */
      replayed?: string[]
      pushed: boolean
      /**
       * The sha the update built, pushed or not. A rehearsal restacks a
       * child onto it, since the parent's remote branch never moves.
       */
      builtOid?: string
      /** The sha the PR branch was pushed at; set when `pushed`. */
      pushedOid?: string
      repaired?: Repaired[]
      /** Why the built update was not pushed: `confirmPush` said no or threw. */
      declined?: string
    } & StrategyFallback)
  | ({ status: 'conflict'; needsHuman: { path: string; why: string }[] } & StrategyFallback)
  | ({
      status: 'failed'
      reason: string
      /**
       * Set when the failure says nothing about the PR (a submodule that would not check
       * out), so it is not recorded as a failed attempt and does not block a retry.
       */
      unrecorded?: true
      /** Set when a verify verb failed: the verb, its exit status and its whole output. */
      verifyLog?: string
    } & StrategyFallback)

/**
 * `strategy` is the one that ran: `merge` when the outcome carries a
 * `strategyFallback`, whatever the survey planned.
 */
export interface UpdateResult extends UpdateTarget {
  outcome: UpdateOutcome
  /** Set when `keepFailed` kept this PR's worktree where it ran: its path. */
  keptWorktree?: string
  /** Set when `keepFailed` could not keep it: why. The outcome is unchanged. */
  keepError?: string
  /**
   * Set on the last PR a run worktree served when git would not remove that worktree at the end
   * of the run (a locked one, say): why. The PR's own outcome stands.
   */
  worktreeLeft?: string
  /**
   * Set when the target's own attempt record could not be read or written for this PR: the
   * error. The outcome is unchanged, and the target's later PRs in the run are skipped.
   */
  recordError?: string
}

/**
 * A push rejected because the remote moved, not because the built update was
 * wrong. It is reported apart from other failures, because the fix is to run
 * again, not to inspect the branch.
 *
 * Reads typed-git's per-ref `rejection`, not stderr. A failed lease (`stale`),
 * a merge push the remote got ahead of (`non-fast-forward`), and a writer that
 * moved, deleted or created the ref first (`lock-failed`, `already-exists`)
 * are races. A ref clash, a lock file in the way, a hook and a tag fail the
 * same way on every run, so they are not.
 */
export function isStalePush(rejection: PushRejection): boolean {
  switch (rejection) {
    case 'stale':
    case 'non-fast-forward':
    case 'lock-failed':
    case 'already-exists':
      return true
    case 'tag-exists':
    case 'ref-conflict':
    case 'hook-declined':
    case 'atomic-failed':
    case 'other':
      return false
  }
}

/**
 * The `CommandFailed` behind a thrown git failure. typed-git's throwing methods
 * throw a `FailureError` carrying the classified failure, whose `cause` is the
 * `CommandFailed`. A bare `CommandFailed` counts too. Recognised by shape, not
 * `instanceof`.
 */
function commandFailedOf(e: unknown): CommandFailed | null {
  if (isCommandFailed(e)) return e
  const cause =
    typeof e === 'object' && e !== null
      ? (e as { failure?: { cause?: unknown } }).failure?.cause
      : null
  return isCommandFailed(cause) ? cause : null
}

/** The first `remote:` line of a push's stderr, without the prefix, or null. */
function remoteLine(stderr: string): string | null {
  const m = /^remote: (?:error: )?(.*?)\s*$/m.exec(stderr)
  return m === null || m[1] === '' ? null : m[1]!
}

/** One line naming why `e` failed: stderr (or the runner's `error`), else stdout. */
export function errorLine(e: unknown): string {
  const failed = commandFailedOf(e)
  if (failed !== null) {
    return (
      firstLine(stderrOrError(failed.result)) || firstLine(failed.result.stdout, 'command failed')
    )
  }
  return e instanceof Error ? e.message : String(e)
}

/**
 * The conflicted paths git itself reports. This is the list to trust.
 *
 * An integration outcome's own `conflicts` is a best-effort parse of a message
 * that can be translated, and it has no parseable form for rename/rename. It
 * is good for a report, not for a decision.
 */
async function conflictedPaths(git: AsyncGit): Promise<string[]> {
  return await git.diffNameOnly({ diffFilter: 'U' })
}

/** The reason prefix of a failure to check out the worktree's submodules. */
const SUBMODULE_FAILURE = 'submodule setup failed'

/**
 * What the worktree's submodules are pinned to: `.gitmodules` and every gitlink, as one string,
 * or null when the worktree has no `.gitmodules` or submodules are off.
 */
async function submoduleState(
  git: AsyncGit,
  worktree: string,
  settings: UpdateSettings,
): Promise<string | null> {
  if ((settings.submodules ?? 'auto') === 'off') return null
  const file = join(worktree, '.gitmodules')
  if (!existsSync(file)) return null
  const links = (await git.submodules()).map((s) => `${s.path} ${s.commit}`)
  return `${readFileSync(file, 'utf8')}\n${links.join('\n')}`
}

/** The path of each submodule {@link populateSubmodules} checked out through a client. */
const checkedOut = new WeakMap<AsyncGit, Set<string>>()

/** Sync submodule URLs and check out the worktree's submodules. @returns the failure reason, or null. */
async function populateSubmodules(git: AsyncGit): Promise<string | null> {
  const paths = checkedOut.get(git) ?? new Set()
  checkedOut.set(git, paths)
  try {
    for (const { path } of await git.submodules()) paths.add(path)
    // Without `sync`, `update --init` keeps the URL a submodule was first cloned from and ignores a changed `.gitmodules`.
    await git.submoduleSync({ recursive: true })
    await git.submoduleUpdate()
    return null
  } catch (e) {
    return `${SUBMODULE_FAILURE}: ${errorLine(e)}`
  }
}

/**
 * Check out each submodule at the commit the index pins, which the base may have moved.
 * @returns the failure reason, or null.
 */
async function syncSubmodulesToIndex(
  git: AsyncGit,
  worktree: string,
  settings: UpdateSettings,
): Promise<string | null> {
  return (await submoduleState(git, worktree, settings)) === null
    ? null
    : await populateSubmodules(git)
}

/**
 * Delete what is left of each submodule that was checked out here and that the index no longer
 * has. git keeps the folder of a submodule that one side of the integration removed, and `add .`
 * would commit it again: as a submodule, or as files where the other side put a folder in its place.
 */
async function dropRemovedSubmodules(git: AsyncGit, worktree: string): Promise<void> {
  const pinned = new Set((await git.submodules()).map((s) => s.path))
  for (const path of checkedOut.get(git) ?? []) {
    const folder = join(worktree, path)
    if (pinned.has(path) || !existsSync(join(folder, '.git'))) continue
    // Through a symlink the other side put on the way, the folder is not this worktree's.
    if (realpathSync(folder) !== join(realpathSync(worktree), path)) continue
    const paths = [`:(literal)${path}`]
    if ((await git.lsFiles({ paths })).length === 0) {
      rmSync(folder, { recursive: true, force: true })
      continue
    }
    rmSync(join(folder, '.git'), { recursive: true, force: true })
    for (const file of await git.lsFiles({ others: true, paths }))
      rmSync(join(worktree, file), { recursive: true, force: true })
  }
}

/**
 * Each conflict in a submodule, with the commits it is between. No file holds that conflict and a
 * wrong commit would be pushed unseen, so a person settles it, never a resolver or a repair.
 * In a rebase stage 2 is the base and stage 3 the PR's commit; in a merge, the reverse.
 */
async function submoduleConflicts(
  git: AsyncGit,
  rebasing: boolean,
): Promise<{ path: string; why: string }[]> {
  const links = (await git.lsFilesUnmerged()).filter((e) => e.mode === '160000' && e.stage !== 1)
  return [...new Set(links.map((e) => e.path))].map((path) => {
    const at = (stage: 2 | 3) => links.find((e) => e.path === path && e.stage === stage)?.sha
    const [base, branch] = rebasing ? [at(2), at(3)] : [at(3), at(2)]
    const what =
      base === undefined || branch === undefined
        ? 'submodule moved on one side and removed or replaced on the other'
        : 'submodule pointer moved on both sides'
    const commits = `base ${base ?? 'has none'}, branch ${branch ?? 'has none'}`
    return { path, why: `${what}: ${commits}; it has to be settled by hand` }
  })
}

/**
 * Stage everything in the worktree but the commit a submodule is checked out at: a submodule stays
 * at the commit the index pins. With `submodules: off` nothing keeps a checkout there, and one that
 * a repair or a verify verb made can be at an older commit. A path in conflict is staged: where
 * only the common ancestor had a submodule there, what replaces it is settled in the worktree.
 */
async function stageAll(git: AsyncGit): Promise<void> {
  const kept = await keptSubmodules(git)
  await git.add(['.', ...kept.map((path) => `:(exclude,literal)${path}`)])
}

/** The path of each submodule in the index that is not in conflict. */
async function keptSubmodules(git: AsyncGit): Promise<string[]> {
  const conflicted = new Set((await git.lsFilesUnmerged()).map((e) => e.path))
  return (await git.submodules()).map((s) => s.path).filter((path) => !conflicted.has(path))
}

/** The `submodule.*` keys `submodule sync` and `update --init` write to the repository's config. */
const SUBMODULE_CONFIG = '^submodule\\..*\\.(url|active|update)$'

/**
 * The repository's `submodule.*` URL, `active` and `update` keys, with their values; empty when
 * there are none or git cannot read them. A key written with no value is left out: there is no
 * value to put back.
 */
async function submoduleConfig(git: AsyncGit): Promise<Map<string, string>> {
  const keys = new Map<string, string>()
  for (const { key, value } of await git.soft.configGetRegexp(SUBMODULE_CONFIG)) {
    if (value !== null) keys.set(key, value)
  }
  return keys
}

async function restore(change: () => Promise<unknown>): Promise<void> {
  try {
    await change()
  } catch {
    // Best effort: the temporary worktree is going away either way.
  }
}

/** How one PR is updated: whether it may push, the worktree it runs in, and the rerere cache. */
interface UpdateOneOptions {
  apply: boolean
  worktree: string
  /**
   * The clone's rerere cache, when this run holds it; set only by `updateAll` (`./rerere.ts`).
   * rerere is on while `cache.on`. Absent means off.
   */
  cache?: RerereCache | undefined
}

/**
 * `updateOneUnscoped`, then put the repository's `submodule.*` config back. A linked worktree
 * shares the repository's config, so what the submodule setup wrote there from a PR's
 * `.gitmodules` (its URLs, say) would outlive the temporary worktree and be used by the user's
 * own checkout.
 *
 * Name the folder at `opts.worktree` `${process.pid}.${Date.now()}`, as the CLI names its run
 * folders. A tree of any other name is not a run's, so nothing cleans it up after a kill; one
 * named for this process with a time more than 10 minutes before the process started counts as a
 * dead run's, and a concurrent `updateAll` in this repository can remove it.
 *
 * With an `AsyncGit` and a `runVerb` that returns a promise, nothing here blocks the event loop
 * for the length of a git call or a verb. With a sync `Git`, each git call blocks it.
 */
export async function updateOne(
  git: Git | AsyncGit,
  target: UpdateTarget,
  settings: UpdateSettings,
  runVerb: RunVerb,
  opts: { apply: boolean; worktree: string },
): Promise<UpdateOutcome> {
  return updateOneIn(awaited(git), target, settings, runVerb, opts)
}

/**
 * `git` as the client the update steps await. A sync `Git` has the same methods, and a plain
 * value awaits to itself, so it serves too; each of its calls blocks the event loop.
 */
function awaited(git: Git | AsyncGit): AsyncGit {
  return git as AsyncGit
}

/** {@link updateOne}, with rerere on when `updateAll` says so. */
async function updateOneIn(
  git: AsyncGit,
  target: UpdateTarget,
  settings: UpdateSettings,
  runVerb: RunVerb,
  opts: UpdateOneOptions,
): Promise<UpdateOutcome> {
  if ((settings.submodules ?? 'auto') === 'off')
    return updateOneUnscoped(git, target, settings, runVerb, opts)
  const before = await submoduleConfig(git)
  try {
    return await updateOneUnscoped(git, target, settings, runVerb, opts)
  } finally {
    const after = await submoduleConfig(git)
    for (const key of after.keys()) {
      if (!before.has(key)) await restore(async () => git.configUnsetAll(key))
    }
    for (const [key, value] of before) {
      if (after.get(key) !== value) await restore(async () => git.configSet(key, value))
    }
  }
}

/**
 * Update one PR in an already-prepared worktree.
 *
 * The caller creates and removes the worktree. This function handles what
 * happens inside it for one PR, including leaving it clean for the next one. A
 * caught failure always aborts the merge or rebase in progress, because a
 * worktree left in the middle of one would break every PR after it.
 */
async function updateOneUnscoped(
  git: AsyncGit,
  target: UpdateTarget,
  settings: UpdateSettings,
  runVerb: RunVerb,
  opts: UpdateOneOptions,
): Promise<UpdateOutcome> {
  const base = baseRef(target, settings.remote)
  const head = trackingRef(settings.remote, target.head)
  const headLabel = `${settings.remote}/${target.head}`

  try {
    // `noTrack`: `head` is a remote-tracking branch, and git would otherwise write
    // `branch.<scratch>.remote` and `.merge` into the checkout's config, a located checkout's
    // included, and leave them there after the branch is gone.
    await git.checkout(head, {
      branch: scratchBranch(opts.worktree),
      resetBranch: true,
      force: true,
      noTrack: true,
    })
  } catch (e) {
    return { status: 'failed', reason: `checkout ${headLabel}: ${errorLine(e)}` }
  }
  // A forced checkout keeps untracked files. Whatever the previous PR left (a
  // verify verb's report, say) would otherwise be committed by this PR's `add .`.
  await git.try.clean({ directories: true, nested: true })

  // The push lease pins `target.headOid`, the code host's view of the head. A
  // tracking ref behind it (after a skipped or failed fetch) would build on an
  // old head, and the lease would still pass, dropping the newer remote commits.
  const tracked = await git.resolveRef('HEAD')
  if (target.headOid !== null && tracked !== target.headOid) {
    return {
      status: 'failed',
      reason: `tracking ref ${headLabel} does not match the PR head; re-run with a fetch`,
    }
  }

  // "Nothing to do" is the common answer in a run over every open PR, and it
  // must cost nothing: no integration, no rebuild, no push.
  const counts = await git.try.aheadBehind(base, 'HEAD')
  if (counts.ok && counts.value.behind === 0) return { status: 'up-to-date' }

  const submodulesBefore = await submoduleState(git, opts.worktree, settings)
  if (submodulesBefore !== null) {
    const reason = await populateSubmodules(git)
    if (reason !== null) return { status: 'failed', reason, unrecorded: true }
  }

  let strategy = target.strategy
  let rebased: Integrated | null = null
  let strategyFallback: string | undefined
  let rebaseRepaired: Repaired[] = []
  const rerere = opts.cache?.on === true
  if (strategy === 'rebase') {
    const handoff = settings.onRebaseConflict === 'handoff'
    const repairing = handoff || settings.onRebaseConflict === 'repair'
    const attempt = await rebaseThroughRungs(git, base, settings, runVerb, opts.worktree, {
      env: integrationEnv(rerere, handoff ? HANDOFF_REBASE : []),
      rerere,
      cache: opts.cache,
      repair: repairing ? repairOf(settings, 'conflict', opts.apply) : null,
      maxRepairs: settings.maxRebaseStops ?? 3,
      // One id for this rebase, so a session is never carried to another PR.
      session: settings.repairSession === 'resume' ? { id: randomUUID() } : undefined,
      handoff: handoff ? integrationEnv(rerere, HANDOFF_SESSION) : null,
      target,
      // Each stop replays one commit. More stops than commits means git is
      // not making progress, and the loop would never end.
      maxStops: counts.ok ? counts.value.ahead + 1 : 1000,
      upstream: target.onto?.upstream ?? undefined,
    })
    // A rebase that failed or stopped emptied the cache (`reset`).
    if (attempt.kind === 'failed') {
      return attempt.unrecorded === true
        ? { status: 'failed', reason: attempt.reason, unrecorded: true }
        : { status: 'failed', reason: attempt.reason }
    }
    if (attempt.kind === 'done') {
      rebased = { resolved: attempt.resolved, replayed: attempt.replayed }
      rebaseRepaired = attempt.repaired
    } else if ((settings.onRebaseConflict ?? 'merge') !== 'merge') {
      return { status: 'conflict', needsHuman: attempt.needsHuman }
    } else {
      strategy = 'merge'
      const why = attempt.needsHuman.map((c) => `${c.path} (${c.why})`).join(', ')
      strategyFallback = `rebase stopped on ${why}; retried as a merge`
    }
  }

  let outcome: UpdateOutcome
  try {
    outcome = await integrateAndPush(
      git,
      { ...target, strategy },
      settings,
      runVerb,
      opts,
      rebased,
      submodulesBefore,
      rebaseRepaired,
    )
  } catch (e) {
    if (rerere) opts.cache?.clear()
    throw e
  }
  // Not pushed: failed, conflicted, or a push the person declined. No later PR replays what it
  // recorded, nor anything recorded before it.
  if (rerere && (outcome.status !== 'updated' || !outcome.pushed)) opts.cache?.clear()
  return strategyFallback === undefined || outcome.status === 'up-to-date'
    ? outcome
    : { ...outcome, strategyFallback }
}

/** What resolved a finished rebase's or merge's conflicts: its plans, and what rerere replayed. */
interface Integrated {
  resolved: PathPlan[]
  replayed: string[]
}

type RebaseAttempt =
  | ({ kind: 'done'; repaired: Repaired[] } & Integrated)
  | { kind: 'stuck'; needsHuman: { path: string; why: string }[] }
  | { kind: 'failed'; reason: string; unrecorded?: true }

/** The request for a repair of unclaimed conflicts, at a rebase stop when `replaying` is set. */
function conflictRequest(
  target: UpdateTarget,
  worktree: string,
  needsHuman: readonly { path: string; why: string }[],
  replaying?: RepairRequest['replaying'],
): RepairRequest {
  const why = needsHuman.map((c) => `${c.path} (${c.why})`).join(', ')
  return {
    kind: 'conflict',
    pr: target.number,
    base: target.base,
    head: target.head,
    worktree,
    paths: needsHuman.map((c) => c.path),
    reason: `unclaimed conflicts: ${why}`,
    ...(replaying === undefined ? {} : { replaying }),
  }
}

/**
 * Replay the branch onto `base`, running the fixed resolvers at every stop.
 *
 * Generated files tend to conflict on every commit that touches them. Clearing
 * only the first stop would leave exactly those files failing at the second.
 * A stop the resolvers cannot clear is repaired when `limits.repair` is set,
 * for at most `limits.maxRepairs` stops, or handed over with the rest of the
 * rebase when `limits.handoff` is ({@link handOver}). Otherwise, or past that cap, it
 * aborts the rebase, leaves the worktree clean, and returns `stuck` for the
 * caller to merge or report.
 */
async function rebaseThroughRungs(
  git: AsyncGit,
  base: string,
  settings: UpdateSettings,
  runVerb: RunVerb,
  worktree: string,
  limits: {
    /** The git environment of the rebase and each `--continue` ({@link integrationEnv}). */
    env: Record<string, string>
    /** Whether `env` turns rerere on. */
    rerere: boolean
    /** The cache `rerere` uses, emptied when the rebase does not finish. */
    cache?: RerereCache | undefined
    maxStops: number
    upstream?: string | undefined
    repair: Repair | null
    maxRepairs: number
    /** The session every stop's repair is asked to share (`repair.session: resume`). */
    session?: { id: string } | undefined
    /** The git environment of the first stop's repair when it finishes the rebase itself. */
    handoff: Record<string, string> | null
    target: UpdateTarget
  },
): Promise<RebaseAttempt> {
  // However this ends, leave a clean tree on the branch, because the fallback
  // merge runs in this same worktree. A rebase that does not finish keeps none of the resolutions
  // it recorded at `--continue`, nor a rejected repair's, so the cache is emptied; when it cannot
  // be, the fallback merge runs without rerere (`cache.on`).
  const reset = async (): Promise<void> => {
    await git.try.rebaseAbort({ env: limits.env })
    if (limits.rerere) limits.cache?.clear()
    await git.try.resetHard('HEAD')
    await git.clean({ directories: true, nested: true })
  }
  const failed = async (reason: string, unrecorded = false): Promise<RebaseAttempt> => {
    await reset()
    return unrecorded ? { kind: 'failed', reason, unrecorded } : { kind: 'failed', reason }
  }

  const onto = baseLabel(limits.target, settings.remote)
  const before = await git.resolveRef('HEAD')
  const resolved: PathPlan[] = []
  const replayed: string[] = []
  const repaired: Repaired[] = []
  // Every path conflicted at an earlier stop, for `planStop`.
  const earlier: string[] = []
  let outcome
  try {
    outcome = await git.rebase(base, {
      autostash: false,
      env: limits.env,
      // Without a known old parent head, let git look for it in the reflog.
      ...(limits.upstream === undefined ? { forkPoint: true } : { upstream: limits.upstream }),
    })
  } catch (e) {
    return await failed(`rebase ${onto}: ${errorLine(e)}`)
  }
  try {
    for (let stops = 0; outcome.status === 'conflict'; stops += 1) {
      if (stops >= limits.maxStops)
        return await failed(`rebase ${onto}: no progress after ${stops} stops`)
      const rerereStop = limits.rerere ? outcome : null
      const stop = await planStop(git, settings, worktree, true, rerereStop, earlier)
      earlier.push(...stop.paths)
      const { plans, needsHuman, submodule } = stop
      await dropRemovedSubmodules(git, worktree)
      const stuck = async (humans: { path: string; why: string }[]): Promise<RebaseAttempt> => {
        await reset()
        // The repaired stops are discarded with the rebase; say they happened.
        const done =
          repaired.length === 0 ? '' : ` (after ${repaired.length} repaired stop(s), discarded)`
        return { kind: 'stuck', needsHuman: humans.map((h) => ({ ...h, why: h.why + done })) }
      }
      if (
        needsHuman.length > 0 &&
        (limits.repair === null || submodule || repaired.length >= limits.maxRepairs)
      ) {
        return await stuck(needsHuman)
      }
      const failure = await rebuild(git, plans, settings, runVerb, worktree)
      if (failure !== null) return await failed(failure)
      if (needsHuman.length > 0 && limits.repair !== null) {
        // Let the repair see each submodule where the base put it.
        const missing = await syncSubmodulesToIndex(git, worktree, settings)
        if (missing !== null) return await failed(missing, true)
        const sha = await git.resolveRef('REBASE_HEAD')
        const req = conflictRequest(
          limits.target,
          worktree,
          needsHuman,
          sha === null ? undefined : { sha, subject: (await git.logSubject(sha)) ?? '', onto },
        )
        if (limits.handoff !== null) {
          // The session stages only what it is asked to resolve, so what `rebuild` wrote is staged
          // here, or git would not continue. The conflicted files it gets stay unmerged.
          try {
            await stageAllBut(git, new Set(needsHuman.map((c) => c.path)))
          } catch (e) {
            return await failed(`staging what the resolvers wrote: ${errorLine(e)}`)
          }
          const done = await handOver(git, limits.repair, req, limits.maxRepairs, limits.handoff)
          if (!done.ok) {
            const left = await stuck(needsHuman.map((c) => ({ path: c.path, why: done.reason })))
            // A rebase it finished wrongly is past aborting: put the scratch branch back.
            if (before !== null) {
              await git.checkout(before, {
                branch: scratchBranch(worktree),
                resetBranch: true,
                force: true,
                noTrack: true,
              })
            }
            return left
          }
          repaired.push({ kind: 'conflict', note: done.note, mode: 'handoff', stops: done.stops })
          resolved.push(...plans.filter((p) => p.kind !== 'unclaimed'))
          for (const path of stop.replayed) if (!replayed.includes(path)) replayed.push(path)
          return { kind: 'done', resolved, replayed, repaired }
        }
        const res = await tryRepair(git, limits.repair, { ...req, session: limits.session })
        if (!res.ok) return await stuck(needsHuman.map((c) => ({ path: c.path, why: res.reason })))
        repaired.push({
          kind: 'conflict',
          note: res.note,
          ...(res.session === undefined
            ? { mode: 'new' as const }
            : { mode: 'resume' as const, session: res.session }),
          stops: 1,
        })
      }
      const stale = await syncSubmodulesToIndex(git, worktree, settings)
      if (stale !== null) return await failed(stale, true)
      try {
        // Everything, not only the conflicted paths. A generator can rewrite files
        // beyond the ones that conflicted, and leaving those unstaged would
        // continue with a half-regenerated tree. This is safe because the
        // worktree is temporary and holds nothing but this integration.
        await stageAll(git)
        outcome = await git.rebaseContinue({ env: limits.env })
      } catch (e) {
        return await failed(`continuing the rebase: ${errorLine(e)}`)
      }
      resolved.push(...plans.filter((p) => p.kind !== 'unclaimed'))
      for (const path of stop.replayed) if (!replayed.includes(path)) replayed.push(path)
    }
  } catch (e) {
    // A throw (a generator's, say) still abandons the rebase and drops what its earlier stops
    // recorded at `--continue`, then goes on as a throw. A reset that fails must not hide it.
    try {
      await reset()
    } catch {
      // The throw below says what went wrong first.
    }
    throw e
  }
  return { kind: 'done', resolved, replayed, repaired }
}

/** The repair for `kind`, or null: a rehearsal, no repair, or `kind` not in `repairOn`. */
function repairOf(settings: UpdateSettings, kind: RepairKind, apply: boolean): Repair | null {
  return apply && settings.repair !== undefined && (settings.repairOn ?? []).includes(kind)
    ? settings.repair
    : null
}

/** Title of the merge commit, clean or repaired: names the PR's branches. */
function mergeTitle(target: UpdateTarget): string {
  return `Merge ${target.base} into ${target.head}`
}

/**
 * Finish an update whose rebase is already done (`rebased`) or merge the base
 * in now, then verify and push.
 */
async function integrateAndPush(
  git: AsyncGit,
  target: UpdateTarget,
  settings: UpdateSettings,
  runVerb: RunVerb,
  opts: UpdateOneOptions,
  rebased: Integrated | null,
  submodulesBefore: string | null,
  rebaseRepaired: Repaired[] = [],
): Promise<UpdateOutcome> {
  const base = baseRef(target, settings.remote)
  const head = trackingRef(settings.remote, target.head)
  const rerere = opts.cache?.on === true
  const env = integrationEnv(rerere)

  let outcome
  if (rebased === null) {
    try {
      // The merge runs on a temporary local branch, so git's default title
      // would name that branch. Name the PR's own branches instead.
      const baseSha = await git.resolveRef(base)
      outcome = await git.merge(base, {
        message:
          mergeTitle(target) + (baseSha === null ? '' : `\n\nBase: ${target.base} at ${baseSha}`),
        env,
      })
    } catch (e) {
      await git.try.mergeAbort({ env })
      return {
        status: 'failed',
        reason: `merge ${baseLabel(target, settings.remote)}: ${errorLine(e)}`,
      }
    }
  }

  // A repair edits files with no undo, so a rehearsal never calls one.
  const repairFor = (kind: RepairKind): Repair | null => repairOf(settings, kind, opts.apply)
  const repaired: Repaired[] = [...rebaseRepaired]
  const fail = async (
    reason: string,
    unrecorded = false,
    verifyLog?: string,
  ): Promise<UpdateOutcome> => {
    await git.try.mergeAbort({ env })
    // A rebuild or repair can leave edits, intent-to-add entries and untracked
    // files, which the next PR's `add .` would otherwise pick up.
    await git.try.resetHard('HEAD')
    await git.clean({ directories: true, nested: true })
    return {
      status: 'failed',
      reason,
      ...(unrecorded ? { unrecorded } : {}),
      ...(verifyLog === undefined ? {} : { verifyLog }),
    }
  }
  const request = (kind: RepairKind, paths: readonly string[], reason: string): RepairRequest => ({
    kind,
    pr: target.number,
    base: target.base,
    head: target.head,
    worktree: opts.worktree,
    paths,
    reason,
  })

  const resolved: PathPlan[] = rebased?.resolved ?? []
  const replayed: string[] = rebased?.replayed ?? []
  if (outcome?.status === 'conflict') {
    const stop = await planStop(git, settings, opts.worktree, false, rerere ? outcome : null)
    const { plans, needsHuman, submodule } = stop
    const repair = repairFor('conflict')
    if (needsHuman.length > 0 && (repair === null || submodule)) {
      await git.try.mergeAbort({ env })
      return { status: 'conflict', needsHuman }
    }
    await dropRemovedSubmodules(git, opts.worktree)
    const failure = await rebuild(git, plans, settings, runVerb, opts.worktree)
    if (failure !== null) return await fail(failure)
    if (needsHuman.length > 0 && repair !== null) {
      // As in `rebaseThroughRungs`.
      const missing = await syncSubmodulesToIndex(git, opts.worktree, settings)
      if (missing !== null) return await fail(missing, true)
      const res = await tryRepair(git, repair, conflictRequest(target, opts.worktree, needsHuman))
      if (!res.ok) return await fail(res.reason)
      repaired.push({ kind: 'conflict', note: res.note })
    }
    const stale = await syncSubmodulesToIndex(git, opts.worktree, settings)
    if (stale !== null) return await fail(stale, true)
    try {
      // See `rebaseThroughRungs` for why this is not only the conflicted paths.
      await stageAll(git)
      // rerere records the resolution here (see `integrationEnv`).
      await git.commit({
        message: mergeTitle(target),
        body: resolutionBody(
          plans.some((p) => p.kind !== 'unclaimed'),
          repaired.length > 0,
          stop.replayed,
        ),
        // The project's checks belong to `verify:`, run once per PR under the
        // caller's control. `env` (`targetGitEnv`) already turns hooks off here
        // and on the rebase path; `noVerify` also skips the commit hooks.
        noVerify: true,
        env,
      })
    } catch (e) {
      return await fail(`committing the resolution: ${errorLine(e)}`)
    }
    resolved.push(...plans.filter((p) => p.kind !== 'unclaimed'))
    replayed.push(...stop.replayed)
  }

  // After a merge or a rebase that did not stop, `verify` and its repair must not see them either.
  await dropRemovedSubmodules(git, opts.worktree)
  const submodulesAfter = await submoduleState(git, opts.worktree, settings)
  // A rebase that stopped before the commit that adds a submodule dropped its checkout there.
  const missing = async (): Promise<boolean> =>
    (await git.submodules()).some((s) => !existsSync(join(opts.worktree, s.path, '.git')))
  if (submodulesAfter !== null && (submodulesAfter !== submodulesBefore || (await missing()))) {
    const reason = await populateSubmodules(git)
    if (reason !== null) return await fail(reason, true)
  }

  let verbs: readonly string[]
  try {
    const { verifyVerbs } = settings
    verbs =
      typeof verifyVerbs === 'function'
        ? await verifyVerbs(opts.worktree, target.number)
        : verifyVerbs
  } catch (e) {
    return await fail(errorLine(e), e instanceof NothingDetectedError)
  }
  const verifyFailure = await runVerify(verbs, runVerb, opts.worktree)
  if (verifyFailure !== null) {
    const repair = repairFor('verify-failed')
    if (repair === null) return await fail(verifyFailure.summary, false, verifyFailure.log)
    const changed = await git.try.diffNameOnly({ rangeArgs: [head, 'HEAD'] })
    const res = await tryRepair(
      git,
      repair,
      request('verify-failed', changed.ok ? changed.value : [], verifyFailure.detail),
    )
    if (!res.ok) return await fail(res.reason, false, verifyFailure.log)
    repaired.push({ kind: 'verify-failed', note: res.note })
    try {
      await commitRepair(git, target, res.note, env)
    } catch (e) {
      return await fail(`committing the repair: ${errorLine(e)}`)
    }
    const again = await runVerify(verbs, runVerb, opts.worktree)
    if (again !== null) return await fail(`${again.summary} (after repair)`, false, again.log)
  }

  const built = await git.resolveRef('HEAD')
  const builtOid = built === null ? {} : { builtOid: built }
  if (!opts.apply) return { status: 'updated', resolved, pushed: false, ...builtOid }

  const extra = {
    ...builtOid,
    ...(replayed.length > 0 ? { replayed } : {}),
    ...(repaired.length > 0 ? { repaired } : {}),
  }
  if (target.strategy === 'rebase' && settings.confirmPush !== undefined) {
    let preview
    try {
      preview = await pushPreview(git, target, head)
    } catch (e) {
      return { status: 'failed', reason: `push preview ${target.head}: ${errorLine(e)}` }
    }
    // A prompt that fails says nothing about the PR, so it must not count as
    // a failed update.
    let declined: string | null
    try {
      declined = settings.confirmPush(preview) ? null : 'push declined'
    } catch (e) {
      declined = `push not confirmed: ${errorLine(e)}`
    }
    if (declined !== null) {
      return { status: 'updated', resolved, pushed: false, declined, ...extra }
    }
  }

  let pushedOid: string | null = null
  let report: PushReport
  try {
    pushedOid = await git.resolveRef('HEAD')
    report = await pushUpdate(git, target, settings)
  } catch (e) {
    return { status: 'failed', reason: `push ${target.head}: ${errorLine(e)}` }
  }
  const rejected = report.refs.find(
    (r): r is Extract<PushRefResult, { flag: '!' }> => r.flag === '!',
  )
  if (rejected !== undefined) {
    // The ref's own lock line, else the remote's first message (a hook's reason).
    const said = rejected.detail ?? remoteLine(report.stderr)
    const why = [rejected.rawReason ?? rejected.summary, said]
      .filter((part) => part !== null && part !== '')
      .join(': ')
    const reason = isStalePush(rejected.rejection)
      ? `push rejected — ${target.head} moved since the run started; re-run`
      : `push ${target.head}: rejected (${why})`
    return { status: 'failed', reason }
  }
  return {
    status: 'updated',
    resolved,
    pushed: true,
    ...(pushedOid === null ? {} : { pushedOid }),
    ...extra,
  }
}

async function pushPreview(
  git: AsyncGit,
  target: UpdateTarget,
  remoteHead: string,
): Promise<PushPreview> {
  return {
    number: target.number,
    head: target.head,
    base: target.base,
    commits: await git.logLines({ range: `${remoteHead}..HEAD`, format: '%h %s' }),
    replaced: (await git.aheadBehind(remoteHead, 'HEAD')).behind,
    diffstat: (await git.diffStat({ rangeArgs: [remoteHead, 'HEAD'] })).trimEnd(),
  }
}

/**
 * Push the work branch onto the PR's own branch.
 *
 * A rebase rewrote history, so it needs `--force-with-lease` pinned to the sha
 * seen at the start of the run. A bare `--force-with-lease` is not enough. It
 * compares against the remote-tracking ref this process just fetched, which a
 * push by someone else during the run would have updated. Pinning to the sha
 * seen at the start makes the lease mean "nobody has changed this since the
 * run looked".
 *
 * Without a known sha there is nothing to pin to. A force-push with no lease
 * should not be done on someone's behalf, so it is refused.
 *
 * A rejected ref comes back in the report, typed, rather than as a throw. A
 * failure that reaches no ref (auth, network, a local hook) still throws.
 */
async function pushUpdate(
  git: AsyncGit,
  target: UpdateTarget,
  settings: UpdateSettings,
): Promise<PushReport> {
  const refspec = `HEAD:refs/heads/${target.head}`
  if (target.strategy !== 'rebase') return await git.push(settings.remote, refspec)
  if (target.headOid === null) {
    throw new Error(`refusing to force-push ${target.head} without a known head sha to pin to`)
  }
  return await git.push(settings.remote, refspec, {
    forceWithLease: { ref: `refs/heads/${target.head}`, expect: target.headOid },
  })
}

/**
 * Run each rebuild verb and generator the plan needs. Returns a reason on
 * failure, or null on success. The caller aborts on a reason.
 */
async function rebuild(
  git: AsyncGit,
  plans: readonly PathPlan[],
  settings: UpdateSettings,
  runVerb: RunVerb,
  worktree: string,
): Promise<string | null> {
  // Give the rebuild a tree it can read. A file with conflict markers is not
  // valid input to a generator or a package manager. Either side works,
  // because the rebuild overwrites the content. `--ours` is the side already
  // on the branch.
  const paths = plans.filter((p) => p.kind !== 'unclaimed').map((p) => p.path)
  if (paths.length > 0) {
    try {
      await git.checkoutSide('ours', paths)
    } catch (e) {
      return `staging conflicted paths: ${errorLine(e)}`
    }
  }

  for (const verb of rebuildVerbs(plans)) {
    const res = await runVerb(verb, worktree)
    if (res.exitCode !== 0) return `resolver \`${verb}\` failed: ${firstLine(stderrOrError(res))}`
  }
  for (const name of generatorNames(plans)) {
    const res = await settings.generators?.find((g) => g.name === name)?.run(worktree)
    if (res === undefined || res.exitCode !== 0) {
      return `generator \`${name}\` failed: ${res === undefined ? '' : firstLine(stderrOrError(res))}`
    }
  }
  return null
}

/** The last non-blank line of `text`, trimmed, or `''` when there is none. */
function lastLine(text: string): string {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')
  return lines[lines.length - 1] ?? ''
}

/** Run the verify verbs in order. Returns the first failure, or null when all pass. */
async function runVerify(
  verbs: readonly string[],
  runVerb: RunVerb,
  worktree: string,
): Promise<{ summary: string; detail: string; log: string } | null> {
  for (const verb of verbs) {
    const res = await runVerb(verb, worktree)
    if (res.exitCode !== 0) {
      const stderr = res.stderr || res.error || ''
      const output = `${res.stdout}\n${stderr}`.trim()
      // A command that writes only to stdout, as many test runners do, ends with its summary.
      const why = firstLine(stderr) || lastLine(res.stdout) || `exit status ${res.exitCode}`
      return {
        summary: `verify \`${verb}\` failed: ${why}`,
        // The tail, where test runners print their summary.
        detail: `verify \`${verb}\` failed:\n${output.slice(-4000)}`,
        log: `$ ${verb}\nexit status: ${res.exitCode}\n\n${output}\n`,
      }
    }
  }
  return null
}

/**
 * The environment every git call in a target gets. The config is set after what `parent` holds
 * (typed-git's `gitConfigEnv`), so neither the repository's config nor an inherited
 * `GIT_CONFIG_PARAMETERS` (a parent git's `-c`) wins over it:
 * - `core.hooksPath=/dev/null`, hooks off: commit hooks because the project's checks belong to
 *   `verify:`, and every hook in a worktree that holds a PR's files;
 * - `rerere.enabled=false`: git's rerere neither replays nor records, whatever the repository's
 *   config says, and even where an `rr-cache/` exists, which git otherwise takes as on. Only the
 *   integration in a managed clone turns it back on (`integrationEnv`);
 * - `maintenance.auto=false` and `gc.auto=0` (`NO_MAINTENANCE`): no git pr-update runs starts a
 *   background maintenance or `gc`, which in a managed clone would write and remove files after
 *   the clone's lock is let go. A clone's own config says the same; this keeps an inherited `-c`
 *   from turning it back on. A clone's foreground maintenance passes its own `-c`, which git reads
 *   later still (`maintainClone`). In a located checkout, the person's own git commands still run
 *   git's `gc --auto`.
 *
 * `PATH` is `parent`'s with only its absolute entries (command-seam's `absolutePathEntries`), the
 * ones the git runner itself is found on. git looks programs up on `PATH` from the folder it runs
 * in, a run worktree holding the PR's files: `ssh` for a fetch or push over ssh, a `!` credential
 * helper such as `gh auth setup-git`'s, `gpg` to sign. With `.` on `PATH`, any of them could be a
 * file the PR commits. An unset `PATH` stays unset.
 *
 * `extra` is more config, set after the rest. A call that needs more than the client's settings
 * passes the whole set, since a call's `env` replaces the client's variables one by one.
 */
export function targetGitEnv(
  parent: Record<string, string | undefined> = process.env,
  extra: readonly (readonly [key: string, value: string])[] = [],
): Record<string, string> {
  const env = gitConfigEnv(
    [['core.hooksPath', '/dev/null'], ['rerere.enabled', 'false'], ...NO_MAINTENANCE, ...extra],
    parent,
  )
  const path = absolutePathEntries(pathOf(parent))
  return path === undefined ? env : { ...env, PATH: path }
}

function rerereOn(settings: UpdateSettings, apply: boolean): boolean {
  return apply && settings.rerere === true
}

/**
 * Git config of a rebase that may be handed over: the backend that writes the todo list
 * `planHandoff` reads, and a list of plain picks, whatever the repository's own config says.
 */
const HANDOFF_REBASE = [
  ['rebase.backend', 'merge'],
  ['rebase.updateRefs', 'false'],
  ['rebase.rebaseMerges', 'false'],
] as const

/**
 * Git config of the session that finishes one. By default git takes the lines of a stopped
 * commit's message that start with `#` for comments and removes them; `scissors` keeps them. It
 * also tidies the blank lines and trailing spaces of the messages replayed after the stop, which
 * git otherwise leaves alone, and cuts a message at a scissors line of its own.
 */
const HANDOFF_SESSION = [['commit.cleanup', 'scissors']] as const

/**
 * The environment of the git calls that integrate the base and record a resolution: the rebase
 * and each `--continue`, the merge, its abort and its resolution commit. `targetGitEnv`, which
 * turns rerere off, with rerere turned back on when `rerere` is set, whatever the repository's
 * own config says.
 *
 * On, which `updateAll` asks for only in a managed clone, where pr-update owns `rr-cache/`, and
 * only while it holds the clone's rerere lock (`./rerere.ts`):
 * - `rerere.enabled=true`: at a conflict git replays a resolution recorded earlier in this run
 *   for the same conflict, and at `--continue` or the commit it records the one pr-update made.
 *   So sibling PRs that meet one conflict, or later stops of one rebase, need it resolved once,
 *   by a resolver or a repair, not once each. The cache lives for one run (`./rerere.ts`).
 * - `rerere.autoUpdate=false`: a replayed path stays conflicted in the index, with the replayed
 *   content in the worktree, so the run can tell which paths were replayed (`replayedPaths`),
 *   report them, and still rebuild a path a resolver claims. `add .` stages the rest.
 *
 * Off, the `rerere.enabled=false` of `targetGitEnv`: in the project root and a located checkout,
 * the person's own `rr-cache/` and rerere config are never used, and no `rr-cache/` is made
 * there. A rehearsal records nothing, so it is off everywhere, and may report a conflict that an
 * `--apply` run in a clone clears with a resolution recorded earlier in that run.
 *
 * `extra` is git config on top ({@link HANDOFF_REBASE}, {@link HANDOFF_SESSION}).
 */
function integrationEnv(
  rerere: boolean,
  extra: readonly (readonly [key: string, value: string])[] = [],
): Record<string, string> {
  return targetGitEnv(process.env, [
    ...extra,
    ...(rerere
      ? ([
          ['rerere.enabled', 'true'],
          ['rerere.autoUpdate', 'false'],
        ] as const)
      : []),
  ])
}

/**
 * The plan for the conflicts git stopped on: every conflicted path git reports, given to the
 * resolvers, less the paths rerere replayed that no resolver claims (`replayed`, in git's order).
 * A conflict in a submodule goes to no resolver, and `submodule` says that there is one.
 * `needsHuman` is what no resolver claims.
 * A replayed path a resolver claims stays in `plans` and is rebuilt, so a generator's output is
 * never left to an old replay. `stopped` is the merge, rebase or `--continue` outcome that
 * stopped here, when rerere is on. `earlier` holds the paths that conflicted at this rebase's
 * earlier stops, whose names a `--continue` prints again; `paths` are this stop's.
 */
async function planStop(
  git: AsyncGit,
  settings: UpdateSettings,
  worktree: string,
  rebasing: boolean,
  stopped: { status: 'conflict'; rerereReplayed?: string[] | undefined } | null,
  earlier: readonly string[] = [],
): Promise<{
  plans: PathPlan[]
  needsHuman: { path: string; why: string }[]
  submodule: boolean
  replayed: string[]
  paths: string[]
}> {
  const paths = await conflictedPaths(git)
  const inSubmodules = await submoduleConflicts(git, rebasing)
  const replays = new Set(
    stopped === null ? [] : await replayedPaths(git, paths, earlier, worktree, stopped),
  )
  const plans = planPaths(
    paths.filter((p) => !inSubmodules.some((c) => c.path === p)),
    settings.resolvers,
    settings.lockfileInstall,
    settings.generators,
  ).filter((p) => !(p.kind === 'unclaimed' && replays.has(p.path)))
  const replayed = paths.filter((p) => replays.has(p) && !plans.some((q) => q.path === p))
  return {
    plans,
    needsHuman: [...inSubmodules, ...unclaimed(plans)],
    submodule: inSubmodules.length > 0,
    replayed,
    paths,
  }
}

/** A newline or a carriage return: what lets a path forge a line of git's output. */
const LINE_BREAK = /[\r\n]/

/**
 * Which of the conflicted `paths` git's rerere replayed a recorded resolution into. Only a path
 * git itself says it replayed counts: the command that stopped here printed `Resolved '<path>'
 * using previous resolution.` (typed-git's `rerereReplayed`, read under `LC_ALL=C`). With
 * `rerere.autoUpdate=false` a replayed path stays conflicted in the index and leaves `MERGE_RR`,
 * so neither tells it apart. Nor does `git rerere remaining`: a conflict rerere never tracks, a
 * binary file or one `.gitattributes` marks `-merge`, is missing from it too, has no markers, and
 * would be taken for a replay and pushed as it was left.
 *
 * git prints a path unquoted, so a file whose name holds a newline can put that line on stderr
 * for another path. When any path conflicted at this stop or an earlier one of the same rebase
 * holds a newline or a carriage return, no line is believed and nothing counts as replayed.
 * `paths` comes from a `-z` listing, which a name cannot forge. Those are the only paths rerere
 * names: the ones conflicted now, and at `--continue` the ones it records a resolution for.
 *
 * The printed line is necessary, not enough. A named path counts only when it is a conflict
 * rerere can track (`rerereCouldTrack`), and when its file holds no conflict markers, read at
 * each length its `conflict-marker-size` can give.
 */
async function replayedPaths(
  git: AsyncGit,
  paths: readonly string[],
  earlier: readonly string[],
  worktree: string,
  stopped: { rerereReplayed?: string[] | undefined },
): Promise<string[]> {
  const named = new Set(stopped.rerereReplayed ?? [])
  if (named.size === 0) return []
  if (paths.some((p) => LINE_BREAK.test(p)) || earlier.some((p) => LINE_BREAK.test(p))) return []
  const stages = await git.lsFilesUnmerged()
  const sizes = await markerSizes(
    git,
    paths.filter((p) => named.has(p)),
  )
  const replayed: string[] = []
  for (const p of paths) {
    if (!named.has(p) || !(await rerereCouldTrack(git, p, stages))) continue
    if (!hasConflictMarkers(join(worktree, p), sizes.get(p))) replayed.push(p)
  }
  return replayed
}

/** A regular file's mode in the index: what rerere needs on both sides of a conflict. */
const REGULAR_FILE = /^100(644|755)$/

/**
 * Whether `path`'s conflict is one rerere tracks and could have replayed into: both sides are
 * regular files (rerere skips a deletion, a symbolic link and a submodule), and git's merge
 * wrote something other than our side's blob into the file. A binary file or one marked
 * `-merge` is left as our side's bytes, so it never counts. `MERGE_RR` cannot say this: a path
 * rerere replays leaves it, and one it never tracks is never in it.
 *
 * The file is hashed with the filters `.gitattributes` names and without them, so a line-ending
 * conversion cannot hide our side's bytes. A recorded resolution that keeps our side's whole
 * file is not counted either; that path goes to the resolvers, a repair or a person, like any
 * conflict.
 */
async function rerereCouldTrack(
  git: AsyncGit,
  path: string,
  stages: readonly UnmergedEntry[],
): Promise<boolean> {
  const side = (stage: 2 | 3) => stages.find((e) => e.path === path && e.stage === stage)
  const ours = side(2)
  const theirs = side(3)
  if (ours === undefined || theirs === undefined) return false
  if (!REGULAR_FILE.test(ours.mode) || !REGULAR_FILE.test(theirs.mode)) return false
  const hash = (filters: boolean): Promise<string> =>
    git.hashObjectFile(path, { noFilters: !filters })
  return (await hash(true)) !== ours.sha && (await hash(false)) !== ours.sha
}

/** The body of a merge commit that resolved conflicts: what resolved them. */
function resolutionBody(rebuilt: boolean, repaired: boolean, replayed: readonly string[]): string {
  const by = [
    ...(rebuilt ? ['rebuilding the generated artifacts'] : []),
    ...(repaired ? ['the repair'] : []),
    ...(replayed.length > 0
      ? [`git rerere, from a resolution recorded earlier (${replayed.join(', ')})`]
      : []),
  ]
  if (by.length === 0) return 'Conflicts resolved.'
  const last = by.pop()!
  return `Conflicts resolved by ${by.length === 0 ? last : `${by.join(', ')} and ${last}`}.`
}

/** `PATH` in `env`, which Windows names in any case (`Path`). */
function pathOf(env: Record<string, string | undefined>): string | undefined {
  if (process.platform !== 'win32') return env.PATH
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH')
  return key === undefined ? undefined : env[key]
}

/**
 * The git options for a checkout other than the project root, which is someone else's, and for
 * every run worktree and kept tree, the project root's included, which hold a PR's files: hooks
 * and background maintenance off and only the absolute `PATH` entries (`targetGitEnv`), and
 * `runner` with `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and the other variables that pick a
 * repository unset in each child (typed-git's `withoutRepositoryVars`). A run started from a git
 * hook, which exports `GIT_DIR`, then still acts on the target. Pass the `gh` runner to make the
 * git that `gh repo clone` runs ignore them too.
 */
export function targetGitOptions(runner?: CommandRunner): {
  runner: CommandRunner
  env: Record<string, string>
} {
  return { runner: withoutRepositoryVars(runner), env: targetGitEnv() }
}

/**
 * {@link targetGitOptions} for the async client: an `AsyncGit` at `path` that starts git through
 * `runner`, with the same environment.
 */
export function targetAsyncGit(path: string, runner: AsyncCommandRunner): AsyncGit {
  const env = { ...UNSET_REPOSITORY_VARS, ...targetGitEnv() }
  return new AsyncGit(path, { backend: cliBackend({ runner, env }) })
}

/**
 * Each of typed-git's `REPOSITORY_VARS`, unset: the environment of every child a run starts in a
 * worktree it made (verify, resolvers, `lockfile_install`, a repair command or agent). With
 * `GIT_DIR` inherited from a git hook, a git the child runs in a linked worktree acts on the
 * repository `GIT_DIR` names, and can move its checked-out branch.
 */
export const UNSET_REPOSITORY_VARS: Readonly<Record<string, undefined>> = Object.freeze(
  Object.fromEntries(REPOSITORY_VARS.map((name) => [name, undefined])),
)

/** git's `conflict-marker-size` when `.gitattributes` names none. */
const DEFAULT_MARKER_SIZE = 7

/** The largest `conflict-marker-size` git takes: a C `int`. */
const MAX_MARKER_SIZE = 2147483647

/** `n` when it is a size git can use, from 1 to {@link MAX_MARKER_SIZE}. */
const inRange = (n: number): boolean => n >= 1 && n <= MAX_MARKER_SIZE

/**
 * Every marker size a `conflict-marker-size` value gives, for each git this may run on
 * (`ll_merge_marker_size`, in `merge-ll.c`, before that `ll-merge.c`):
 * - git 2.48 and later read it strictly (`strtol_i`): digits with an optional sign and nothing
 *   else, in range.
 * - git 2.47 and earlier read it with `atoi`: the leading digits, whatever follows. So `8abc` is 8
 *   there and 7 from 2.48. A value past an `int` is undefined for `atoi` and is left out.
 *
 * A clean, in-range whole number is read the same by both, so it gives that one size. Any other
 * value, `8abc`, `0`, `unset`, `unspecified` or one out of range, is
 * {@link DEFAULT_MARKER_SIZE} for one of them at least, so 7 is included, with the `atoi` size
 * when there is one.
 */
function markerSizesOf(value: string): number[] {
  if (/^[+-]?[0-9]+$/.test(value) && inRange(Number(value))) return [Number(value)]
  const sizes = new Set([DEFAULT_MARKER_SIZE])
  const leading = /^[+-]?[0-9]+/.exec(value)
  if (leading !== null && inRange(Number(leading[0]))) sizes.add(Number(leading[0]))
  return [...sizes]
}

/**
 * The marker sizes `.gitattributes` gives each of `paths` (`git check-attr`), which is how long
 * git makes their markers ({@link markerSizesOf}).
 */
async function markerSizes(
  git: AsyncGit,
  paths: readonly string[],
): Promise<Map<string, number[]>> {
  const attrs = await git.checkAttr(['conflict-marker-size'], [...paths])
  return new Map(attrs.map((a) => [a.path, markerSizesOf(a.value)]))
}

/**
 * A line that opens or closes a conflict whose markers are one of `sizes` long: a run of exactly
 * that many `<` or `>`, then a space or the end of the line, as `git diff --check` reads one. A
 * nested conflict's inner markers are longer, but its outer ones are still the size, so a longer
 * run, such as a `>>>>>>>>>>>>` divider, is ordinary text.
 */
function conflictMarker(sizes: readonly number[] = [DEFAULT_MARKER_SIZE]): RegExp {
  const runs = sizes.flatMap((n) => [`<{${n}}`, `>{${n}}`])
  return new RegExp(`^(${runs.join('|')})( |$)`, 'm')
}

/** The content of the file at `path`; null when there is none, or it is a folder (a submodule's, say). */
function fileContent(path: string): Buffer | null {
  return existsSync(path) && statSync(path).isFile() ? readFileSync(path) : null
}

function hasConflictMarkers(file: string, sizes?: readonly number[]): boolean {
  const content = fileContent(file)
  return content !== null && conflictMarker(sizes).test(content.toString('utf8'))
}

async function refNames(git: AsyncGit): Promise<Set<string>> {
  return new Set(await git.forEachRef('refs', { format: '%(refname)' }))
}

/** Each changed or untracked path, with a hash of its content (empty when it is no file). */
async function dirtyFiles(git: AsyncGit, worktree: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const { path } of await git.statusEntries()) {
    const content = fileContent(join(worktree, path))
    out.set(path, content === null ? '' : createHash('sha1').update(content).digest('hex'))
  }
  return out
}

/**
 * Each submodule, and each untracked repository in the worktree, which `add .` would stage as one:
 * the commit the index pins it at and the commit checked out in it, which is the pinned one when
 * none is.
 */
async function submoduleCommits(git: AsyncGit, worktree: string): Promise<Map<string, string>> {
  const pins = new Map((await git.submodules()).map((s) => [s.path, s.commit]))
  for (const { path } of await git.statusEntries())
    if (path.endsWith('/')) pins.set(path.slice(0, -1), '')
  const out = new Map<string, string>()
  for (const [path, pin] of pins) {
    const folder = join(worktree, path)
    const at = existsSync(join(folder, '.git'))
      ? await git.at(folder).soft.resolveRef('HEAD')
      : null
    out.set(path, `${pin} ${at ?? pin}`)
  }
  return out
}

/**
 * {@link stageAll} without `left`, each file by name. An exclude pathspec does not do it for a
 * file in conflict: a recent git (2.56, not 2.43) stages it all the same, conflict markers
 * included. The names go in batches, since Windows limits the length of a command line.
 */
async function stageAllBut(git: AsyncGit, left: ReadonlySet<string>): Promise<void> {
  const kept = await keptSubmodules(git)
  const paths = (await git.statusEntries())
    .filter((e) => e.y !== ' ' && !left.has(e.path) && !kept.includes(e.path))
    .map((e) => `:(literal)${e.path}`)
  for (let i = 0; i < paths.length; i += 100) await git.add(paths.slice(i, i + 100))
}

/** Paths that differ between two {@link dirtyFiles} or {@link submoduleCommits} snapshots. */
function touchedSince(before: Map<string, string>, after: Map<string, string>): string[] {
  const touched = [...after].filter(([path, hash]) => before.get(path) !== hash).map(([p]) => p)
  return [...touched, ...[...before.keys()].filter((p) => !after.has(p))]
}

/**
 * Call the repair once, then reject it if it broke the {@link Repair} contract
 * or left a submodule at another commit, conflict markers or `git diff --check` errors behind.
 */
async function tryRepair(
  git: AsyncGit,
  repair: Repair,
  req: RepairRequest,
): Promise<
  { ok: true; note: string; session?: string | undefined } | { ok: false; reason: string }
> {
  const headBefore = await git.resolveRef('HEAD')
  const refsBefore = await refNames(git)
  const dirtyBefore = await dirtyFiles(git, req.worktree)
  const submodulesBefore = await submoduleCommits(git, req.worktree)
  // What a rejected repair's own git commands recorded in a clone's cache is cleared with the
  // PR's failure (`RerereCache.clear`).
  let res: RepairResult
  try {
    res = await repair(req)
  } catch (e) {
    return { ok: false, reason: `repair (${req.kind}) threw: ${errorLine(e)}` }
  }
  const rejected = (why: string): { ok: false; reason: string } => {
    return {
      ok: false,
      reason: `repair (${req.kind}) ${why}${res.note === '' ? '' : ` — ${res.note}`}`,
    }
  }

  const headAfter = await git.resolveRef('HEAD')
  if (headAfter !== headBefore) {
    return rejected(`moved HEAD from ${headBefore ?? 'nothing'} to ${headAfter ?? 'nothing'}`)
  }
  const created = [...(await refNames(git))].filter((r) => !refsBefore.has(r))
  if (created.length > 0) return rejected(`created refs: ${created.join(', ')}`)
  if (!res.ok) return rejected('gave up')
  const moved = touchedSince(submodulesBefore, await submoduleCommits(git, req.worktree))
  if (moved.length > 0) {
    return rejected(`changed the submodule ${moved.join(', ')}, which has to be settled by hand`)
  }
  // Only what the repair wrote. Output from a rebuild that ran earlier is not its fault.
  const touched = [
    ...new Set([...req.paths, ...touchedSince(dirtyBefore, await dirtyFiles(git, req.worktree))]),
  ]
  if (touched.length === 0) return { ok: true, note: res.note, session: res.session }
  // A file that already had marker-like lines at HEAD (a fixture, a doc) is
  // not a conflict the repair left behind. Only a `conflict` repair is
  // responsible for such files. HEAD is the commit before the repair (checked
  // unmoved above).
  // Markers as long as each file's `conflict-marker-size` asks for.
  const sizes = await markerSizes(git, touched)
  const markedAtHead = async (p: string): Promise<boolean> => {
    const content = await git.showAtRev('HEAD', p)
    return content !== null && conflictMarker(sizes.get(p)).test(content)
  }
  const marked: string[] = []
  for (const p of touched) {
    if (!hasConflictMarkers(join(req.worktree, p), sizes.get(p))) continue
    if (req.kind === 'conflict' || !(await markedAtHead(p))) marked.push(p)
  }
  if (marked.length > 0) return rejected(`left conflict markers in ${marked.join(', ')}`)
  // Intent-to-add puts new files in `git diff`, so `--check` sees them too.
  const untracked = await git.lsFiles({ others: true, excludeStandard: true, paths: touched })
  if (untracked.length > 0) await git.add(untracked, { intentToAdd: true })
  const check = await git.diffCheck({ paths: touched })
  if (!check.ok) return rejected(`left \`git diff --check\` errors: ${firstLine(check.output)}`)
  return { ok: true, note: res.note, session: res.session }
}

/**
 * Put the message of the commit a rebase stopped at back to the commit's own. git wrote it before
 * the session's `commit.cleanup` applied, so its list of conflicts has no scissors line above it,
 * and a recent git (2.56, not 2.43) would keep the list in the commit. Later stops are the
 * session's. It goes in the file `rebase --continue` reads and in the one `git commit` does, and
 * git writes both, so that a message that is not valid UTF-8 is not decoded on the way.
 */
async function restoreMessage(git: AsyncGit, worktree: string): Promise<void> {
  const encoding = (await git.configGet('i18n.commitEncoding')) ?? 'UTF-8'
  for (const name of ['rebase-merge/message', 'MERGE_MSG']) {
    const file = resolve(worktree, await git.gitPath(name))
    const how = ['--no-show-signature', `--encoding=${encoding}`, '--format=format:%B']
    await git.rawChecked(['log', '-1', ...how, `--output=${file}`, 'REBASE_HEAD'])
  }
}

/**
 * Give the rebase stopped in `req.worktree` to one repair, which finishes it with git, and accept
 * the history it leaves only when `checkHandoff` does. `env` is its git environment
 * (`integrationEnv` with {@link HANDOFF_SESSION}): hooks off, and rerere as for any other stop.
 */
async function handOver(
  git: AsyncGit,
  repair: Repair,
  req: RepairRequest,
  maxStops: number,
  env: Record<string, string>,
): Promise<{ ok: true; note: string; stops: number } | { ok: false; reason: string }> {
  let plan: Awaited<ReturnType<typeof planHandoff>>
  try {
    plan = await planHandoff(git, req.worktree, scratchBranch(req.worktree))
    if (!('problem' in plan)) await restoreMessage(git, req.worktree)
  } catch (e) {
    return { ok: false, reason: `the rebase cannot be handed over: ${errorLine(e)}` }
  }
  if ('problem' in plan) {
    return { ok: false, reason: `the rebase cannot be handed over: ${plan.problem}` }
  }
  let res: RepairResult
  try {
    res = await repair({ ...req, handoff: { maxStops, env: { ...env, GIT_EDITOR: 'true' } } })
  } catch (e) {
    return { ok: false, reason: `handoff threw: ${errorLine(e)}` }
  }
  const said = res.note === '' ? '' : ` — ${res.note}`
  if (!res.ok) return { ok: false, reason: `handoff gave up${said}` }
  let check: Awaited<ReturnType<typeof checkHandoff>>
  try {
    // What will be pushed is what is checked and verified, not what the session left beside it.
    if (!(await git.repoState()).rebasing) {
      await git.resetHard('HEAD')
      await git.clean({ directories: true, nested: true })
    }
    check = await checkHandoff(git, plan, maxStops, async (rev, paths) => {
      const sizes = await markerSizes(git, paths)
      const marked: string[] = []
      for (const p of paths) {
        const content = await git.showAtRev(rev, p)
        if (content !== null && conflictMarker(sizes.get(p)).test(content)) marked.push(p)
      }
      return marked
    })
  } catch (e) {
    return { ok: false, reason: `handoff could not be checked: ${errorLine(e)}` }
  }
  if (!check.ok) return { ok: false, reason: `handoff ${check.why}${said}` }
  const beside =
    check.beside.length === 0
      ? ''
      : `also changed in the conflicted commits, outside their conflicts: ${check.beside.join(', ')}`
  return {
    ok: true,
    note: [res.note, beside].filter((s) => s !== '').join('; '),
    stops: check.stops,
  }
}

/**
 * Commit what a `verify-failed` repair changed, on top of the update. `env` is the run's
 * `integrationEnv`, so outside a clone this commit, like the others, runs with rerere off.
 */
async function commitRepair(
  git: AsyncGit,
  target: UpdateTarget,
  note: string,
  env: Record<string, string>,
): Promise<void> {
  await stageAll(git)
  // A repair that changed nothing (for a flaky check, say) still gets its re-run.
  if ((await git.diffNameOnly({ cached: true })).length === 0) return
  await git.commit({
    message: `Fix verify after updating ${target.head} onto ${target.base}`,
    body: note === '' ? 'Changes made by the pr-update repair.' : note,
    noVerify: true,
    env,
  })
}

/** One PR's outcome as a short line for a report. */
export function describeOutcome(o: UpdateOutcome): string {
  switch (o.status) {
    case 'up-to-date':
      return 'already up to date'
    case 'updated': {
      if (o.declined !== undefined) return o.declined
      if (!o.pushed) return 'would update'
      const notes = [
        ...(o.strategyFallback !== undefined ? ['rebase fell back to merge'] : []),
        ...(o.resolved.length > 0 ? [`resolved ${o.resolved.length}`] : []),
        ...(o.replayed !== undefined && o.replayed.length > 0
          ? [`replayed ${o.replayed.length} by rerere`]
          : []),
        ...(o.repaired ?? []).map((r) => `repaired ${r.kind}`),
      ]
      return `updated${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`
    }
    case 'conflict':
      return `needs a human: ${o.needsHuman.map((c) => `${c.path} (${c.why})`).join(', ')}`
    case 'failed':
      return o.reason
  }
}

/**
 * `updateAll`'s hold on a managed clone whose lock the run took before the survey
 * (`ManagedClones.provide`).
 * - `added` lets the lock go once the run worktree is recorded in the clone, so the lock covers
 *   the survey's fetch, the removal of a killed run's worktree and `worktree add`. With no
 *   targets, after a signal, or when the worktree cannot be set up, there is no worktree, and it
 *   is called at once.
 * - `keeping` takes it back to keep a failed PR's run worktree, `worktree`, where it is and add
 *   the run a new one (`ManagedClones.keeping`); false, with nothing done, when it cannot be had.
 * - `removing` takes it back to remove the run worktree `worktree` and its scratch branch, and
 *   leaves both, with a note, when it cannot be had (`ManagedClones.removing`).
 *
 * Taking it back waits only in `update --apply` and only when the run holds no other clone's
 * lock.
 */
export interface CloneLock {
  added: () => void
  keeping: (worktree: string, keep: () => void) => boolean
  removing: (worktree: string, remove: () => void) => void
}

/**
 * A new run worktree path beside `root`, for the run to go on in after `root` is kept: the
 * `<pid>.<time>` of this process now, so a prune reads it as this run's, one later when that is
 * taken. A `root` of another shape (a test's) gets `-<n>` added instead.
 */
function nextRunRoot(root: string): string {
  const dir = dirname(root)
  if (!RUN_NAME.test(basename(root))) {
    let n = 1
    while (existsSync(`${root}-${n}`)) n += 1
    return `${root}-${n}`
  }
  let at = Math.max(Date.now(), Number(basename(root).split('.')[1]) + 1)
  while (existsSync(join(dir, `${process.pid}.${at}`))) at += 1
  return join(dir, `${process.pid}.${at}`)
}

/** Why a PR was not tried once the host was signalled. */
const stoppedBy = (signal: NodeJS.Signals): string => `the run was stopped by ${signal}`

/**
 * Update a list of PRs in one temporary worktree.
 *
 * `targets` must already be in dependency order (the survey's topological
 * sort), because a stack updated child first is work that gets redone.
 *
 * The worktree is created detached at the first target's base and removed in
 * a `finally`, so an exception anywhere still leaves no stray checkout and no
 * registered worktree. The scratch branch is deleted with it. When it cannot be
 * set up, every target fails with the reason (`unrecorded`), and `updateAll`
 * returns those results instead of throwing.
 */
export async function updateAll(
  git: Git,
  targets: readonly UpdateTarget[],
  settings: UpdateSettings,
  runVerb: RunVerb,
  opts: {
    apply: boolean
    /**
     * Where the run worktree is added. Name its folder `${process.pid}.${Date.now()}`, as the CLI
     * does: a tree of any other name is not a run's, so nothing cleans it up after a kill, and one
     * named for this process with a time more than 10 minutes before the process started counts
     * as a dead run's, which a concurrent `updateAll` in this repository can remove.
     */
    worktreeRoot: string
    /**
     * The client the run's git steps are awaited on: `worktree add` and everything inside the
     * worktree, the push included. Bind it to the repository `git` is bound to, with the same
     * environment. Absent, they run on `git`, and each one blocks the event loop. `git` does the
     * rest either way: keeping a failed PR's worktree, and removing worktrees and scratch
     * branches, which run under a clone's lock ({@link CloneLock}).
     */
    gitAsync?: AsyncGit | undefined
    onResult?: (r: UpdateResult) => void
    /**
     * Receives each PR left alone because another run holds its branch's lease, or, under
     * `skipOnLeaseError`, because the lease could not be taken, and each PR the run did not reach
     * because it stopped early (a forwarded signal, or no worktree to go on in).
     */
    onSkip?: (s: { repo: string; number: number; head: string; reason: string }) => void
    /**
     * When the lease cannot be taken (its remote refuses the ref, say), skip that PR with the
     * error as the reason and go on, instead of ending the run. Set for a target other than the
     * project root, whose record lives on its own remote.
     */
    skipOnLeaseError?: boolean | undefined
    /**
     * Which worktrees of `git`'s repository the run may clean up, and how it forgets one it
     * removed. Defaults to {@link PRUNE_ALL} (see `./registrations.ts`).
     */
    records?: WorktreeRecords | undefined
    /**
     * Called before each target, with the results so far: the target to
     * run, possibly adjusted, or null to leave it out. A restack run uses it
     * to integrate a child onto the head its parent just got, or to hold the
     * child back when the parent was not updated.
     */
    prepare?: (target: UpdateTarget, done: readonly UpdateResult[]) => UpdateTarget | null
    /**
     * Set to keep the worktree of a PR that ended `conflict`, or `failed` other than `unrecorded`,
     * where it is, as evidence, with its record in `place` (see `./kept.ts`). The run goes on in a
     * new one beside it.
     */
    keepFailed?: { place: KeptPlace }
    /** Set when `git`'s repository is a managed clone whose lock the run holds (see {@link CloneLock}). */
    lock?: CloneLock | undefined
  },
): Promise<UpdateResult[]> {
  const results: UpdateResult[] = []
  // Nothing to do in the clone, so no worktree to add: its lock goes now.
  if (targets.length === 0) {
    opts.lock?.added()
    return results
  }
  // The host was signalled before this repository's turn: no worktree either, since adding one
  // would use up the little time the runs under way have to clean up.
  const signalled = forwardedSignal()
  if (signalled !== undefined) {
    opts.lock?.added()
    const reason = `not updated: ${stoppedBy(signalled)}`
    for (const { repo, number, head } of targets) opts.onSkip?.({ repo, number, head, reason })
    return results
  }

  const records = opts.records ?? PRUNE_ALL
  const start = trackingRef(settings.remote, targets[0]!.base)
  try {
    releaseStaleScratch(git, records)
    // The folders above the worktree are made here, not by git, which would make them under the
    // umask: a prune refuses a folder someone else can write to.
    mkdirSync(dirname(opts.worktreeRoot), { recursive: true, mode: FOLDER_MODE })
    // Held before the add, which is awaited: until git is done the tree is this run's already.
    holdRunTree(opts.worktreeRoot)
    await (opts.gitAsync ?? awaited(git)).worktreeAdd(opts.worktreeRoot, {
      detach: true,
      startPoint: start,
    })
  } catch (e) {
    letGoRunTree(opts.worktreeRoot)
    // This repository has no run worktree (a base ref that is not there, say), so none of its
    // PRs can be tried. Each fails with the reason, and the caller goes on to its next
    // repository: one stuck repository must not end the run. The failure says nothing about the
    // PRs, so it is not recorded against them, and with no worktree the clone's lock goes now.
    opts.lock?.added()
    const reason = `the run worktree could not be set up: ${errorLine(e)}`
    for (const target of targets) {
      const result: UpdateResult = {
        ...target,
        outcome: { status: 'failed', reason, unrecorded: true },
      }
      results.push(result)
      opts.onResult?.(result)
    }
    return results
  }
  // Again now that the folder is there, so it is held by its real path too.
  holdRunTree(opts.worktreeRoot)
  // The run's worktree now: a new one after each PR kept in the one before.
  let root = opts.worktreeRoot
  // The steps inside the worktree are awaited; `git` itself makes, keeps and removes worktrees.
  const steps = opts.gitAsync ?? awaited(git)
  let wt = steps.at(root)
  // Whether `root` is still the run's to remove: a kept tree is not, once its keep succeeded.
  let ownsRoot = true
  // Set when the run stops early, to why: the rest of the PRs are not attempted.
  let stopped: string | undefined
  let cache: RerereCache | null = null
  try {
    // Taken once the worktree is there, and while the run still holds the clone's lock, before
    // anything here integrates: no PR replays what a killed run, or an earlier one, recorded,
    // nor what a run that holds the cache now records.
    cache = rerereOn(settings, opts.apply) ? takeRerere(git) : null
    opts.lock?.added()
    try {
      for (const planned of targets) {
        // The host was signalled and is stopping: update no further PR.
        const signal = forwardedSignal()
        if (signal !== undefined) stopped ??= stoppedBy(signal)
        if (stopped !== undefined) {
          opts.onSkip?.({
            repo: planned.repo,
            number: planned.number,
            head: planned.head,
            reason: `not updated: ${stopped}`,
          })
          continue
        }
        const target = opts.prepare === undefined ? planned : opts.prepare(planned, results)
        if (target === null) continue
        // A rehearsal never takes a lease: it pushes nothing.
        let grant
        try {
          grant = opts.apply
            ? settings.lease?.acquire({ head: target.head, pr: target.number })
            : undefined
        } catch (e) {
          if (opts.skipOnLeaseError !== true) throw e
          opts.onSkip?.({
            repo: target.repo,
            number: target.number,
            head: target.head,
            reason: errorLine(e),
          })
          continue
        }
        if (grant !== undefined && !grant.ok) {
          opts.onSkip?.({
            repo: target.repo,
            number: target.number,
            head: target.head,
            reason: `another pr-update run is updating this branch (${grant.holder})`,
          })
          continue
        }
        let outcome: UpdateOutcome
        try {
          outcome = await updateOneIn(wt, target, settings, runVerb, {
            apply: opts.apply,
            worktree: root,
            cache: cache ?? undefined,
          })
        } finally {
          grant?.release()
        }
        const ran = 'strategyFallback' in outcome ? 'merge' : target.strategy
        const result: UpdateResult = { ...target, strategy: ran, outcome }
        const place = opts.keepFailed?.place
        if (
          place !== undefined &&
          (outcome.status === 'conflict' || (outcome.status === 'failed' && !outcome.unrecorded))
        ) {
          // The keep and the new run worktree are one change to the clone: a prune between them
          // would find no run worktree and could remove the clone.
          const kept = root
          const keep = (): void => {
            try {
              result.keptWorktree = keepWorktree(
                git,
                place,
                kept,
                target,
                outcome.status === 'failed' ? outcome.verifyLog : undefined,
              ).path
            } catch (e) {
              result.keepError = errorLine(e)
              return
            }
            // The kept tree is the record's now, never the run's to clean up, and its scratch
            // branch is free to go.
            ownsRoot = false
            letGoRunTree(kept)
            git.try.deleteBranch(scratchBranch(kept), { force: true })
            const next = nextRunRoot(kept)
            try {
              git.worktreeAdd(next, { detach: true, startPoint: start })
              holdRunTree(next)
            } catch (e) {
              result.keepError =
                `kept at ${kept}, but the next run worktree could not be added (${errorLine(e)}), ` +
                "so the run's other PRs in this repository were not updated"
              stopped = 'the next run worktree could not be added'
              return
            }
            root = next
            wt = steps.at(root)
            ownsRoot = true
          }
          if (opts.lock === undefined) keep()
          else if (!opts.lock.keeping(kept, keep)) {
            result.keepError = "mirror busy: another pr-update run holds the clone's lock"
          }
        }
        results.push(result)
        // Reported as each PR finishes, not only at the end. A run over fifty
        // PRs takes minutes, and a caller showing progress needs each result.
        opts.onResult?.(result)
      }
    } finally {
      // Order matters. The scratch branch is checked out in the worktree, and
      // git refuses to delete a branch a worktree holds. Removing the worktree
      // releases it. Each step uses `try`, so a failure in one still lets the
      // others run. A stray worktree is worse than a stray branch, and both are
      // worse than an exception here hiding the real one.
      const remove = (): void => {
        const left = removeWorktree(git, root, records)
        if (left !== undefined) {
          const last = results.at(-1)
          if (last !== undefined) last.worktreeLeft = left
          return
        }
        git.try.deleteBranch(scratchBranch(root), { force: true })
      }
      // When the run's last worktree was kept, nothing of the run's is left to remove.
      if (ownsRoot) {
        if (opts.lock === undefined) remove()
        else opts.lock.removing(root, remove)
      }
    }
  } finally {
    // On every way out once the worktree is there, a cleanup above that throws included, so a
    // later run in this process gets the cache and does not read the tree as live.
    letGoRunTree(root)
    // The cache lives for one run.
    cache?.release()
  }
  return results
}

/**
 * Remove a worktree that a killed run left on a scratch branch (`isScratchBranch`: one named
 * `<WORK_BRANCH>-<run folder>`), and the branch itself. Without this, scratch branches and
 * worktrees pile up. Only a tree named `<pid>.<time>` is a run's, and it is removed only when that
 * run is over by prune's rule (`isRunning` over `runAlive`): no process has the pid, or the
 * process with it started more than `RUN_START_MARGIN_MS` after the time. A tree of any other name
 * stays, as prune leaves it, and so does one `records` does not count as the run's. One git will
 * not remove (a locked one) stays, and so does its branch, which it has checked out.
 */
function releaseStaleScratch(git: Git, records: WorktreeRecords): void {
  const stale = git.worktrees().filter((w) => {
    const run = RUN_NAME.exec(basename(w.path))
    return (
      isScratchBranch(w.branch) && records.owns(w.path) && run !== null && !isRunning(run, runAlive)
    )
  })
  for (const w of stale) removeWorktree(git, w.path, records)
  for (const w of stale) if (w.branch) git.try.deleteBranch(w.branch, { force: true })
}

/** Run-level totals, for the closing line of a report. */
export function tally(results: readonly UpdateResult[]): Record<string, number> {
  const counts = { updated: 0, 'up-to-date': 0, conflict: 0, failed: 0 }
  for (const r of results) counts[r.outcome.status] += 1
  return counts
}
