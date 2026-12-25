/**
 * A run's results as a person reads them, from its receipt: one model
 * (`ResultSummary` in `web/model.ts`) that the web clean, History, the
 * `report` file and the command line all show, so they agree. The outcome
 * and its headline first, then the rows by what happened to them, rows with
 * one cause merged into one card.
 *
 * A receipt from before outcomes were recorded is read as well: its delete
 * sentences, byte counts and the refusals and notify errors it holds as text
 * are read back into the same model.
 */

import { pruneDropsOthersExplain, GIT_LEGEND } from './git.ts'
import type { Explanation, TodoItem } from './explain.ts'
import { runOutcome, type Dropped, type Plan, type Receipt, type Step } from './plan.ts'
import type { Candidate, DeleteOutcome } from './types.ts'
import type {
  ResultCard,
  ResultOutcome,
  ResultRow,
  ResultSection,
  ResultSummary,
  Tally,
} from './web/model.ts'
import { plainText, shortName, type Tilde } from './web/names.ts'
import { formatBytes } from './web/render.ts'

const asIs: Tilde = (id) => id

/** What each outcome is called at the head of a headline. */
export const OUTCOME_LABELS: Record<ResultOutcome, string> = {
  done: 'Done',
  'partly-done': 'Partly done',
  'nothing-deleted': 'Nothing deleted',
  stopped: 'Stopped',
  'dry-run': 'Dry run',
  running: 'Not finished',
}

/**
 * What `receipt` came to: its recorded `outcome`; else `dry-run` for a dry
 * run, `running` for one not finished, and otherwise read from its steps.
 *
 * @experimental
 */
export function outcomeOf(
  receipt: Pick<Receipt, 'outcome' | 'status' | 'steps' | 'dropped'>,
): ResultOutcome {
  if (receipt.outcome !== undefined) return receipt.outcome
  if (receipt.status === 'dry-run') return 'dry-run'
  if (receipt.status === 'running') return 'running'
  return runOutcome(receipt.steps, undefined, receipt.dropped.length)
}

// ---------------------------------------------------------------- one step

/** A step as the results read it: its outcome and bytes freed, from the receipt or, in an older one, its sentence. */
interface Read {
  outcome: DeleteOutcome | undefined
  freed: number | null
}

/** How a git delete worded its verification before it said what it did. */
const OLD_GIT_TEXT: Record<string, string> = {
  'ref does not resolve': 'deleted the branch',
  'directory gone and unregistered': "removed the worktree folder and git's record of it",
  unregistered: "dropped git's record of it",
  'ls-remote lists nothing': 'deleted the remote branch',
}

/** `step`'s outcome and bytes freed: as recorded, else read from its sentence. */
function readStep(step: Step): Read {
  const text = step.delete ?? ''
  const freedSaid = /\bfreed (\d+) bytes\b/.exec(text)
  const beforeAfter = /\b(\d+) bytes before, (\d+) bytes after\b/.exec(text)
  const parsed =
    freedSaid !== null
      ? Number(freedSaid[1])
      : beforeAfter !== null
        ? Math.max(0, Number(beforeAfter[1]) - Number(beforeAfter[2]))
        : null
  if (step.outcome !== undefined) {
    return { outcome: step.outcome, freed: step.freed ?? (step.outcome === 'removed' ? parsed : 0) }
  }
  if (/\balready gone\b/.test(text)) return { outcome: 'already-gone', freed: 0 }
  if (beforeAfter !== null && parsed === 0) return { outcome: 'freed-nothing', freed: 0 }
  return { outcome: undefined, freed: parsed }
}

/** Orca's code for a selector that matched no record, as an older receipt keeps it in a notify error. */
const NO_RECORD = /"code":\s*"selector_not_found"/

/** Whether a notify entry means the plugin had nothing to do: said so, or an older receipt's Orca `selector_not_found`. */
const notTracked = (n: Step['notified'][number]): boolean =>
  n.outcome === 'not-tracked' ||
  (n.error !== null && n.plugin === 'orca' && NO_RECORD.test(n.error))

/** The first line of `text`, cut to `max` characters. */
const firstLine = (text: string, max = 240): string => {
  const line = text.split('\n')[0]!.trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

// ---------------------------------------------------------------- the summary

/**
 * What {@link summarize} is given beside the receipt.
 *
 * @experimental
 */
export interface SummaryOptions {
  /** The plan the receipt ran, for each row's size, kind and the folder a ref belongs to. */
  plan?: Plan | undefined
  /** Writes an id with `~` for home. */
  tilde?: Tilde | undefined
}

const emptyTally = (): Tally => ({ count: 0, bytes: 0, unsized: 0 })

function add(t: Tally, bytes: number | null): void {
  t.count += 1
  if (bytes === null) t.unsized += 1
  else t.bytes += bytes
}

/** The legend title git gives a prune that would drop others, which an older receipt does not use yet. */
const PRUNE_TITLE = GIT_LEGEND['fail:prune-drops-others']!.title

/** One row waiting to be put in a card: the explanation it shows, and the one as written, which groups it. */
interface Pending {
  row: ResultRow
  explain: Explanation
  raw: Explanation
}

/** `x` with its words in plain form: paths short, byte counts in a person's units. A flag stays exact. */
function plainExplain(x: Explanation, tilde: Tilde): Explanation {
  const p = (t: string): string => plainText(t, formatBytes, tilde)
  return {
    title: x.title,
    means: p(x.means),
    ...(x.why === undefined ? {} : { why: p(x.why) }),
    ...(x.todo === undefined
      ? {}
      : { todo: x.todo.map((t): TodoItem => ({ ...t, text: p(t.text) })) }),
  }
}

/**
 * `items` as cards, one per cause: rows of one title, meaning and steps
 * that also say the same why make one card that says it once; the rows of
 * that title, meaning and steps whose why is their own make one card, each
 * row keeping its why.
 */
function cardsOf(items: readonly Pending[]): ResultCard[] {
  const groups = new Map<string, Pending[]>()
  const add = (key: string, item: Pending): void => {
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(item)
  }
  // Keyed on the words as written: two paths that shorten alike are still two causes.
  const cause = (x: Explanation): string => JSON.stringify([x.title, x.means, x.todo ?? []])
  const keyOf = (item: Pending): string => JSON.stringify([cause(item.raw), item.raw.why ?? ''])
  const whyCount = new Map<string, number>()
  for (const item of items) whyCount.set(keyOf(item), (whyCount.get(keyOf(item)) ?? 0) + 1)
  for (const item of items) {
    add(whyCount.get(keyOf(item))! > 1 ? keyOf(item) : cause(item.raw), item)
  }
  return [...groups.values()].map((group) => {
    const x = group[0]!.explain
    const whys = new Set(group.map((g) => g.raw.why ?? ''))
    const shared = whys.size === 1 ? (x.why ?? '') : null
    return {
      title: x.title,
      means: x.means,
      ...(shared === null || shared === '' ? {} : { why: shared }),
      ...(x.todo === undefined || x.todo.length === 0 ? {} : { todo: x.todo }),
      rows: group.map((g) => ({
        ...g.row,
        text: shared === null ? (g.explain.why ?? g.row.text) : null,
      })),
    }
  })
}

/** What a dropped row's reason is called, when it carries no explanation of its own. */
const DROP_TITLES: Record<Dropped['reason'], string> = {
  gone: 'Gone before the clean reached it',
  blocked: 'Blocked at the re-check',
  'not-allowed': 'Not allowed',
  changed: 'Changed since the plan',
  spared: 'Spared',
  ignored: 'In an ignored folder',
}

/** Whether a failed step was refused, rather than failing part way. */
const refusedStep = (s: Step): boolean =>
  /^refused\b/i.test(s.error ?? '') ||
  /\brefus/i.test(s.explain?.title ?? '') ||
  /\bwas not deleted:/.test(s.error ?? '')

/** The words for a deleted row: what its owner said, plain, or nothing when the size says it all. */
function deletedText(step: Step, tilde: Tilde): string | null {
  const said = step.delete
  if (said === null) return null
  const old = OLD_GIT_TEXT[said]
  if (old !== undefined) return old
  // The kit's own sentence names the folder and its size, which the row shows.
  // The folder by the row's id first, as its name may have a space.
  const path = step.id.slice(step.id.indexOf(':') + 1)
  const own = `removed ${path}`
  if (path.startsWith('/') && said.startsWith(own)) {
    if (/^(; freed \d+ bytes)?$/.test(said.slice(own.length))) return null
  }
  if (/^removed \/\S+(; freed \d+ bytes)?$/.test(said)) return null
  return plainText(said, formatBytes, tilde)
}

/**
 * `receipt` as its results: the outcome and headline, then the rows by
 * outcome, rows with one cause in one card.
 *
 * @experimental
 */
export function summarize(receipt: Receipt, opts: SummaryOptions = {}): ResultSummary {
  const tilde = opts.tilde ?? asIs
  const byId = new Map<string, Candidate>((opts.plan?.candidates ?? []).map((c) => [c.id, c]))
  const outcome = outcomeOf(receipt)
  const plain = (t: string): string => plainText(t, formatBytes, tilde)
  const nameOf = (id: string): string => {
    const c = byId.get(id)
    return shortName(id, tilde, c?.ref === undefined ? {} : { ref: c.ref, at: c.at })
  }

  const rowOf = (step: Step, bytes: number | null, text: string | null): ResultRow => {
    const c = byId.get(step.id)
    const details: ResultRow['details'] = [
      { label: 'Plugin', value: step.owner },
      { label: 'Full name', value: tilde(step.id) },
    ]
    if (step.delete !== null) details.push({ label: 'It said', value: step.delete })
    if (step.error !== null) details.push({ label: 'Exact message', value: step.error })
    for (const p of step.prepared ?? []) details.push({ label: 'Prepared', value: p })
    if (step.preparedBy.length > 0) {
      details.push({ label: 'Prepared by', value: step.preparedBy.join(', ') })
    }
    if (step.notified.length > 0) {
      const told = step.notified.map((n) =>
        notTracked(n)
          ? `${n.plugin}: nothing to do`
          : n.error === null
            ? `${n.plugin}: done`
            : `${n.plugin}: failed`,
      )
      details.push({ label: 'Told after', value: told.join(', ') })
    }
    return {
      id: step.id,
      name: nameOf(step.id),
      full: tilde(step.id),
      kind: c?.kind ?? step.id.slice(0, Math.max(0, step.id.indexOf(':'))),
      owner: step.owner,
      text,
      bytes,
      details,
    }
  }

  const freed = emptyTally()
  const removed: ResultRow[] = []
  const alreadyGone: ResultRow[] = []
  const freedNothing: ResultRow[] = []
  const wouldRun: ResultRow[] = []
  const wouldTally = emptyTally()
  const refused: Pending[] = []
  const failed: Pending[] = []
  const skipped: Pending[] = []
  const notifyErrors = new Map<string, ResultRow[]>()
  const nothingToDo = new Map<string, ResultRow[]>()
  const steps = new Set(receipt.steps.map((s) => s.id))

  for (const step of receipt.steps) {
    const c = byId.get(step.id)
    if (step.result === 'would-run') {
      const bytes = c?.bytes ?? null
      add(wouldTally, bytes)
      wouldRun.push(rowOf(step, bytes, null))
      continue
    }
    if (step.result === 'ok') {
      const read = readStep(step)
      const bytes =
        read.freed ??
        (read.outcome === undefined || read.outcome === 'removed' ? (c?.bytes ?? null) : 0)
      add(freed, bytes)
      const row = rowOf(step, bytes, deletedText(step, tilde))
      if (read.outcome === 'already-gone') alreadyGone.push(row)
      else if (read.outcome === 'freed-nothing') freedNothing.push(row)
      else removed.push(row)
      for (const n of step.notified) {
        const into = notTracked(n) ? nothingToDo : n.error === null ? null : notifyErrors
        if (into === null) continue
        if (!into.has(n.plugin)) into.set(n.plugin, [])
        const said = notTracked(n) ? (n.text ?? null) : firstLine(plain(n.error!))
        into.get(n.plugin)!.push({ ...rowOf(step, null, null), text: said })
      }
      continue
    }
    const error = step.error ?? 'failed'
    let explain: Explanation = step.explain ?? {
      title: step.result === 'skipped' ? 'Skipped' : 'Failed',
      means:
        step.result === 'skipped'
          ? 'It was not tried. Nothing was deleted for it.'
          : 'Its delete did not complete.',
      why: error,
    }
    // An older receipt keeps a refused prune under the general refusal, each row listing the others.
    const prune = /^refused: pruning would also drop (.+)$/.exec(error)
    if (prune !== null && explain.title !== PRUNE_TITLE && step.id.startsWith('worktree:')) {
      const self = step.id.slice('worktree:'.length)
      const all = [...new Set([self, ...prune[1]!.split(', ')])].sort()
      const unticked = all.filter((p) => !steps.has(`worktree:${p}`))
      const losing = all.filter((p) => byId.get(`worktree:${p}`)?.costDescription === 'lost')
      // The plan knows the repository by the branch one of them has checked out.
      const branches = new Set(all.flatMap((p) => byId.get(`worktree:${p}`)?.name ?? []))
      const repo = opts.plan?.candidates.find(
        (c) => c.kind === 'branch' && c.ref !== undefined && branches.has(c.ref),
      )?.at
      explain = pruneDropsOthersExplain(repo ?? null, all, unticked, losing)
    }
    const item = {
      row: rowOf(step, null, plain(error)),
      explain: plainExplain(explain, tilde),
      raw: explain,
    }
    if (step.result === 'skipped') skipped.push(item)
    else if (refusedStep(step)) refused.push(item)
    else failed.push(item)
  }
  for (const d of receipt.dropped) {
    const explain = d.explain ?? {
      title: DROP_TITLES[d.reason],
      means: 'The re-check left it out before anything ran. Nothing was deleted for it.',
      why: d.detail,
    }
    const fake: Step = {
      id: d.id,
      owner: byId.get(d.id)?.owner ?? '',
      preparedBy: [],
      result: 'skipped',
      delete: null,
      error: d.detail,
      notified: [],
    }
    const row = rowOf(fake, null, plain(d.detail))
    if (row.owner === '') row.details = row.details.filter((x) => x.label !== 'Plugin')
    skipped.push({ row, explain: plainExplain(explain, tilde), raw: explain })
  }

  const bySize = (a: ResultRow, b: ResultRow): number => (b.bytes ?? -1) - (a.bytes ?? -1)
  const tallyOf = (rows: readonly ResultRow[]): Tally => {
    const t = emptyTally()
    for (const r of rows) add(t, r.bytes)
    return t
  }
  const deletedCards: ResultCard[] = [
    ...(removed.length === 0
      ? []
      : [{ title: 'Deleted', rows: removed.sort(bySize), bytes: tallyOf(removed) }]),
    ...(alreadyGone.length === 0
      ? []
      : [
          {
            title: 'Already gone',
            means:
              'There was nothing left to delete: it went before the clean reached it. Counted as done.',
            rows: alreadyGone,
          },
        ]),
    ...(freedNothing.length === 0
      ? []
      : [
          {
            title: 'Done, freed nothing',
            means:
              'It was done, and no space came back: a cleanup command found nothing old or unused enough, or only a record went, such as git’s record of a worktree whose folder stays or was gone. Counted as done.',
            rows: freedNothing,
          },
        ]),
  ]
  const notes: ResultCard[] = [
    ...(receipt.warnings.length === 0
      ? []
      : [
          {
            title: 'Warnings',
            rows: receipt.warnings.map((w, i): ResultRow => ({
              id: `warning:${i}`,
              name: plain(w),
              full: w,
              kind: 'warning',
              owner: '',
              text: null,
              bytes: null,
              details: [],
            })),
          },
        ]),
    ...[...notifyErrors].map(([plugin, rows]): ResultCard => ({
      title: `${plugin} could not be told`,
      means: `After each delete, ${plugin} is told so it can forget its own record. That failed for these. The deletes themselves are done.`,
      rows,
    })),
    ...[...nothingToDo].map(([plugin, rows]): ResultCard => ({
      title: `${plugin} had nothing to do`,
      means: `${plugin} kept no record of these, so there was nothing for it to forget. Not an error.`,
      rows: rows.map((r) => ({ ...r, text: null })),
    })),
  ]

  const sections: ResultSection[] = []
  const section = (
    key: ResultSection['key'],
    title: string,
    cards: ResultCard[],
    count = cards.reduce((n, c) => n + c.rows.length, 0),
  ): void => {
    if (cards.length > 0) sections.push({ key, title, count, cards })
  }
  section(
    'would-run',
    'Would delete',
    wouldRun.length === 0
      ? []
      : [{ title: 'Would delete', rows: wouldRun.sort(bySize), bytes: wouldTally }],
  )
  section('deleted', 'Deleted', deletedCards)
  section('refused', 'Refused', cardsOf(refused))
  section('failed', 'Failed', cardsOf(failed))
  section(
    'skipped',
    receipt.dropped.length === 0 ? 'Skipped' : 'Skipped or left out',
    cardsOf(skipped),
  )
  section('notes', 'Notes', notes)

  for (const s of sections) for (const card of s.cards) distinct(card.rows)
  const counts = {
    deleted: removed.length,
    alreadyGone: alreadyGone.length,
    freedNothing: freedNothing.length,
    wouldRun: wouldRun.length,
    refused: refused.length,
    failed: failed.length,
    skipped: receipt.steps.filter((s) => s.result === 'skipped').length,
    leftOut: receipt.dropped.length,
  }
  const label = OUTCOME_LABELS[outcome]
  return {
    outcome,
    label,
    headline: headlineOf(label, counts, freed, wouldTally),
    counts,
    freed,
    sections,
  }
}

/**
 * Rows of one card whose short names are the same, though their ids are not,
 * named again from the end of their ids, with as many folders as tell them apart.
 */
function distinct(rows: ResultRow[]): void {
  const byName = new Map<string, ResultRow[]>()
  for (const r of rows) byName.set(r.name, [...(byName.get(r.name) ?? []), r])
  for (const same of byName.values()) {
    if (same.length < 2 || new Set(same.map((r) => r.full)).size < 2) continue
    const parts = same.map((r) => r.full.slice(r.full.indexOf(':') + 1).split('/'))
    const longest = Math.max(...parts.map((p) => p.length))
    for (let k = 2; k <= longest; k++) {
      const tails = parts.map((p) => p.slice(-k).join('/'))
      if (new Set(tails).size < tails.length) continue
      same.forEach((r, i) => {
        r.name = parts[i]!.length > k ? `…/${tails[i]!}` : tails[i]!
      })
      break
    }
  }
}

/** `Partly done: 14 deleted, 17.4 GB freed · 10 refused · 1 skipped`. */
function headlineOf(
  label: string,
  counts: ResultSummary['counts'],
  freed: Tally,
  would: Tally,
): string {
  const size = (t: Tally): string | null =>
    t.count - t.unsized > 0 && t.bytes > 0 ? formatBytes(t.bytes) : null
  const parts: string[] = []
  if (counts.wouldRun > 0) {
    const s = size(would)
    parts.push(`${counts.wouldRun} would be deleted${s === null ? '' : `, ${s}`}`)
  }
  const s = size(freed)
  if (counts.deleted > 0) parts.push(`${counts.deleted} deleted${s === null ? '' : `, ${s} freed`}`)
  if (counts.alreadyGone > 0) parts.push(`${counts.alreadyGone} already gone`)
  if (counts.freedNothing > 0) parts.push(`${counts.freedNothing} freed nothing`)
  if (counts.refused > 0) parts.push(`${counts.refused} refused`)
  if (counts.failed > 0) parts.push(`${counts.failed} failed`)
  if (counts.skipped > 0) parts.push(`${counts.skipped} skipped`)
  if (counts.leftOut > 0) parts.push(`${counts.leftOut} left out`)
  return parts.length === 0 ? `${label}: nothing to delete` : `${label}: ${parts.join(' · ')}`
}

// ---------------------------------------------------------------- as text

/**
 * `summary` as plain text for the terminal: the headline, then each section's cards and rows.
 *
 * @experimental
 */
export function summaryText(summary: ResultSummary): string {
  const lines: string[] = [summary.headline]
  const size = (n: number | null): string => (n === null || n === 0 ? '' : `  ${formatBytes(n)}`)
  /** `text` at `pad`, each of its lines. */
  const at = (pad: string, text: string): string => pad + text.replace(/\n/g, `\n${pad}`)
  for (const s of summary.sections) {
    lines.push('', `${s.title} (${s.count})`)
    for (const card of s.cards) {
      const head = card.title === s.title ? null : `  ${card.title} (${card.rows.length})`
      if (head !== null) lines.push(head)
      const pad = head === null ? '  ' : '    '
      if (card.means !== undefined && s.key !== 'deleted') lines.push(at(pad, card.means))
      if (card.why !== undefined) lines.push(at(pad, card.why))
      for (const t of card.todo ?? []) {
        lines.push(at(pad, `${t.text}${t.flag === undefined ? '' : `: ${t.flag}`}`))
      }
      for (const r of card.rows) {
        const sized = s.key === 'deleted' || s.key === 'would-run'
        lines.push(`${pad}- ${r.name}${size(sized ? r.bytes : null)}`)
        if (r.text !== null) lines.push(at(`${pad}  `, r.text))
      }
    }
  }
  return `${lines.join('\n')}\n`
}
