/**
 * What a person approved for a clean, and resolving it against a plan: the
 * rows selected or picked, the rows spared, and the risks allowed. `checkApproval`
 * refuses what can be refused before anything is swept; `resolveApproval`
 * names each reference's one plan row.
 */

import { realpathSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'

import type { Plan } from './plan.ts'
import {
  KINDS,
  RISKS,
  RepoCleanerError,
  parseRowId,
  type Kind,
  type Risk,
  type RowId,
  type SweptWith,
} from './types.ts'
import { globRegExp } from './util.ts'

/** A risk allowed for every row (`row` absent), or for one row. */
export interface Allow {
  risk: Risk
  /** A row id or bare name, resolved as a pick is, or a row already resolved. */
  row?: string | Resolved | undefined
}

/**
 * What a person approved. Rows are named by id (`branch:feat/x`), or by a
 * bare name or path when only one plan row has it.
 *
 *   `select` work on exactly these rows, whatever their verdict, instead of
 *            the default: every `delete` row. For a checklist (`-i`) or a host
 *            that chose the rows itself.
 *   `pick`   also run these rows: a `review` row, or a `keep` row with an
 *            action, runs only when picked or selected.
 *   `spare`  leave these rows alone: a row id; a bare name, which is every
 *            row of that name, the remote branches and worktrees of that
 *            branch included, and nothing where no row has it; or a glob
 *            (`release/*`, `remote:origin/tmp-*`) matched against row names
 *            and the branch a remote row or worktree is of. A remote branch
 *            named in full (`remote:origin/x` or `origin/x`) is still checked,
 *            and the run stops if it moved or is gone since the plan.
 *   `allow`  the risks a row's action may carry.
 *   `pickReviewBefore`
 *            also run every `review` local branch last committed to, and
 *            last moved, before this time; see {@link pickedByAge}. Spared
 *            rows are left out, and risks still need `allow`. So does a
 *            branch whose pull requests could not be checked: it needs
 *            `confirm-open-pr`.
 */
export interface Approval {
  /** Row names, or rows already resolved: a checklist names each by its repository. */
  select?: readonly (string | Resolved)[] | undefined
  pick?: readonly string[] | undefined
  spare?: readonly string[] | undefined
  allow?: readonly (Risk | Allow)[] | undefined
  pickReviewBefore?: Date | undefined
}

/** A row reference resolved to one plan row. */
export interface Resolved {
  repo: string
  id: RowId
}

/** A row picked by its age, with the dates it was picked for: the later one is its age. */
export interface PickedByAge extends Resolved {
  lastCommit: string
  /** The newest entry of the branch's own reflog, when it has one. */
  lastUsed?: string | undefined
}

/** An approval with every row resolved to its plan row. */
export interface ResolvedApproval {
  /** Null for the default selection: every `delete` row. */
  select: Resolved[] | null
  pick: Resolved[]
  /**
   * Picked by `pickReviewBefore`, less the rows spared or picked by name. Each
   * runs only while the re-check still judges it `review` (or `delete`).
   * Absent reads as none, so an approval built by hand need not list it.
   */
  aged?: PickedByAge[] | undefined
  /** Spared by name; a remote branch among them has its tip checked. */
  spare: Resolved[]
  /** Spared by a glob: left alone, nothing checked. */
  spareMatched: Resolved[]
  allow: { risk: Risk; row: Resolved | null }[]
}

/** Whether a `spare` entry is a glob rather than a row. */
export function isGlob(text: string): boolean {
  return /[*?]/.test(text)
}

/** A row reference as typed: a kind and a name, or a bare name (`kind: null`). */
export interface RowRef {
  kind: Kind | null
  name: string
}

/**
 * `kind:name`, or a bare name. A word before a colon that is not a kind is an
 * error (a typo such as `wt:x`), but a path is a bare name whatever colons it
 * holds: a prefix with a path separator in it is never a kind.
 */
export function parseRowRef(text: string): RowRef {
  if (text === '') throw new RepoCleanerError('bad-input', 'an empty row')
  const id = parseRowId(text)
  if (id !== null) {
    if (id.name === '')
      throw new RepoCleanerError('bad-input', `bad row ${JSON.stringify(text)}: no name`)
    return id
  }
  const colon = text.indexOf(':')
  if (colon > 1 && !/[\\/]/.test(text.slice(0, colon))) {
    throw new RepoCleanerError(
      'bad-input',
      `bad row ${JSON.stringify(text)}: expected <kind>:<name> with kind one of ${KINDS.join(', ')}, or a bare name`,
    )
  }
  return { kind: null, name: text }
}

/** `<risk>` for every row, or `<risk>=<row>` for one. */
export function parseAllow(text: string): Allow {
  const eq = text.indexOf('=')
  const risk = eq < 0 ? text : text.slice(0, eq)
  checkRisk(risk)
  if (eq < 0) return { risk }
  const row = text.slice(eq + 1)
  if (row === '') throw new RepoCleanerError('bad-input', `--allow ${text} names no row`)
  return { risk, row }
}

function checkRisk(risk: string): asserts risk is Risk {
  if (!(RISKS as readonly string[]).includes(risk)) {
    throw new RepoCleanerError(
      'bad-input',
      `unknown risk ${JSON.stringify(risk)}: expected one of ${RISKS.join(', ')}`,
    )
  }
}

/** A conflict for a reference no sweep with `options` could hold: a kind it left out, or a row outside its `--branch`. */
function checkScope(
  options: Pick<SweptWith, 'only' | 'branch'>,
  ref: RowRef,
  flag: string,
  text: string,
): void {
  const { only, branch } = options
  if (ref.kind !== null && !only.includes(ref.kind)) {
    throw new RepoCleanerError(
      'conflict',
      `${flag} ${text}: the sweep has no ${ref.kind} rows (it sweeps ${only.join(', ')})`,
    )
  }
  const outside =
    branch !== null &&
    ((ref.kind === 'branch' && ref.name !== branch) ||
      (ref.kind === 'remote' && !ref.name.endsWith(`/${branch}`)))
  if (outside) {
    throw new RepoCleanerError('conflict', `${flag} ${text} is not a row of --branch ${branch}`)
  }
}

/**
 * What can be refused of `approval` before anything is swept: a malformed
 * row or risk, a row a sweep with `options` could never hold, and a row
 * picked and spared as written. A row named two ways, and an `allow` for a
 * spared or unpicked row, are found when the approval is resolved against
 * the plan.
 */
export function checkApproval(
  options: Pick<SweptWith, 'only' | 'branch'>,
  approval: Approval,
): void {
  const refs: Array<[string, string]> = [
    ...(approval.select ?? [])
      .filter((t) => typeof t === 'string')
      .map((t): [string, string] => ['--select', t]),
    ...(approval.pick ?? []).map((t): [string, string] => ['--pick', t]),
    ...(approval.spare ?? [])
      .filter((t) => !isGlob(t))
      .map((t): [string, string] => ['--spare', t]),
  ]
  for (const glob of (approval.spare ?? []).filter(isGlob)) parseRowRef(glob)
  for (const a of approval.allow ?? []) {
    const { risk, row } = typeof a === 'string' ? { risk: a, row: undefined } : a
    checkRisk(risk)
    if (typeof row === 'string') refs.push(['--allow', row])
  }
  for (const [flag, text] of refs) checkScope(options, parseRowRef(text), flag, text)
  if (approval.pickReviewBefore !== undefined) {
    if (approval.select !== undefined) {
      throw new RepoCleanerError(
        'conflict',
        '--pick-review-older-than picks rows itself; the selection chooses them exactly',
      )
    }
    if (!options.only.includes('branch')) {
      throw new RepoCleanerError(
        'conflict',
        `--pick-review-older-than picks local branches, and the sweep has none (it sweeps ${options.only.join(', ')})`,
      )
    }
  }
  const chosen = [...(approval.select ?? []), ...(approval.pick ?? [])]
  const both = chosen.find((p) => typeof p === 'string' && (approval.spare ?? []).includes(p))
  if (both !== undefined)
    throw new RepoCleanerError('conflict', `${both} is both picked and spared`)
}

/**
 * The rows one `spare` entry leaves alone: `named`, a remote branch among
 * which gets the tip check, and `matched`, which do not. A row id is named. A
 * bare name names the rows it names exactly (a worktree's path, a local
 * branch, `<remote>/<branch>`), and matches every remote branch of that name
 * and every worktree that has it checked out, so `--spare staging` keeps
 * `staging` everywhere; one that hits nothing spares nothing. A glob matches;
 * see {@link matchGlob}.
 */
function spareRows(
  plan: Plan,
  text: string,
  cwd: string,
): { named: Resolved[]; matched: Resolved[] } {
  if (isGlob(text)) return { named: [], matched: matchGlob(plan, text) }
  const ref = parseRowRef(text)
  if (ref.kind !== null) return { named: [resolveRef(plan, text, '--spare', cwd)], matched: [] }
  checkScope(plan.options, ref, '--spare', text)
  const paths = pathForms(ref.name, cwd)
  const named: Resolved[] = []
  const matched: Resolved[] = []
  for (const e of planEntries(plan)) {
    if (e.kind === 'worktree' ? paths.has(e.name) : e.name === ref.name) named.push(rowOf(e))
    else if (e.branches.includes(ref.name)) matched.push(rowOf(e))
  }
  // A branch some repositories lack spares nothing there, as a glob does.
  return { named, matched }
}

/** The plan rows `glob` matches; see {@link Approval.spare}. */
function matchGlob(plan: Plan, glob: string): Resolved[] {
  const ref = parseRowRef(glob)
  const re = globRegExp(ref.name)
  return planEntries(plan)
    .filter((e) => ref.kind === null || ref.kind === e.kind)
    .filter((e) => [e.name, ...e.branches].some((name) => re.test(name)))
    .map(rowOf)
}

/** A plan row with its name split out, and the branch it is of. */
interface PlanEntry extends Resolved {
  kind: Kind
  name: string
  /**
   * `feat/x` for `remote:origin/feat/x`, the branch a worktree has checked out;
   * empty otherwise. More than one where a remote's name starts with another's.
   */
  branches: string[]
}

/** Every row of `plan`, with its repository. */
function planEntries(plan: Plan): PlanEntry[] {
  return plan.repos.flatMap((repo) =>
    repo.rows.map((row) => {
      const { kind, name } = parseRowId(row.id)!
      const held = row.fingerprint['branch']
      const branches =
        kind === 'remote'
          ? remoteBranchesOf(name, repo.remotes)
          : kind === 'worktree' && typeof held === 'string'
            ? [held]
            : []
      return { repo: repo.root, id: row.id, kind, name, branches }
    }),
  )
}

/**
 * What `<remote>/<branch>` can be the branch of, read against `remotes`: git
 * allows `/` in a remote's name (`team/mirror`), so `origin/mirror/x` is `x` of
 * `origin/mirror` and `mirror/x` of `origin`. Both count, since this only
 * decides what to leave alone.
 */
function remoteBranchesOf(name: string, remotes: readonly string[]): string[] {
  return remotes.filter((r) => name.startsWith(`${r}/`)).map((r) => name.slice(r.length + 1))
}

const rowOf = (e: PlanEntry): Resolved => ({ repo: e.repo, id: e.id })

/** The names a worktree reference may match: as written, against `cwd`, and resolved through symlinks. */
function pathForms(name: string, cwd: string): Set<string> {
  const abs = isAbsolute(name) ? name : resolve(cwd, name)
  const forms = new Set([name, abs])
  try {
    forms.add(realpathSync(abs))
  } catch {
    // A gone worktree has no real path; the plan names it as git did.
  }
  return forms
}

/** The plan row `text` names, its scope checked first so a row the plan could never hold is a conflict, not a miss. */
function resolveRef(plan: Plan, text: string | Resolved, flag: string, cwd: string): Resolved {
  if (typeof text !== 'string') {
    if (!planEntries(plan).some((e) => same(e, text))) {
      throw new RepoCleanerError(
        'not-found',
        `${flag} ${text.id} in ${text.repo}: no such row in the plan`,
      )
    }
    return { repo: text.repo, id: text.id }
  }
  const ref = parseRowRef(text)
  checkScope(plan.options, ref, flag, text)
  const paths = ref.kind === null || ref.kind === 'worktree' ? pathForms(ref.name, cwd) : null
  const hits = planEntries(plan)
    .filter((e) => ref.kind === null || ref.kind === e.kind)
    .filter((e) => (e.kind === 'worktree' ? paths!.has(e.name) : ref.name === e.name))
    .map(rowOf)
  if (hits.length === 0) {
    throw new RepoCleanerError('not-found', `${flag} ${text}: no such row in the plan`)
  }
  if (hits.length > 1) {
    const where = [...new Set(hits.map((h) => `${h.id} in ${h.repo}`))].join(', ')
    throw new RepoCleanerError(
      'ambiguous',
      `${flag} ${text} matches ${hits.length} rows (${where}); sweep or plan only the repository it is in${ref.kind === null ? ', or name it by its full id' : ''}`,
    )
  }
  return hits[0]!
}

export const keyOf = (r: Resolved): string => `${r.repo}\0${r.id}`
export const same = (a: Resolved, b: Resolved): boolean => a.repo === b.repo && a.id === b.id
export const uniq = (rows: Resolved[]): Resolved[] => [
  ...new Map(rows.map((r) => [keyOf(r), r])).values(),
]

const AGE_UNITS: Record<string, number> = { h: 3_600_000, d: 86_400_000, w: 604_800_000 }

/** The longest duration `parseAge` takes: 100 years. */
export const MAX_AGE_MS = 36_500 * 86_400_000

/**
 * A duration such as `12h`, `30d` or `6w` (hours, days, weeks), in
 * milliseconds. A whole number, 1 or more, and at most 100 years.
 *
 * @throws RepoCleanerError (`bad-input`)
 */
export function parseAge(text: string): number {
  const bad = (why: string): never => {
    throw new RepoCleanerError('bad-input', `bad duration ${JSON.stringify(text)}: ${why}`)
  }
  const m = /^(0*[1-9][0-9]*)([hdw])$/.exec(text)
  if (m === null) return bad('expected a whole number, 1 or more, and h, d or w (30d)')
  const ms = Number(m[1]) * AGE_UNITS[m[2]!]!
  return ms <= MAX_AGE_MS ? ms : bad('at most 100 years (36500d)')
}

/**
 * The plan rows `before` picks by age: every local branch judged `review`
 * whose last commit is before it, and so is the newest entry of its own
 * reflog, where the plan records one: a branch made today at an old commit is
 * not old. Only local branch rows record a last commit. A branch with an open
 * pull request is judged `keep`; it is checked for here as well, so a host's
 * `annotate` that made one `review` does not get it picked.
 *
 * What the plan alone cannot settle, `check` does: it drops a row whose pull
 * requests cannot be checked by then, and one a worktree holds.
 *
 * @throws RepoCleanerError (`bad-input`) for an invalid `before`, and
 *   (`bad-plan`) for a plan that records no commit date for a row it would
 *   consider: one made by a repo-cleaner without them.
 */
export function pickedByAge(plan: Plan, before: Date): PickedByAge[] {
  const cutoff = before.getTime()
  if (Number.isNaN(cutoff)) {
    throw new RepoCleanerError('bad-input', 'pickReviewBefore is not a valid date')
  }
  return plan.repos.flatMap((repo) =>
    repo.rows.flatMap((row) => {
      if (row.verdict !== 'review' || row.action === null) return []
      if (parseRowId(row.id)?.kind !== 'branch') return []
      if (row.fingerprint['prState'] === 'OPEN') return []
      if (row.lastCommit === undefined) {
        throw new RepoCleanerError(
          'bad-plan',
          `--pick-review-older-than: the plan does not record when ${row.id} was last committed to; make a new plan`,
        )
      }
      const { lastCommit, lastUsed } = row
      // NaN, a date that cannot be read, is before nothing.
      const at = Math.max(...[lastCommit, lastUsed ?? lastCommit].map((d) => Date.parse(d)))
      if (!(at < cutoff)) return []
      const picked = { repo: repo.root, id: row.id, lastCommit }
      return [lastUsed === undefined ? picked : { ...picked, lastUsed }]
    }),
  )
}

/**
 * `approval` resolved against `plan`, or a {@link RepoCleanerError} for one
 * that contradicts itself or names rows the plan does not have.
 */
export function resolveApproval(plan: Plan, approval: Approval, cwd: string): ResolvedApproval {
  checkApproval(plan.options, approval)
  const select =
    approval.select === undefined
      ? null
      : uniq(approval.select.map((t) => resolveRef(plan, t, '--select', cwd)))
  const pick = uniq((approval.pick ?? []).map((t) => resolveRef(plan, t, '--pick', cwd)))
  const spares = (approval.spare ?? []).map((t) => spareRows(plan, t, cwd))
  const spare = uniq(spares.flatMap((s) => s.named))
  const spareMatched = uniq(spares.flatMap((s) => s.matched))
  const chosen = [...(select ?? []), ...pick]
  const picked = new Set(chosen.map(keyOf))
  const spared = new Set([...spare, ...spareMatched].map(keyOf))
  const both = chosen.find((p) => spared.has(keyOf(p)))
  if (both !== undefined)
    throw new RepoCleanerError('conflict', `${both.id} is both picked and spared`)
  // A spare leaves a row out of the age pick; it is no contradiction. The rows
  // left out are not read, so one without a date does not refuse the plan.
  const rest = {
    ...plan,
    repos: plan.repos.map((r) => ({
      ...r,
      rows: r.rows.filter(({ id }) => {
        const key = keyOf({ repo: r.root, id })
        return !spared.has(key) && !picked.has(key)
      }),
    })),
  }
  const aged =
    approval.pickReviewBefore === undefined ? [] : pickedByAge(rest, approval.pickReviewBefore)
  const allow = (approval.allow ?? []).map((a) => {
    const { risk, row } = typeof a === 'string' ? { risk: a, row: undefined } : a
    if (row === undefined) return { risk, row: null }
    const at = resolveRef(plan, row, '--allow', cwd)
    const named = typeof row === 'string' ? row : row.id
    if (spared.has(keyOf(at))) {
      throw new RepoCleanerError('conflict', `--allow ${risk}=${named}: ${at.id} is spared`)
    }
    if (select !== null && !picked.has(keyOf(at))) {
      throw new RepoCleanerError('conflict', `--allow ${risk}=${named}: ${at.id} is not selected`)
    }
    return { risk, row: at }
  })
  return {
    select,
    pick,
    aged,
    spare,
    spareMatched: spareMatched.filter((r) => !spare.some((s) => same(s, r))),
    allow,
  }
}

/** Whether `allow` grants `risk` for the row `at`. */
export function allowed(allow: ResolvedApproval['allow'], at: Resolved, risk: Risk): boolean {
  return allow.some((a) => a.risk === risk && (a.row === null || same(a.row, at)))
}
