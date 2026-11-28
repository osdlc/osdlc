/**
 * A plan or a receipt, made ready to show: the shapes in `web/model.ts`. The
 * default action of each candidate is the core's own `decidePlan`, so the
 * report and the web view say what `clean` would do with nothing more given.
 */

import type { Plan, Receipt } from './plan.ts'
import { decidePlan } from './run.ts'
import type { Candidate, Objection } from './types.ts'
import {
  ACTIONS,
  type Action,
  type CandidateView,
  type PlanView,
  type ReceiptView,
  type StepView,
  type Tally,
} from './web/model.ts'

/** Writes an id with the home folder as `~`, as the text output does. Default: as it is. */
export type Tilde = (id: string) => string

const asIs: Tilde = (id) => id

/** Hours idle from a reason such as `no build for 340.5 hours (threshold 24)`; null when it gives none. */
export function idleHoursFrom(why: string): number | null {
  const m = /\bfor (\d+(?:\.\d+)?) hours\b/.exec(why)
  return m === null ? null : Number(m[1])
}

const emptyTally = (): Tally => ({ count: 0, bytes: 0, unsized: 0 })

function add(t: Tally, bytes: number | null): void {
  t.count += 1
  if (bytes === null) t.unsized += 1
  else t.bytes += bytes
}

/** The folder a candidate names, or `<at>:<ref>` for a ref, through `tilde`. */
function whereOf(c: Candidate, tilde: Tilde): string {
  const raw = c.path ?? (c.at === undefined ? c.ref : `${c.at}:${c.ref}`)
  return tilde(`x:${raw}`).slice(2)
}

/** Each candidate's default action and why, from the plan's own decision. */
function actionsOf(
  plan: Plan,
  tilde: Tilde,
): Map<string, { action: Action; detail: string | null }> {
  const decision = decidePlan(plan)
  const out = new Map<string, { action: Action; detail: string | null }>()
  for (const c of decision.run) out.set(c.id, { action: 'run', detail: null })
  for (const d of decision.dropped) {
    const action: Action =
      d.reason === 'spared'
        ? 'spared'
        : d.reason === 'gone'
          ? 'gone'
          : d.reason === 'not-allowed'
            ? 'review'
            : plan.objections.some((o) => o.candidate === d.id && o.level === 'refuse')
              ? 'refused'
              : 'blocked'
    out.set(d.id, { action, detail: d.detail })
  }
  // What the default leaves out without a word: refused, held, or a protest not allowed.
  for (const c of plan.candidates) {
    if (out.has(c.id)) continue
    const mine = plan.objections.filter((o) => o.candidate === c.id)
    const refused = mine.filter((o) => o.level === 'refuse')
    if (refused.length > 0) {
      out.set(c.id, {
        action: 'refused',
        detail: refused.map((o) => `${o.by}: ${o.reason}`).join('; '),
      })
      continue
    }
    const codes = [
      ...new Set(
        mine
          .filter((o) => o.level === 'protest' && !plan.allow.includes(o.code))
          .map((o) => o.code),
      ),
    ]
    const needs = [
      ...(c.held === true ? [`--pick ${tilde(c.id)}`] : []),
      ...(codes.length > 0 ? [`--allow ${codes.join(' --allow ')}`] : []),
    ]
    out.set(c.id, {
      action: 'review',
      detail: needs.length > 0 ? `runs with ${needs.join(' ')}` : null,
    })
  }
  return out
}

function candidateView(
  c: Candidate,
  objections: readonly Objection[],
  act: { action: Action; detail: string | null },
  tilde: Tilde,
): CandidateView {
  const sub = c.evidence['kind']
  return {
    id: c.id,
    label: tilde(c.id),
    where: whereOf(c, tilde),
    kind: c.kind,
    subkind: typeof sub === 'string' && sub !== c.kind ? sub : null,
    owner: c.owner,
    why: c.why,
    cost: c.costDescription ?? null,
    bytes: c.bytes ?? null,
    idleHours: idleHoursFrom(c.why),
    held: c.held === true,
    action: act.action,
    actionDetail: act.detail,
    objections: objections
      .filter((o) => o.candidate === c.id)
      .map(({ by, level, code, reason }) => ({ by, level, code, reason })),
    requires: c.requires ?? [],
  }
}

/** `plan` ready to show. `notes` are the plugins' `detect` notes of a live survey. */
export function planView(
  plan: Plan,
  opts: { tilde?: Tilde; notes?: Record<string, string>; plugins?: readonly string[] } = {},
): PlanView {
  const tilde = opts.tilde ?? asIs
  const actions = actionsOf(plan, tilde)
  const groups = new Map<string, PlanView['groups'][number]>()
  // The plugins in run order when known, then any owner the list lacks, in plan order.
  for (const p of [...(opts.plugins ?? []), ...plan.candidates.map((c) => c.owner)]) {
    if (!groups.has(p))
      groups.set(p, { plugin: p, candidates: [], total: emptyTally(), runs: emptyTally() })
  }
  const byAction = Object.fromEntries(ACTIONS.map((a) => [a, emptyTally()])) as Record<
    Action,
    Tally
  >
  const total = emptyTally()
  const byPlugin = new Map<string, Tally>()
  const byCost = new Map<string, Tally>()
  const wouldDelete = emptyTally()
  for (const c of plan.candidates) {
    const view = candidateView(c, plan.objections, actions.get(c.id)!, tilde)
    const g = groups.get(c.owner)!
    g.candidates.push(view)
    add(g.total, view.bytes)
    add(total, view.bytes)
    add(byAction[view.action], view.bytes)
    if (view.action === 'run') {
      add(g.runs, view.bytes)
      add(wouldDelete, view.bytes)
      const cost = view.cost ?? 'not said'
      if (!byPlugin.has(c.owner)) byPlugin.set(c.owner, emptyTally())
      if (!byCost.has(cost)) byCost.set(cost, emptyTally())
      add(byPlugin.get(c.owner)!, view.bytes)
      add(byCost.get(cost)!, view.bytes)
    }
  }
  const all = [...groups.values()]
  return {
    kind: 'plan',
    createdAt: plan.createdAt,
    targets: plan.targets.map((t) => tilde(`x:${t}`).slice(2)),
    ignore: plan.ignore.map((t) => tilde(`x:${t}`).slice(2)),
    allow: [...plan.allow],
    pick: plan.pick.map(tilde),
    spare: [...plan.spare],
    warnings: [...plan.warnings],
    notes: { ...opts.notes },
    groups: all,
    byAction,
    wouldDelete: {
      total: wouldDelete,
      byPlugin: [...byPlugin].map(([plugin, t]) => ({ plugin, ...t })),
      byCost: [...byCost].map(([cost, t]) => ({ cost, ...t })),
    },
    total,
    plugins: all.filter((g) => g.candidates.length > 0).map((g) => g.plugin),
    costs: [...new Set(plan.candidates.map((c) => c.costDescription ?? 'not said'))],
  }
}

/**
 * `receipt` ready to show. A receipt keeps no sizes or reasons, only ids and
 * sentences, so `plan`, when given, supplies each step's row.
 */
export function receiptView(
  receipt: Receipt,
  plan?: Plan,
  opts: { tilde?: Tilde } = {},
): ReceiptView {
  const tilde = opts.tilde ?? asIs
  const rows = new Map<string, CandidateView>()
  if (plan !== undefined) {
    const actions = actionsOf(plan, tilde)
    for (const c of plan.candidates) {
      rows.set(c.id, candidateView(c, plan.objections, actions.get(c.id)!, tilde))
    }
  }
  const freed = emptyTally()
  const steps = receipt.steps.map((s): StepView => {
    const candidate = rows.get(s.id) ?? null
    if (s.result === 'ok') add(freed, candidate?.bytes ?? null)
    return {
      id: s.id,
      label: tilde(s.id),
      owner: s.owner,
      result: s.result,
      sentence: s.delete,
      error: s.error,
      prepared: s.prepared ?? [],
      notifyErrors: s.notified.flatMap((n) =>
        n.error === null ? [] : [{ plugin: n.plugin, error: n.error }],
      ),
      candidate,
    }
  })
  return {
    kind: 'receipt',
    status: receipt.status,
    startedAt: receipt.startedAt,
    finishedAt: receipt.finishedAt,
    source: receipt.plan,
    planFound: plan !== undefined,
    warnings: [...receipt.warnings],
    steps,
    dropped: receipt.dropped.map((d) => ({ ...d, label: tilde(d.id) })),
    freed,
    failed: steps.filter((s) => s.result === 'failed').length,
    skipped: steps.filter((s) => s.result === 'skipped').length,
  }
}
