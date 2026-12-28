/**
 * The plan: a sweep's rows, each with a fingerprint of the evidence
 * its verdict rests on, and the options the sweep ran with. `check` sweeps
 * again with the same options and drops any row whose fingerprint moved.
 */

import { readFileSync } from 'node:fs'
import { z } from 'zod'

import { localPrDoubt } from './prs.ts'
import { PROVIDER_CHOICES } from './providers/types.ts'
import { headsMoved } from './submodules.ts'
import {
  judgedRemotes,
  ACTIONS,
  KINDS,
  RISKS,
  RepoCleanerError,
  VERDICTS,
  parseRowId,
  type RemoteInfo,
  type Row,
  type RowId,
  type Sweep,
} from './types.ts'
import { writeJsonAtomic } from './write-json.ts'

export const PLAN_VERSION = 3

/** A row id, `<kind>:<name>` with a name; shared by the plan and the receipt. */
export const RowIdSchema = z.custom<RowId>(
  (v) => typeof v === 'string' && (parseRowId(v)?.name ?? '') !== '',
  { message: 'expected <kind>:<name>' },
)

export const PlanRowSchema = z.object({
  id: RowIdSchema,
  /** The sweep's verdict when the plan was made. Without a pick, only `delete` rows run. */
  verdict: z.enum(VERDICTS),
  /** What deleting it does; null for a row that can never be deleted, kept so a pick of it is skipped with its reason. */
  action: z.enum(ACTIONS).nullable(),
  risks: z.array(z.enum(RISKS)),
  fingerprint: z.record(z.string(), z.unknown()),
  /**
   * A local branch's last commit date (ISO 8601), for a pick by age. Not part
   * of the fingerprint: the sha already fixes it. Absent for other rows, and
   * in a plan made before it was recorded.
   */
  lastCommit: z.string().optional(),
  /**
   * The time of the newest entry in a local branch's own reflog (ISO 8601): a
   * branch made or moved lately is in use, however old its last commit. Absent
   * for a branch with no reflog, for other rows, and in an older plan.
   */
  lastUsed: z.string().optional(),
  /**
   * The merged pull request the verdict rests on, git alone not proving the
   * work landed; null when it rests on none. Not part of the fingerprint, and
   * absent in a plan made before it was recorded.
   */
  restsOnPr: z.number().nullable().optional(),
})

export type PlanRow = z.infer<typeof PlanRowSchema>

export const PlanRepoSchema = z.object({
  root: z.string(),
  /** The remotes whose branches the sweep judged, by name; the re-check judges the same ones. */
  remotes: z.array(z.string()),
  /** The remotes the sweep fetched; the re-check fetches them too, so it judges against the same default branches. */
  fetched: z.array(z.string()),
  /**
   * The provider answered for the local rows with a whole listing, so a branch
   * with no pull request here has no open one. A record for the reader: `check`
   * judges on its own lookup. Absent in an older plan, which reads as false.
   */
  prsChecked: z.boolean().optional(),
  /**
   * The provider's current name for each remote's repository, by remote name,
   * where the sweep was given one: how `clean` knows two checkouts for one
   * repository after a rename. Absent when it was given none, and in plans
   * from before it existed; remotes are then matched by their URLs.
   */
  canonical: z.record(z.string(), z.string()).optional(),
  rows: z.array(PlanRowSchema),
})

export type PlanRepo = z.infer<typeof PlanRepoSchema>

export const PlanSchema = z.object({
  version: z.literal(PLAN_VERSION),
  createdAt: z.string(),
  /** What was swept; the re-check sweeps the same. `SweptWith` is this object's type. */
  options: z.object({
    only: z.array(z.enum(KINDS)),
    /** The remotes asked for: a name, `''` for the default remote, `*` for every remote. */
    remotes: z.array(z.string()),
    /** Fetch before judging local rows. */
    fetch: z.boolean(),
    offline: z.boolean(),
    against: z.string().nullable(),
    provider: z.enum(PROVIDER_CHOICES),
    branch: z.string().nullable(),
    /** Only one's own remote branches were kept; absent when not asked. */
    mine: z.boolean().optional(),
    /** Only these people's remote branches were kept, logins and emails lower-cased; absent when none. */
    authors: z.array(z.string()).optional(),
  }),
  repos: z.array(PlanRepoSchema),
})

export type Plan = z.infer<typeof PlanSchema>

/**
 * The evidence a row's verdict rests on. Every row: the default branch it was
 * judged against. A branch: its sha and its PR's number and state. A worktree:
 * HEAD, branch, how much unlanded work it holds, whether its lock was stale,
 * whether it is on disk, each submodule's state, the remote branches that
 * hold HEAD, what only its git dir holds, and the newest entries of the HEAD
 * reflogs, so a lock taken or revived after planning, a directory that came back,
 * a submodule that changed, a rebase begun since, or a HEAD that moved and came
 * back, drops the row.
 */
export function fingerprint(row: Row): Record<string, unknown> {
  if (row.kind === 'worktree') {
    const e = row.evidence
    return {
      head: e.head,
      branch: e.branch,
      dirtyFiles: e.dirtyFiles ?? null,
      unpushedCommits: e.unpushedCommits ?? null,
      staleLock: e.staleLock ?? null,
      // Prune or remove: a directory that came back between plan and run
      // must not turn a prune into a remove.
      onDisk: e.onDisk ?? null,
      // Their reflogs are in `headReflogs`, and `unpushedCommits` says what the tags mean.
      submodules:
        e.submodules?.map((s) => ({ ...s, headReflog: undefined, fetchedTags: undefined })) ?? null,
      // A submodule directory removed after the plan makes plain `worktree remove` refuse.
      missingSubmodules: e.missingSubmodules ?? null,
      recoverableFrom: e.recoverableFrom ?? null,
      operations: e.operations ?? null,
      // `unknown`, since null is what a row without any has.
      reflogOnlyCommits: e.reflogOnlyCommits === null ? 'unknown' : (e.reflogOnlyCommits ?? null),
      landedAgainst: e.landedAgainst ?? null,
      headReflogs: [e, ...(e.submodules ?? [])].map((at) => at.headReflog ?? null),
    }
  }
  const e = row.evidence
  return {
    sha: e.sha,
    prNumber: e.pr?.number ?? null,
    prState: e.pr?.state ?? null,
    landedAgainst: e.landedAgainst ?? null,
  }
}

/** The number of the merged PR `row`'s verdict rests on, or null when git alone gives the same one. */
export function restsOnPr(row: Row): number | null {
  const { pr, landingCheck } = row.evidence
  if (pr === undefined || provenByAncestry(row)) return null
  return pr.proof === 'exact-head' || landingCheck === 'head-moved' ? pr.number : null
}

/** The branch's tip is on the default branch, so no pull request is needed to say it landed. */
function provenByAncestry(row: Row): boolean {
  return row.kind !== 'worktree' && row.evidence.ancestorOfRemoteMain === true
}

/**
 * Whether the evidence `planned` rests on moved: `row` is the same row now. A
 * pull request that came or went between the two, because a lookup answered
 * once and not the other time, counts only when a verdict rests on it, or when
 * it is or was open: an open one says the work is still in flight.
 */
export function movedSince(planned: PlanRow, row: Row): boolean {
  const was = planned.fingerprint
  const now = fingerprint(row)
  if (sameFingerprint(was, now)) return false
  if (!sameFingerprint({ ...was, ...NO_PR }, { ...now, ...NO_PR })) return true
  if (was['prState'] === 'OPEN' || now['prState'] === 'OPEN') return true
  if (provenByAncestry(row)) return false
  // A plan that does not say: a merged PR may have been all a `delete` had.
  const rested =
    planned.restsOnPr === undefined
      ? planned.verdict === 'delete' && was['prState'] === 'MERGED'
      : planned.restsOnPr !== null
  return rested || restsOnPr(row) !== null
}

const NO_PR = { prNumber: null, prState: null }

/**
 * Equal fingerprints, treating a missing key as null. `a` is the earlier one:
 * of the HEAD reflogs' newest entries, one that is new in `b` counts, and one
 * that is gone does not, since `git gc` expires them. Nor do they count when `a`
 * does not have them, as in a plan of an older version.
 */
export function sameFingerprint(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (key === 'headReflogs') {
      const [was, now] = [a[key], b[key]]
      if (was === undefined) continue
      if (!Array.isArray(was) || !Array.isArray(now) || was.length !== now.length) return false
      if (now.some((moves, i) => headsMoved(was[i], moves))) return false
      continue
    }
    if (JSON.stringify(a[key] ?? null) !== JSON.stringify(b[key] ?? null)) return false
  }
  return true
}

/**
 * The rows of `rows` as a plan holds them: every one. Without a pick only those
 * with an action run; the rest are there so a pick of one is skipped with its
 * reason rather than refused as unknown.
 */
function planRows(rows: readonly Row[]): PlanRow[] {
  return rows.map((row) => ({
    id: row.id,
    verdict: row.verdict,
    action: row.action,
    risks: row.risks,
    fingerprint: fingerprint(row),
    ...(row.kind === 'branch' ? { lastCommit: row.evidence.lastCommit } : {}),
    ...(row.kind === 'branch' && row.evidence.lastUsed !== undefined
      ? { lastUsed: row.evidence.lastUsed }
      : {}),
    restsOnPr: restsOnPr(row),
  }))
}

/** True when `row` could run without being picked by name: it has an action and is not blocked. */
export function runnable(row: Pick<PlanRow, 'action' | 'verdict'>): boolean {
  return row.action !== null && row.verdict !== 'blocked'
}

/** A plan of `sweep`: every row, in every repository it read. */
export function plan(sweep: Sweep, now: Date = new Date()): Plan {
  return {
    version: PLAN_VERSION,
    createdAt: now.toISOString(),
    options: { ...sweep.options },
    repos: sweep.repos.flatMap((s) =>
      s.repo === null
        ? []
        : [
            {
              root: s.repo.root,
              remotes: judgedRemotes(s.repo).map((r) => r.name),
              fetched: s.repo.fetchedRemotes,
              prsChecked: localPrDoubt(s.repo, sweep.options.provider) === null,
              ...canonicalNames(s.repo.remotes),
              rows: planRows(s.rows),
            },
          ],
    ),
  }
}

/** The plan's `canonical` for `remotes`: nothing when no provider named one. */
function canonicalNames(remotes: readonly RemoteInfo[]): Pick<PlanRepo, 'canonical'> {
  const named = remotes.flatMap((r) => (r.canonical == null ? [] : [[r.name, r.canonical]]))
  return named.length === 0 ? {} : { canonical: Object.fromEntries(named) }
}

/** A UTC timestamp safe in a file name, e.g. `2026-10-04T12-30-05-123Z`. */
export function fileStamp(d: Date): string {
  return d.toISOString().replace(/[:.]/g, '-')
}

export function writePlan(path: string, plan: Plan): void {
  writeJsonAtomic(path, plan)
}

/**
 * Parse a plan's JSON text. `source` names where it came from, for the error.
 * A plan of another version is refused, not translated: sweep again.
 *
 * @throws RepoCleanerError (`bad-plan`)
 */
export function parsePlan(text: string, source: string): Plan {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    throw new RepoCleanerError(
      'bad-plan',
      `cannot read plan ${source}: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
  const version = (raw as { version?: unknown } | null)?.version
  if (version !== PLAN_VERSION) {
    throw new RepoCleanerError(
      'bad-plan',
      `plan ${source} is version ${JSON.stringify(version ?? null)}; this repo-cleaner reads version ${PLAN_VERSION}. Sweep again to make a new plan`,
    )
  }
  const parsed = PlanSchema.safeParse(raw)
  if (!parsed.success) {
    throw new RepoCleanerError('bad-plan', `bad plan ${source}: ${parsed.error.message}`)
  }
  return parsed.data
}

/** @throws RepoCleanerError (`bad-plan`) */
export function readPlan(path: string): Plan {
  let text: string
  try {
    text = readFileSync(path, 'utf-8')
  } catch (err) {
    throw new RepoCleanerError(
      'bad-plan',
      `cannot read plan ${path}: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
  return parsePlan(text, path)
}
