/**
 * A plan or a receipt, made ready to show: the shapes in `web/model.ts`. The
 * default action of each candidate is the core's own `decidePlan`, so the
 * report and the web view say what `clean` would do with nothing more given.
 */

import { core, withTodo, type Explanation } from './explain.ts'
import type { Plan, Receipt } from './plan.ts'
import { decidePlan } from './run.ts'
import type { Candidate, Objection } from './types.ts'
import {
  ACTIONS,
  type Action,
  type CandidateView,
  type LegendRow,
  type PlanView,
  type ReceiptView,
  type StepView,
  type Tally,
} from './web/model.ts'

/** Writes an id with the home folder as `~`, as the text output does. Default: as it is. */
export type Tilde = (id: string) => string

const asIs: Tilde = (id) => id

/** Every absolute path in `text`, alone or after `:` as in an id, with the home folder as `~`. */
const tildeText = (text: string, tilde: Tilde): string =>
  tilde === asIs
    ? text
    : text.replace(
        /(^|[\s(:'"`])(\/[^\s'"`),;]*)/g,
        (_m, pre: string, path: string) => pre + tilde(`x:${path}`).slice(2),
      )

/** `x` with `~` for home in every text. */
function tildeExplain(x: Explanation, tilde: Tilde): Explanation {
  const t = (v: string): string => tildeText(v, tilde)
  return {
    title: t(x.title),
    means: t(x.means),
    ...(x.why === undefined ? {} : { why: t(x.why) }),
    ...(x.todo === undefined
      ? {}
      : {
          todo: x.todo.map((i) => ({
            text: t(i.text),
            ...(i.flag === undefined ? {} : { flag: t(i.flag) }),
          })),
        }),
  }
}

/** Collects the legend: one row per key, the first explanation of it that shows. */
class LegendCollector {
  private readonly rows = new Map<string, LegendRow>()
  add(by: string, code: string, level: string, x: Explanation | undefined): string | undefined {
    if (x === undefined) return undefined
    const key = `${by}/${code}`
    if (!this.rows.has(key)) {
      // The legend says what the state means for any row, so a step naming one row's id is left out.
      const todo = (x.todo ?? []).filter((i) => !/[:/]\//.test(`${i.flag ?? ''} ${i.text}`))
      this.rows.set(key, { key, by, code, level, title: x.title, means: x.means, todo })
    }
    return key
  }
  list(): LegendRow[] {
    return [...this.rows.values()]
  }
}

/** One action's explanation: the row's own, or the core's for a held one with no word from its owner. */
type Acted = {
  action: Action
  detail: string | null
  explain?: Explanation
  key?: [string, string, string]
}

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
function actionsOf(plan: Plan, tilde: Tilde): Map<string, Acted> {
  const decision = decidePlan(plan)
  const out = new Map<string, Acted>()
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
    out.set(d.id, {
      action,
      detail: d.detail,
      ...(d.explain === undefined
        ? {}
        : {
            explain: d.explain,
            key: ['workstation-cleaner', `drop:${d.reason}:${d.explain.title}`, d.reason],
          }),
    })
  }
  // What the default leaves out without a word: refused, held, or a protest not allowed.
  for (const c of plan.candidates) {
    if (out.has(c.id)) continue
    const mine = plan.objections.filter((o) => o.candidate === c.id)
    const refused = mine.filter((o) => o.level === 'refuse')
    if (refused.length > 0) {
      const first = refused.find((o) => o.explain !== undefined) ?? refused[0]!
      out.set(c.id, {
        action: 'refused',
        detail: refused.map((o) => `${o.by}: ${o.reason}`).join('; '),
        explain:
          first.explain ??
          core('drop:blocked', refused.map((o) => `${o.by}: ${o.reason}`).join('; ')),
        key: [first.by, first.code, 'refuse'],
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
    const protest = mine.find(
      (o) => o.level === 'protest' && !plan.allow.includes(o.code) && o.explain !== undefined,
    )
    const base: Explanation =
      c.heldBecause ??
      protest?.explain ??
      (c.held === true
        ? {
            title: 'Held for review',
            means: 'Its plugin holds it for a person to choose: it runs only when picked.',
            why: c.why,
          }
        : core('drop:not-allowed', c.why))
    const key: [string, string, string] =
      c.heldBecause !== undefined || protest === undefined
        ? [c.owner, `held:${base.title}`, 'held']
        : [protest.by, protest.code, 'protest']
    out.set(c.id, {
      action: 'review',
      detail: needs.length > 0 ? `runs with ${needs.join(' ')}` : null,
      explain:
        needs.length === 0 || saysAlready(base, c.id, tilde(c.id), codes, c.held === true)
          ? base
          : withTodo(base, [{ text: 'To delete it, make the plan with', flag: needs.join(' ') }]),
      key,
    })
  }
  return out
}

/** True when one of `x`'s steps already names the pick (when held) and every allow it needs. */
function saysAlready(
  x: Explanation,
  id: string,
  shown: string,
  codes: readonly string[],
  held: boolean,
): boolean {
  return (x.todo ?? []).some((t) => {
    const f = t.flag ?? ''
    const picks = !held || f.includes(`--pick ${id}`) || f.includes(`--pick ${shown}`)
    return picks && codes.every((code) => f.includes(`--allow ${code}`))
  })
}

function candidateView(
  c: Candidate,
  objections: readonly Objection[],
  act: Acted,
  tilde: Tilde,
  legend: LegendCollector,
): CandidateView {
  const mine = objections.filter((o) => o.candidate === c.id)
  for (const o of mine) legend.add(o.by, o.code, o.level, o.explain)
  const explainKey =
    act.key === undefined ? undefined : legend.add(act.key[0], act.key[1], act.key[2], act.explain)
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
    ...(act.explain === undefined ? {} : { explain: tildeExplain(act.explain, tilde) }),
    ...(explainKey === undefined ? {} : { explainKey }),
    objections: mine.map(({ by, level, code, reason, explain }) => ({
      by,
      level,
      code,
      reason,
      ...(explain === undefined ? {} : { explain: tildeExplain(explain, tilde) }),
    })),
    requires: c.requires ?? [],
  }
}

/** `plan` ready to show. `notes` are the plugins' `detect` notes of a live survey. */
export function planView(
  plan: Plan,
  opts: {
    tilde?: Tilde
    notes?: Record<string, string>
    noteExplain?: Record<string, Explanation>
    plugins?: readonly string[]
  } = {},
): PlanView {
  const tilde = opts.tilde ?? asIs
  const actions = actionsOf(plan, tilde)
  const legend = new LegendCollector()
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
    const view = candidateView(c, plan.objections, actions.get(c.id)!, tilde, legend)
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
    noteExplain: Object.fromEntries(
      Object.entries(opts.noteExplain ?? {}).map(([n, x]) => [n, tildeExplain(x, tilde)]),
    ),
    legend: legend.list(),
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
  const legend = new LegendCollector()
  const rows = new Map<string, CandidateView>()
  // The plan's rows give sizes and reasons; only the states the receipt shows go in its legend.
  const unused = new LegendCollector()
  if (plan !== undefined) {
    const actions = actionsOf(plan, tilde)
    for (const c of plan.candidates) {
      rows.set(c.id, candidateView(c, plan.objections, actions.get(c.id)!, tilde, unused))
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
      ...(s.explain === undefined ? {} : { explain: tildeExplain(s.explain, tilde) }),
    }
  })
  for (const s of steps) legend.add(s.owner, `step:${s.explain?.title ?? ''}`, s.result, s.explain)
  return {
    kind: 'receipt',
    status: receipt.status,
    startedAt: receipt.startedAt,
    finishedAt: receipt.finishedAt,
    source: receipt.plan,
    planFound: plan !== undefined,
    warnings: [...receipt.warnings],
    steps,
    dropped: receipt.dropped.map((d) => {
      legend.add(
        'workstation-cleaner',
        `drop:${d.reason}:${d.explain?.title ?? ''}`,
        d.reason,
        d.explain,
      )
      return {
        id: d.id,
        label: tilde(d.id),
        reason: d.reason,
        detail: d.detail,
        ...(d.explain === undefined ? {} : { explain: tildeExplain(d.explain, tilde) }),
      }
    }),
    freed,
    failed: steps.filter((s) => s.result === 'failed').length,
    skipped: steps.filter((s) => s.result === 'skipped').length,
    legend: legend.list(),
  }
}
