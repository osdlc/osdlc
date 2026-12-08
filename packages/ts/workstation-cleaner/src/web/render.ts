/**
 * A plan view and a receipt view as HTML. Plain strings, no DOM and no Node,
 * so `report` writes the same markup into a file that the web view puts on
 * its page. Every piece of text from a plan or a receipt goes through
 * {@link escapeHtml}: paths, reasons and plugin names are not trusted.
 */

import {
  ACTION_LABELS,
  ACTIONS,
  type CandidateView,
  type Explanation,
  type LegendRow,
  type PlanView,
  type ReceiptView,
  type ResultCard,
  type ResultRow,
  type ResultSection,
  type ResultSummary,
  type Tally,
} from './model.ts'

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

/** `text` safe in HTML text and in a quoted attribute. */
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => ESCAPES[c]!)

const h = escapeHtml

// ---------------------------------------------------------------- raw JSON

/** `value` as the tool saves JSON: two-space indent, nothing left out. */
export const rawJson = (value: unknown): string => JSON.stringify(value, null, 2)

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

const withId = (xs: unknown, id: string): unknown[] =>
  Array.isArray(xs) ? xs.filter((x) => isRecord(x) && x['id'] === id) : []

/**
 * One row's data from a saved plan or receipt, as read: a plan's candidate
 * with the objections to it, or a receipt's step. Undefined when `doc` has
 * no row with that id.
 */
export function rowData(doc: unknown, id: string): unknown {
  if (!isRecord(doc)) return undefined
  if (Array.isArray(doc['steps'])) return withId(doc['steps'], id)[0]
  const candidate = withId(doc['candidates'], id)[0]
  if (candidate === undefined) return undefined
  const objections = Array.isArray(doc['objections'])
    ? doc['objections'].filter((o) => isRecord(o) && o['candidate'] === id)
    : []
  return { candidate, objections }
}

/**
 * How a view shows its raw JSON. Absent: not at all. `row` gives one row's
 * JSON text to put in the page; without it each row gets an empty fold that
 * the web view's script fills when it is opened. `doc` is the whole file's
 * JSON text, shown last.
 */
export interface RawOptions {
  row?: (id: string) => string | undefined
  doc?: string
}

/** A row's `raw` fold: its JSON, or empty with the id for the page script to fill. */
function rawFold(id: string, raw: RawOptions | undefined): string {
  if (raw === undefined) return ''
  if (raw.row === undefined) {
    return `<details class="raw" data-raw-id="${h(id)}"><summary>raw</summary><pre></pre></details>`
  }
  const text = raw.row(id)
  return text === undefined
    ? ''
    : `<details class="raw"><summary>raw</summary><pre>${h(text)}</pre></details>`
}

/** The whole file's JSON at the end of a report. */
const rawDoc = (raw: RawOptions | undefined): string =>
  raw?.doc === undefined
    ? ''
    : `<details class="card raw raw-doc"><summary>Raw JSON: the file's data, re-formatted</summary><pre>${h(raw.doc)}</pre></details>`

/** Bytes as a person reads them: `0 B`, `512 KB`, `1.4 GB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let n = bytes / 1024
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i += 1
  }
  return `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} ${units[i]}`
}

/** Hours idle as `5 h` or `14 d`. */
export function formatIdle(hours: number): string {
  return hours < 48 ? `${Math.round(hours)} h` : `${Math.round(hours / 24)} d`
}

/** A tally as `3 items, 1.2 GB`, with how many have no size. */
export function tallyText(t: Tally): string {
  const items = `${t.count} item${t.count === 1 ? '' : 's'}`
  if (t.count === 0) return items
  const sized = t.count - t.unsized
  const size = sized === 0 ? 'size not known' : formatBytes(t.bytes)
  return t.unsized > 0 && sized > 0
    ? `${items}, ${size} (+${t.unsized} not sized)`
    : `${items}, ${size}`
}

/** A short ISO time as `2026-11-28 14:05 UTC`. */
function when(iso: string | null): string {
  if (iso === null) return 'not finished'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

const list = (xs: readonly string[]): string =>
  xs.length === 0
    ? '<span class="muted">none</span>'
    : xs.map((x) => `<code>${h(x)}</code>`).join(', ')

/** A legend key as an HTML id. */
const anchor = (key: string): string => `legend-${key.replace(/[^A-Za-z0-9_-]+/g, '-')}`

/** What the reader can do, as a list; each flag in code. */
function todoList(todo: Explanation['todo']): string {
  if (todo === undefined || todo.length === 0) return ''
  return (
    '<ul class="todo">' +
    todo
      .map(
        (t) => `<li>${h(t.text)}${t.flag === undefined ? '' : ` <code>${h(t.flag)}</code>`}</li>`,
      )
      .join('') +
    '</ul>'
  )
}

/**
 * One state told for a person, folded: its title, then what it means, why
 * this row is in it and what to do. `key`, when given, links to the legend.
 */
export function explainBlock(x: Explanation, key?: string, open = false): string {
  const more =
    key === undefined ? '' : ` <a class="legend-link" href="#${anchor(key)}">what this means</a>`
  return (
    `<details class="explain"${open ? ' open' : ''}><summary>${h(x.title)}</summary>` +
    `<p class="means">${h(x.means)}${more}</p>` +
    (x.why === undefined ? '' : `<p class="why-row"><strong>This one:</strong> ${h(x.why)}</p>`) +
    (x.todo === undefined || x.todo.length === 0
      ? ''
      : `<p class="todo-head">What you can do:</p>${todoList(x.todo)}`) +
    '</details>'
  )
}

/** The "What these mean" card: every state the page shows, once. */
export function legendBlock(rows: readonly LegendRow[]): string {
  if (rows.length === 0) return ''
  return (
    `<section class="card legend"><h3>What these mean</h3><dl class="legend">` +
    rows
      .map(
        (r) =>
          `<dt id="${anchor(r.key)}" data-plugin="${h(r.by)}"><span class="badge l-${h(r.level)}">${h(r.level)}</span> ${h(r.title)} <span class="muted"><code>${h(r.code.replace(/^(held|drop|step):.*$/, '$1'))}</code> by ${h(r.by)}</span></dt>` +
          `<dd data-plugin="${h(r.by)}">${h(r.means)}${todoList(r.todo)}</dd>`,
      )
      .join('') +
    '</dl></section>'
  )
}

function warningsBlock(
  warnings: readonly string[],
  notes: Record<string, string> = {},
  noteExplain: Record<string, Explanation> = {},
): string {
  const all = [
    ...warnings.map((w) => `<li>${h(w)}</li>`),
    ...Object.entries(notes).map(([p, n]) => {
      const x = noteExplain[p]
      return `<li>${h(p)}: ${h(n)}${x === undefined ? '' : explainBlock({ ...x, why: undefined })}</li>`
    }),
  ]
  if (all.length === 0) return ''
  return `<section class="card warn"><h3>Warnings and notes (${all.length})</h3><ul>${all.join('')}</ul></section>`
}

const badge = (action: CandidateView['action']): string =>
  `<span class="badge a-${action}">${h(ACTION_LABELS[action])}</span>`

const costBadge = (cost: string | null): string =>
  cost === null
    ? '<span class="muted">not said</span>'
    : `<span class="cost c-${h(cost)}">${h(cost)}</span>`

function objectionsBlock(c: CandidateView): string {
  if (c.objections.length === 0) return ''
  return (
    '<ul class="objections">' +
    c.objections
      .map(
        (o) =>
          `<li class="o-${h(o.level)}"><span class="level">${h(o.level)}</span> <a href="#${anchor(`${o.by}/${o.code}`)}"><code>${h(o.code)}</code></a> <span class="muted">by ${h(o.by)}</span>: ${h(o.reason)}</li>`,
      )
      .join('') +
    '</ul>'
  )
}

/** How the web view's clean takes a row; see {@link tickKinds}. */
export type TickKind = 'group' | 'alone' | null

/**
 * Whether the web view's clean can take each row of `view`, and how, by id.
 * `group`: it deletes by default, so a group tick takes it. `alone`: it is
 * held for review or protested, so only its own tick takes it, and that tick
 * allows its protests for it alone; or it waits on rows inside it that can
 * all be ticked, so it runs only with them. Null: nothing lifts what stops
 * it (a refusal, here or in a row it waits on), or there is nothing to delete.
 */
export function tickKinds(view: PlanView): Map<string, TickKind> {
  const byId = new Map(view.groups.flatMap((g) => g.candidates).map((c) => [c.id, c]))
  const kinds = new Map<string, TickKind>()
  const kindOf = (id: string, seen: ReadonlySet<string>): TickKind => {
    const known = kinds.get(id)
    if (known !== undefined) return known
    const c = byId.get(id)
    let kind: TickKind = null
    if (c?.action === 'run') kind = 'group'
    else if (c?.action === 'review') kind = 'alone'
    else if (c?.action === 'blocked' && !seen.has(id)) {
      const inner = new Set([...seen, id])
      kind = c.requires.every((r) => kindOf(r, inner) !== null) ? 'alone' : null
    }
    kinds.set(id, kind)
    return kind
  }
  for (const id of byId.keys()) kindOf(id, new Set())
  return kinds
}

/** The protest codes a tick on `c` allows for it alone: those the plan's `allow` does not already. */
export const protestCodes = (c: CandidateView, allow: readonly string[] = []): string[] => [
  ...new Set(
    c.objections.filter((o) => o.level === 'protest' && !allow.includes(o.code)).map((o) => o.code),
  ),
]

/** A row's tick cell: its checkbox, or a dash with why it has none. */
function tickCell(c: CandidateView, kind: TickKind, allow: readonly string[]): string {
  if (kind === null) {
    const why =
      c.action === 'blocked' ? 'a row it waits on cannot be cleaned' : ACTION_LABELS[c.action]
    return `<td class="tick"><span class="muted" title="${h(`cannot be cleaned: ${why}`)}">-</span></td>`
  }
  const codes = c.action === 'review' ? protestCodes(c, allow) : []
  const note =
    c.action === 'review'
      ? `<div class="tick-note">a yes for this row only${codes.length === 0 ? '' : `, allowing ${codes.map((code) => `<code>${h(code)}</code>`).join(' ')}`}</div>`
      : c.action === 'blocked'
        ? '<div class="tick-note">runs only with the rows it waits on</div>'
        : ''
  return (
    `<td class="tick"><input type="checkbox" class="tick" data-id="${h(c.id)}" data-kind="${kind}"` +
    ` data-bytes="${c.bytes ?? ''}" data-codes="${h(JSON.stringify(codes))}" aria-label="${h(`clean ${c.label}`)}">${note}</td>`
  )
}

/** The web view's tick for each row, and the plan's allow; absent in a report. */
interface Select {
  kinds: ReadonlyMap<string, TickKind>
  allow: readonly string[]
}

function candidateRow(c: CandidateView, raw: RawOptions | undefined, select?: Select): string {
  const kind =
    c.subkind === null ? h(c.kind) : `${h(c.kind)}<br><span class="muted">${h(c.subkind)}</span>`
  const detail =
    c.explain !== undefined || c.actionDetail === null
      ? ''
      : `<div class="detail">${h(c.actionDetail)}</div>`
  const explained = c.explain === undefined ? '' : explainBlock(c.explain, c.explainKey)
  return (
    `<tr data-plugin="${h(c.owner)}" data-cost="${h(c.cost ?? 'not said')}" data-action="${h(c.action)}">` +
    (select === undefined ? '' : tickCell(c, select.kinds.get(c.id) ?? null, select.allow)) +
    `<td>${badge(c.action)}${detail}</td>` +
    `<td class="path"><div title="${h(c.label)}">${h(c.where)}</div><div class="why">${h(c.why)}</div>${objectionsBlock(c)}${explained}${rawFold(c.id, raw)}</td>` +
    `<td>${kind}</td>` +
    `<td>${costBadge(c.cost)}</td>` +
    `<td class="num">${c.bytes === null ? '<span class="muted">-</span>' : h(formatBytes(c.bytes))}</td>` +
    `<td class="num">${c.idleHours === null ? '<span class="muted">-</span>' : h(formatIdle(c.idleHours))}</td>` +
    '</tr>'
  )
}

/** A plan table's columns and head; `select` adds the web view's tick column first. */
const head = (select: boolean): string =>
  `<colgroup>${select ? '<col class="c-tick">' : ''}<col class="c-action"><col><col class="c-kind"><col class="c-cost"><col class="c-size"><col class="c-idle"></colgroup>` +
  `<thead><tr>${select ? '<th><span class="sr">Clean</span></th>' : ''}<th>By default</th><th>Path and why</th><th>Kind</th><th>Cost</th><th class="num">Size</th><th class="num" title="Read from the reason text">Idle</th></tr></thead>`

const sizeText = (t: Tally): string => (t.count - t.unsized === 0 ? '-' : formatBytes(t.bytes))

/** A plugin's cost cell: its one cost, or each cost with its count and size. */
function costsCell(costs: Array<{ cost: string } & Tally>): string {
  const pill = (cost: string): string => costBadge(cost === 'not said' ? null : cost)
  if (costs.length === 1) return pill(costs[0]!.cost)
  return costs
    .map((c) => `<span class="nowrap">${pill(c.cost)} ${c.count} · ${h(sizeText(c))}</span>`)
    .join(', ')
}

/**
 * What a plain clean would delete, one row per plugin with the costs of its
 * rows, then one line of totals by cost.
 */
function wouldDeleteTable(wd: PlanView['wouldDelete']): string {
  if (wd.byPlugin.length === 0) return ''
  const rows = wd.byPlugin
    .map(
      (r) =>
        `<tr><td>${h(r.plugin)}</td><td class="num">${r.count}</td><td class="num">${h(sizeText(r))}</td><td>${costsCell(r.costs)}</td></tr>`,
    )
    .join('')
  const byCost = wd.byCost.map((c) => `${c.cost} ${tallyText(c)}`).join(' · ')
  return (
    '<table class="mini summary"><thead><tr><th>Plugin</th><th class="num">Items</th><th class="num">Size</th><th>Cost of deleting</th></tr></thead>' +
    `<tbody>${rows}</tbody></table>` +
    `<p class="muted by-cost">By cost: ${h(byCost)}</p>`
  )
}

/**
 * The plan view's "what would clean delete" summary, its counts, its meta, and
 * each plugin's candidates. `select` gives each row a tick for the web view's
 * clean (see {@link tickKinds}); a report has none.
 */
export function renderPlan(view: PlanView, raw?: RawOptions, select = false): string {
  const ticks = select ? { kinds: tickKinds(view), allow: view.allow } : undefined
  const wd = view.wouldDelete
  const counts = ACTIONS.filter((a) => view.byAction[a].count > 0)
    .map((a) => `<li>${badge(a)} ${h(tallyText(view.byAction[a]))}</li>`)
    .join('')
  const summary =
    `<section class="card hero"><h2>What a plain <code>clean</code> would delete</h2>` +
    `<p class="big">${h(tallyText(wd.total))}</p>` +
    (wd.total.count === 0
      ? '<p class="muted">Nothing runs by default. Held and refused items stay; see each plugin below.</p>'
      : wouldDeleteTable(wd)) +
    `<p class="muted">Of ${h(tallyText(view.total))} found.</p>` +
    `<ul class="counts">${counts}</ul></section>`
  const meta =
    '<section class="card meta"><dl>' +
    `<dt>Made</dt><dd>${h(when(view.createdAt))}</dd>` +
    `<dt>Targets</dt><dd>${list(view.targets)}</dd>` +
    `<dt>Ignored</dt><dd>${list(view.ignore)}</dd>` +
    (view.allow.length > 0 ? `<dt>Allowed</dt><dd>${list(view.allow)}</dd>` : '') +
    (view.pick.length > 0 ? `<dt>Picked</dt><dd>${list(view.pick)}</dd>` : '') +
    (view.spare.length > 0 ? `<dt>Spared</dt><dd>${list(view.spare)}</dd>` : '') +
    '</dl></section>'
  const groups = view.groups
    .filter((g) => g.candidates.length > 0)
    .map(
      (g) =>
        `<section class="group" data-plugin="${h(g.plugin)}"><h3>${h(g.plugin)} <span class="muted">${h(tallyText(g.total))}; deletes ${h(tallyText(g.runs))}</span></h3>` +
        `<div class="scroll"><table class="rows">${head(select)}<tbody>${g.candidates.map((c) => candidateRow(c, raw, ticks)).join('')}</tbody></table></div></section>`,
    )
    .join('')
  const none =
    view.total.count === 0 ? '<p class="card muted">No plugin proposed anything.</p>' : ''
  return (
    summary +
    warningsBlock(view.warnings, view.notes, view.noteExplain) +
    meta +
    none +
    groups +
    legendBlock(view.legend) +
    rawDoc(raw)
  )
}

/** The text after a headline's label: `14 deleted, 17.4 GB freed · 10 refused`. */
const headlineRest = (r: ResultSummary): string =>
  r.headline.startsWith(`${r.label}: `) ? r.headline.slice(r.label.length + 2) : r.headline

/** One row of a result card: its short name, size and words, and its facts in a fold. */
function resultRow(row: ResultRow, sized: boolean, raw: RawOptions | undefined): string {
  const size =
    sized && row.bytes !== null && row.bytes > 0
      ? `<span class="rr-size">${h(formatBytes(row.bytes))}</span>`
      : ''
  const text = row.text === null ? '' : `<span class="rr-text">${h(row.text)}</span>`
  const facts =
    row.details.length === 0
      ? ''
      : '<dl class="rr-details">' +
        row.details
          .map(
            (d) =>
              `<dt>${h(d.label)}</dt><dd>${d.label === 'Exact message' ? `<pre>${h(d.value)}</pre>` : `<code>${h(d.value)}</code>`}</dd>`,
          )
          .join('') +
        '</dl>'
  const fold = facts + rawFold(row.id, raw)
  const line =
    `<span class="rr-name path" title="${h(row.full)}">${h(row.name)}</span>${size}` +
    (row.kind === '' || row.kind === 'warning'
      ? ''
      : `<span class="rr-kind muted">${h(row.kind)}</span>`) +
    text
  return fold === ''
    ? `<li class="result-row"><div class="rr-line">${line}</div></li>`
    : `<li class="result-row"><details><summary class="rr-line">${line}</summary>${fold}</details></li>`
}

/** One card: the cause once (title, what it means, why, what to do), then its rows. */
function resultCard(
  card: ResultCard,
  key: ResultSection['key'],
  raw: RawOptions | undefined,
): string {
  const sized = key === 'deleted' || key === 'would-run'
  const total =
    card.bytes === undefined || card.bytes.count === card.bytes.unsized
      ? ''
      : ` <span class="rc-total">${h(formatBytes(card.bytes.bytes))}</span>`
  return (
    `<div class="result-card rc-${h(key)}">` +
    `<div class="rc-head"><strong>${h(card.title)}</strong> <span class="muted">${card.rows.length} ${card.rows.length === 1 ? 'row' : 'rows'}</span>${total}</div>` +
    (card.means === undefined ? '' : `<p class="means">${h(card.means)}</p>`) +
    (card.why === undefined ? '' : `<p class="why-row">${h(card.why)}</p>`) +
    (card.todo === undefined || card.todo.length === 0
      ? ''
      : `<p class="todo-head">What you can do:</p>${todoList(card.todo)}`) +
    `<ul class="result-rows">${card.rows.map((r) => resultRow(r, sized, raw)).join('')}</ul>` +
    '</div>'
  )
}

/**
 * A run's results: the outcome and its headline, then each kind of result
 * (deleted, refused, failed, skipped, notes) with rows of one cause in one
 * card. The web clean, History and the report all draw this.
 */
export function renderResults(r: ResultSummary, raw?: RawOptions): string {
  const sections = r.sections
    .map(
      (s) =>
        `<section class="result-section rs-${h(s.key)}"><h3>${h(s.title)} <span class="muted">${s.count}</span></h3>` +
        s.cards.map((c) => resultCard(c, s.key, raw)).join('') +
        '</section>',
    )
    .join('')
  return (
    `<div class="result-head o-${h(r.outcome)}"><span class="badge o-${h(r.outcome)}">${h(r.label)}</span>` +
    `<span class="big">${h(headlineRest(r))}</span></div>` +
    (sections === '' ? '<p class="muted">No rows ran.</p>' : sections)
  )
}

/** The receipt view: its results (see {@link renderResults}), then when it ran and from what plan. */
export function renderReceipt(view: ReceiptView, raw?: RawOptions): string {
  const meta =
    '<details class="card receipt-meta"><summary>When it ran, and its plan</summary><dl>' +
    `<dt>Started</dt><dd>${h(when(view.startedAt))}</dd>` +
    `<dt>Finished</dt><dd>${h(when(view.finishedAt))}</dd>` +
    `<dt>Plan</dt><dd><code>${h(view.source)}</code></dd>` +
    `<dt>Status</dt><dd><code>${h(view.status)}</code></dd>` +
    '</dl>' +
    (view.planFound
      ? ''
      : '<p class="muted">Its plan was not found, so sizes the receipt did not record are not shown.</p>') +
    '</details>'
  return (
    `<section class="card hero results">${renderResults(view.summary, raw)}</section>` +
    meta +
    rawDoc(raw)
  )
}

/** The phases, in the README's words, for a person new to the tool. */
export const HOW_IT_WORKS = `
<p>Each <strong>plugin</strong> knows one kind of thing that can go: git worktrees and branches, cargo
<code>target/</code> folders, <code>node_modules</code>, editor state for folders that are gone, caches.
A plugin proposes <strong>candidates</strong> and may <strong>object</strong> to any candidate. The core
decides what runs, checks again, and has each owner delete its own candidates, with one flat plan and one
receipt.</p>
<ol class="phases">
<li><strong>detect</strong> - each plugin says whether it runs here, with a note when it runs degraded.</li>
<li><strong>scope / roots</strong> - a plugin adds roots to look in, and the folders outside the targets it may delete in.</li>
<li><strong>discover</strong> - each plugin proposes candidates. Duplicates are one; the first plugin's stands.</li>
<li><strong>object</strong> - each plugin objects to any candidate: <code>refuse</code> blocks, <code>protest</code>
needs <code>--allow &lt;code&gt;</code>, <code>note</code> does not gate.</li>
<li><strong>plan</strong> - the default runs every candidate nothing refuses or protests and no owner holds for review.
A <code>lost</code> candidate is held: it runs only when picked with <code>--pick</code>, with <code>--allow</code> for the code that protests the loss
(<code>discard-user-data</code>, or the owner's own, such as git's <code>abandon-unmerged</code>).
An <code>--allow</code> covers every row with that code in the plan.</li>
<li><strong>clean</strong>, in four steps:
<ul>
<li><strong>re-check</strong> - discovers and objects again; a vanished candidate is <code>gone</code>, one whose evidence moved is <code>changed</code>, a new refusal <code>blocked</code>.</li>
<li><strong>prepare</strong> - every plugin, before the delete; a throw stops only that candidate.</li>
<li><strong>delete</strong> - the owner deletes and returns the receipt sentence.</li>
<li><strong>deleted</strong> - every other plugin is told; best effort, failures go in the receipt.</li>
</ul></li>
</ol>
<p><strong>Cost of deleting:</strong> <code>none</code> (nothing you would miss: it is unused, or
belongs to something already gone), <code>re-download</code> (it can be fetched again),
<code>rebuild</code> (it can be built again) or <code>lost</code> (gone for good).</p>
<p>The commands: <code>status</code> looks, <code>plan -o plan.json</code> saves what it found,
<code>clean</code> deletes after asking. This page runs the look, and cleans the rows you tick: it
checks them again, shows what would be deleted, and deletes only when you confirm, as
<code>clean --plan</code> runs a saved plan. Ticking a held row is a yes for that row alone, as in
<code>clean -i</code>.</p>
`
