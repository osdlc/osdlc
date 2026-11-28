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
  type PlanView,
  type ReceiptView,
  type StepView,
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

function warningsBlock(warnings: readonly string[], notes: Record<string, string> = {}): string {
  const all = [...warnings, ...Object.entries(notes).map(([p, n]) => `${p}: ${n}`)]
  if (all.length === 0) return ''
  return (
    `<section class="card warn"><h3>Warnings and notes (${all.length})</h3><ul>` +
    all.map((w) => `<li>${h(w)}</li>`).join('') +
    '</ul></section>'
  )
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
          `<li class="o-${h(o.level)}"><span class="level">${h(o.level)}</span> <code>${h(o.code)}</code> <span class="muted">by ${h(o.by)}</span>: ${h(o.reason)}</li>`,
      )
      .join('') +
    '</ul>'
  )
}

function candidateRow(c: CandidateView): string {
  const kind =
    c.subkind === null ? h(c.kind) : `${h(c.kind)}<br><span class="muted">${h(c.subkind)}</span>`
  const detail = c.actionDetail === null ? '' : `<div class="detail">${h(c.actionDetail)}</div>`
  return (
    `<tr data-plugin="${h(c.owner)}" data-cost="${h(c.cost ?? 'not said')}" data-action="${h(c.action)}">` +
    `<td>${badge(c.action)}${detail}</td>` +
    `<td class="path"><div title="${h(c.label)}">${h(c.where)}</div><div class="why">${h(c.why)}</div>${objectionsBlock(c)}</td>` +
    `<td>${kind}</td>` +
    `<td>${costBadge(c.cost)}</td>` +
    `<td class="num">${c.bytes === null ? '<span class="muted">-</span>' : h(formatBytes(c.bytes))}</td>` +
    `<td class="num">${c.idleHours === null ? '<span class="muted">-</span>' : h(formatIdle(c.idleHours))}</td>` +
    '</tr>'
  )
}

const HEAD =
  '<colgroup><col class="c-action"><col><col class="c-kind"><col class="c-cost"><col class="c-size"><col class="c-idle"></colgroup>' +
  '<thead><tr><th>By default</th><th>Path and why</th><th>Kind</th><th>Cost</th><th class="num">Size</th><th class="num" title="Read from the reason text">Idle</th></tr></thead>'

function summaryTable(rows: Array<{ name: string } & Tally>, head: string): string {
  if (rows.length === 0) return ''
  return (
    `<table class="mini"><thead><tr><th>${h(head)}</th><th class="num">Items</th><th class="num">Size</th></tr></thead><tbody>` +
    rows
      .map(
        (r) =>
          `<tr><td>${h(r.name)}</td><td class="num">${r.count}</td><td class="num">${r.count - r.unsized === 0 ? '-' : h(formatBytes(r.bytes))}</td></tr>`,
      )
      .join('') +
    '</tbody></table>'
  )
}

/** The plan view's "what would clean delete" summary, its counts, its meta, and each plugin's candidates. */
export function renderPlan(view: PlanView): string {
  const wd = view.wouldDelete
  const counts = ACTIONS.filter((a) => view.byAction[a].count > 0)
    .map((a) => `<li>${badge(a)} ${h(tallyText(view.byAction[a]))}</li>`)
    .join('')
  const summary =
    `<section class="card hero"><h2>What a plain <code>clean</code> would delete</h2>` +
    `<p class="big">${h(tallyText(wd.total))}</p>` +
    (wd.total.count === 0
      ? '<p class="muted">Nothing runs by default. Held and refused items stay; see each plugin below.</p>'
      : `<div class="split">${summaryTable(
          wd.byPlugin.map((r) => ({ name: r.plugin, ...r })),
          'Plugin',
        )}${summaryTable(
          wd.byCost.map((r) => ({ name: r.cost, ...r })),
          'Cost of deleting',
        )}</div>`) +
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
        `<div class="scroll"><table class="rows">${HEAD}<tbody>${g.candidates.map(candidateRow).join('')}</tbody></table></div></section>`,
    )
    .join('')
  const none =
    view.total.count === 0 ? '<p class="card muted">No plugin proposed anything.</p>' : ''
  return summary + warningsBlock(view.warnings, view.notes) + meta + none + groups
}

const RESULT_LABELS: Record<StepView['result'], string> = {
  ok: 'deleted',
  failed: 'failed',
  skipped: 'skipped',
  'would-run': 'would run',
}

function stepRow(s: StepView): string {
  const c = s.candidate
  const said = [
    s.sentence === null ? '' : `<div>${h(s.sentence)}</div>`,
    s.error === null ? '' : `<div class="error">${h(s.error)}</div>`,
    ...s.prepared.map((p) => `<div class="muted">prepared: ${h(p)}</div>`),
    ...s.notifyErrors.map((n) => `<div class="error">${h(n.plugin)}: ${h(n.error)}</div>`),
  ].join('')
  return (
    `<tr data-result="${h(s.result)}">` +
    `<td><span class="badge r-${h(s.result)}">${h(RESULT_LABELS[s.result])}</span></td>` +
    `<td class="path"><div>${h(c?.where ?? s.label)}</div>${c === null ? '' : `<div class="why">${h(c.why)}</div>`}</td>` +
    `<td>${h(s.owner)}</td>` +
    `<td>${c === null ? '<span class="muted">-</span>' : costBadge(c.cost)}</td>` +
    `<td class="num">${c?.bytes == null ? '<span class="muted">-</span>' : h(formatBytes(c.bytes))}</td>` +
    `<td>${said}</td></tr>`
  )
}

/** The receipt view: its status, what was freed, each step and each candidate left out. */
export function renderReceipt(view: ReceiptView): string {
  const ok = view.steps.filter((s) => s.result === 'ok').length
  const freed =
    view.freed.count === 0
      ? 'nothing'
      : view.freed.count === view.freed.unsized
        ? 'size not recorded'
        : formatBytes(view.freed.bytes) +
          (view.freed.unsized > 0 ? ` (+${view.freed.unsized} not sized)` : '')
  const summary =
    `<section class="card hero"><h2>Receipt <span class="badge s-${h(view.status)}">${h(view.status)}</span></h2>` +
    `<p class="big">${ok} deleted, ${view.failed} failed, ${view.skipped} skipped, ${view.dropped.length} left out</p>` +
    `<p>Freed: <strong>${h(freed)}</strong></p>` +
    (view.planFound
      ? ''
      : '<p class="muted">A receipt records ids and sentences only. Its plan was not found, so sizes and reasons are not shown. Give the plan to see them.</p>') +
    '<dl>' +
    `<dt>Started</dt><dd>${h(when(view.startedAt))}</dd>` +
    `<dt>Finished</dt><dd>${h(when(view.finishedAt))}</dd>` +
    `<dt>Plan</dt><dd><code>${h(view.source)}</code></dd>` +
    '</dl></section>'
  const steps =
    view.steps.length === 0
      ? '<p class="card muted">No steps ran.</p>'
      : '<section class="group"><h3>Steps, in the order they ran</h3><div class="scroll"><table class="rows">' +
        '<colgroup><col class="c-result"><col class="c-rpath"><col class="c-plugin"><col class="c-cost"><col class="c-size"><col></colgroup>' +
        '<thead><tr><th>Result</th><th>Path</th><th>Plugin</th><th>Cost</th><th class="num">Size</th><th>What happened</th></tr></thead><tbody>' +
        view.steps.map(stepRow).join('') +
        '</tbody></table></div></section>'
  const dropped =
    view.dropped.length === 0
      ? ''
      : '<section class="group"><h3>Left out, and why</h3><div class="scroll"><table class="rows">' +
        '<colgroup><col class="c-result"><col class="c-rpath"><col></colgroup>' +
        '<thead><tr><th>Reason</th><th>Id</th><th>Detail</th></tr></thead><tbody>' +
        view.dropped
          .map(
            (d) =>
              `<tr><td><span class="badge d-${h(d.reason)}">${h(d.reason)}</span></td><td class="path">${h(d.label)}</td><td>${h(d.detail)}</td></tr>`,
          )
          .join('') +
        '</tbody></table></div></section>'
  return summary + warningsBlock(view.warnings) + steps + dropped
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
A <code>lost</code> candidate is always held and needs <code>--allow discard-user-data</code>.</li>
<li><strong>clean</strong>, in four steps:
<ul>
<li><strong>re-check</strong> - discovers and objects again; a vanished candidate is <code>gone</code>, one whose evidence moved is <code>changed</code>, a new refusal <code>blocked</code>.</li>
<li><strong>prepare</strong> - every plugin, before the delete; a throw stops only that candidate.</li>
<li><strong>delete</strong> - the owner deletes and returns the receipt sentence.</li>
<li><strong>deleted</strong> - every other plugin is told; best effort, failures go in the receipt.</li>
</ul></li>
</ol>
<p><strong>Cost of deleting:</strong> <code>re-download</code> (it can be fetched again), <code>rebuild</code>
(it can be built again) or <code>lost</code> (gone for good).</p>
<p>The commands: <code>status</code> looks, <code>plan -o plan.json</code> saves what it found,
<code>clean</code> deletes after asking. This page runs the look only.</p>
`
