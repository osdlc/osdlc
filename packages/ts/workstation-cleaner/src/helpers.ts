/**
 * Small helpers the core and the plugins share: reading what a program
 * printed, wording, objections, and the check a plugin makes again right
 * before it deletes a candidate.
 */

import { realpathSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { failureText, firstLine, type CommandResult } from '@osdlc/command-seam'

import { core, ExplainedError, type Explanation } from './explain.ts'
import type { Candidate, Ctx, Objection, PathCandidate } from './types.ts'

/**
 * Why the run `r`, which failed, failed: `how` it ended (`exit N`, `did not
 * run` when it never started, or `stopped before it exited (reason)`), and
 * `said`, the first line it printed, or `''`.
 */
export function runFailure(r: CommandResult): { how: string; said: string } {
  const how =
    r.neverExited !== true
      ? `exit ${r.exitCode}`
      : r.reason === 'spawn'
        ? 'did not run'
        : `stopped before it exited (${r.reason ?? 'unknown'})`
  return { how, said: firstLine(failureText(r, { both: true })) }
}

/** Whether `v`, read from JSON, is an object and not a list. */
export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Orders by `name`, by code unit. */
export const byName = (a: { name: string }, b: { name: string }): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0

/** `v` when it is a string, else `''`. */
export const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** `v` when it is a finite number, else 0. */
export const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** `path`'s real path as the filesystem spells it, or `path` as given when it does not resolve. */
export const realOr = (path: string): string => {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

/**
 * `path`'s real path, or, where it does not resolve, that of the nearest folder
 * above it that does with the rest of `path` after it: what is gone still
 * compares through the links above it. By `realpathSync.native`, not
 * `nodeGuard.realPath`, which keeps the case `path` is written in where the
 * filesystem ignores case: the editors' paths are compared in the disk's (see {@link realOr}).
 */
export function realAbove(path: string): string {
  let rest = ''
  for (let at = path; ; at = dirname(at)) {
    try {
      return join(realpathSync.native(at), rest)
    } catch {
      if (dirname(at) === at) return path
      rest = join(basename(at), rest)
    }
  }
}

/**
 * Whether `path` is `dir` or below it, by their names as given: no real paths,
 * so a link is not followed (see `within` in `./roots.ts` for that).
 */
export const isUnder = (path: string, dir: string): boolean =>
  path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep)

/** What was thrown, as a sentence. */
export const errorText = (err: unknown): string =>
  err instanceof Error ? err.message : String(err)

/** Why a program that did not exit 0 failed: what it printed, why it never ran, or its exit status. */
export const failureReason = (r: CommandResult): string =>
  failureText(r) || r.error || `exit ${r.exitCode}`

/** `hours` for a sentence, in tenths rounded down, so it never says more than was measured. */
export const hoursText = (hours: number): string => String(Math.floor(hours * 10) / 10)

/** Builds the objections of the plugin `by`. */
export const objector =
  (by: string) =>
  (
    c: Pick<Candidate, 'id'>,
    level: Objection['level'],
    code: string,
    reason: string,
    explain?: Explanation,
  ): Objection => ({
    by,
    candidate: c.id,
    level,
    code,
    reason,
    ...(explain === undefined ? {} : { explain }),
  })

/** Whether `c` is a git plugin's worktree row. */
export const isGitWorktree = (c: Candidate): c is PathCandidate =>
  c.kind === 'worktree' && c.owner === 'git' && c.path !== undefined

/** A candidate and what a refusal of it rests on. */
export interface Row {
  candidate: Candidate
  /** Each becomes a `refuse` objection by the owner. */
  blockers: Array<{ code: string; reason: string; explain?: Explanation | undefined }>
}

export const objectionsTo = (owner: string, row: Row): Objection[] =>
  row.blockers.map((b) => objector(owner)(row.candidate, 'refuse', b.code, b.reason, b.explain))

/**
 * Throws unless `c` may still be deleted as the plan ran it, judged by `now`,
 * the row its owner finds for it when it looks again right before the delete:
 * still proposed and refused by nothing, and, when the plan had it measured
 * and idle, so now. A held or unmeasured `c` ran because a person picked or
 * allowed it, so it may still be so.
 */
export function checkAgain(c: Candidate, now: Row | undefined): asserts now is Row {
  const what = c.path ?? c.ref
  if (now === undefined) {
    const text = `${what} is no longer a candidate`
    throw new ExplainedError(text, core('step:no-longer-candidate', text))
  }
  if (now.blockers.length > 0) {
    const reasons = now.blockers.map((b) => b.reason).join(', ')
    const first = now.blockers.find((b) => b.explain !== undefined)?.explain
    throw new ExplainedError(
      `${what} is refused: ${reasons}`,
      first === undefined
        ? core('step:refused-now', reasons)
        : { ...first, title: `Refused at delete time: ${first.title}` },
    )
  }
  if (now.candidate.unmeasured === true && c.unmeasured !== true) {
    const text = `${what} could not be measured idle in the time budget now`
    throw new ExplainedError(text, core('step:unmeasured-now', text))
  }
  if (now.candidate.held === true && c.held !== true) {
    const text = `${what} is no longer idle`
    throw new ExplainedError(text, now.candidate.heldBecause ?? core('step:in-use-now', text))
  }
}

/** The home folder `HOME` names, or the process's, without a trailing slash, as `~` expands. */
export const homeFrom = (home: string | undefined): string =>
  (home ?? homedir()).replace(/(.)\/+$/, '$1')

/**
 * The account's own home folder, from its password entry (on Windows, its
 * profile folder), which `HOME` and `USERPROFILE` do not change; null when it
 * cannot be read.
 */
export function accountHome(): string | null {
  try {
    const home = userInfo().homedir
    return home === '' ? null : home
  } catch {
    return null
  }
}

/**
 * Whether `home` is the folder `account` names, by real path (macOS's `/var`
 * is `/private/var`), ignoring case on Windows. Never when `account` is null:
 * a home that cannot be checked counts as another one.
 */
export function isAccountHome(
  home: string,
  account: string | null,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (account === null || home === '') return false
  const norm = (path: string): string => {
    const real = resolve(realOr(path))
    return platform === 'win32' ? real.toLowerCase() : real
  }
  return norm(home) === norm(account)
}

/**
 * Whether `home` is the account's own, as {@link isAccountHome} tells it,
 * against `account`: a run's `accountHome`, the password entry's when that is
 * unset.
 */
export const atAccountHome = (home: string, account: string | null | undefined): boolean =>
  isAccountHome(home, account === undefined ? accountHome() : account)

/**
 * Whether a plugin may use `folder`, which a variable of the environment such
 * as `XDG_CACHE_HOME` names, for the run's `home`: when `home` is the
 * account's own, or `folder` sits in `home` by its real path. A throwaway
 * `HOME` inherits the real home's variables, and their folders are not its own.
 */
export const envFolderFits = (
  folder: string,
  home: string,
  account: string | null | undefined,
): boolean => atAccountHome(home, account) || isUnder(realAbove(folder), realAbove(home))

/** The time limit of a `discover` that walks or asks about many folders, for a plugin's `limits`. */
export const DISCOVER_LIMIT_MS = 10 * 60_000

/**
 * For a hook that works synchronously for long: between two pieces of work,
 * lets the hook's time limit fire when it has passed, and then throws.
 */
export async function yieldToLimit({ signal }: Pick<Ctx, 'signal'>): Promise<void> {
  // A timer rather than `setImmediate`: timers run in order, so a limit already past goes first.
  await sleep(0)
  signal.throwIfAborted()
}
