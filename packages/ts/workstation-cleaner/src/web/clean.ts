/**
 * The web view's clean as HTML: the group ticks, the confirmation a dry run
 * builds, and the progress while a clean runs. Plain strings, no DOM and no
 * Node, as `render.ts` is.
 */

import type { CleanProgressEvent, CleanStatus, CleanView, ProgressEvent } from './model.ts'
import { foldProgress, renderProgress } from './progress.ts'
import { escapeHtml as h, formatBytes, tallyText } from './render.ts'

/** One way to tick a group of rows: by plugin, by cost or by default action. */
export interface TickGroup {
  /** The row's `data-` attribute it matches: `plugin`, `cost` or `action`. */
  by: 'plugin' | 'cost' | 'action'
  label: string
  values: Array<{ value: string; label: string; count: number }>
}

/** The group ticks: one checkbox per plugin, cost and default action that has rows a group tick takes. */
export function renderTickGroups(groups: readonly TickGroup[]): string {
  return groups
    .filter((g) => g.values.length > 0)
    .map(
      (g) =>
        `<div class="tick-groups"><span class="muted">${h(g.label)}</span>` +
        g.values
          .map(
            (v) =>
              `<label class="chip"><input type="checkbox" class="group-tick" data-by="${h(g.by)}" data-value="${h(v.value)}"> ${h(v.label)} <span class="muted">${v.count}</span></label>`,
          )
          .join('') +
        '</div>',
    )
    .join('')
}

/** The ticks' running total: how many rows, how many of them held, and their size. */
export function tickTotal(rows: number, held: number, bytes: number, unsized: number): string {
  if (rows === 0) return 'Nothing ticked.'
  const size = tallyText({ count: rows, bytes, unsized }).replace(/^\d+ items?, /, '')
  return `${rows} ticked${held === 0 ? '' : ` (${held} held, each a yes for itself)`}, ${size}`
}

const sizeOf = (bytes: number | null): string =>
  bytes === null ? '<span class="muted">-</span>' : h(formatBytes(bytes))

/**
 * The confirmation, from a dry run of the ticked rows after the re-check:
 * how many would be deleted and their size, by plugin; each held row being
 * allowed, with its protests; each `lost` row; and each ticked row the
 * re-check left out, with why.
 */
export function renderConfirm(view: CleanView): string {
  if (view.run.length === 0) {
    return (
      '<p class="big">Nothing would be deleted.</p>' +
      '<p>The re-check left out every ticked row; see why below.</p>' +
      droppedBlock(view)
    )
  }
  const plugins =
    '<table class="mini summary"><thead><tr><th>Plugin</th><th class="num">Items</th><th class="num">Size</th></tr></thead><tbody>' +
    view.byPlugin
      .map(
        (p) =>
          `<tr><td>${h(p.plugin)}</td><td class="num">${p.count}</td><td class="num">${p.count === p.unsized ? '-' : h(formatBytes(p.bytes))}</td></tr>`,
      )
      .join('') +
    '</tbody></table>'
  const allowed =
    view.allowed.length === 0
      ? ''
      : `<section class="confirm-part warn-part"><h3>Held rows you are allowing (${view.allowed.length})</h3>` +
        '<p class="muted">Each tick is a yes for that row alone, as answering yes in <code>clean -i</code>: another row with the same code is not covered.</p><ul class="confirm-list">' +
        view.allowed
          .map(
            (r) =>
              `<li><code>${h(r.label)}</code> <span class="muted">${sizeOf(r.bytes)}</span>` +
              (r.held ? ` <span class="badge a-review">held by ${h(r.owner)}</span>` : '') +
              (r.protests.length === 0
                ? ''
                : '<ul>' +
                  r.protests
                    .map(
                      (o) =>
                        `<li><code>${h(o.code)}</code> <span class="muted">by ${h(o.by)}</span>: ${h(o.reason)}</li>`,
                    )
                    .join('') +
                  '</ul>') +
              '</li>',
          )
          .join('') +
        '</ul></section>'
  const lost =
    view.lost.length === 0
      ? ''
      : `<section class="confirm-part lost-part"><h3>Lost for good (${view.lost.length})</h3>` +
        '<p class="muted">Nothing fetches or builds these again.</p><ul class="confirm-list">' +
        view.lost
          .map(
            (r) =>
              `<li><code>${h(r.label)}</code> <span class="muted">${sizeOf(r.bytes)}</span></li>`,
          )
          .join('') +
        '</ul></section>'
  return (
    `<p class="big">Delete ${h(tallyText(view.total))}</p>` +
    plugins +
    allowed +
    lost +
    droppedBlock(view) +
    '<p class="muted">Confirm deletes these rows only. Each is checked once more first: a row that changed since is left out, never another added.</p>'
  )
}

function droppedBlock(view: CleanView): string {
  if (view.dropped.length === 0) return ''
  return (
    `<section class="confirm-part"><h3>Left out by the re-check (${view.dropped.length})</h3>` +
    '<div class="scroll"><table class="rows dropped"><thead><tr><th>Reason</th><th>Row</th><th>Why</th></tr></thead><tbody>' +
    view.dropped
      .map(
        (d) =>
          `<tr><td><span class="badge d-${h(d.reason)}">${h(d.reason)}</span></td><td class="path">${h(d.label)}</td><td>${h(d.detail)}</td></tr>`,
      )
      .join('') +
    '</tbody></table></div></section>'
  )
}

const RESULTS: Record<string, string> = {
  running: 'running',
  ok: 'deleted',
  failed: 'failed',
  skipped: 'skipped',
  'would-run': 'would run',
}

/**
 * A clean's progress: while it checks again, the survey's own progress
 * card; then each row's step as it runs and ends. `labels` names each id
 * with `~` for home, when the page has it.
 */
export function renderCleanProgress(
  status: CleanStatus,
  events: readonly CleanProgressEvent[],
  labels: ReadonlyMap<string, string> = new Map(),
): string {
  const surveyed = events.filter(
    (e): e is ProgressEvent => e.type !== 'checked' && e.type !== 'step',
  )
  const checked = events.find((e) => e.type === 'checked')
  const steps = new Map<string, { state: string; error: string | null }>()
  for (const e of events) {
    if (e.type === 'step') {
      steps.set(e.id, { state: e.state, error: 'error' in e ? e.error : null })
    }
  }
  const what = status.dryRun ? 'Dry run' : 'Clean'
  const check = renderProgress(
    {
      state: checked === undefined ? status.state : 'done',
      elapsedMs: status.elapsedMs,
      ...(status.error === undefined ? {} : { error: status.error }),
    },
    foldProgress(surveyed),
    `${what}: re-check`,
  )
  const done = [...steps.values()].filter((s) => s.state !== 'running').length
  const head =
    checked === undefined
      ? ''
      : `<p class="progress-head">${h(what)}: ${checked.type === 'checked' ? checked.run : 0} to run, ${done} done` +
        (status.state === 'failed' ? `; failed: ${h(status.error ?? 'unknown error')}` : '') +
        '</p>'
  const rows = [...steps]
    .map(
      ([id, s]) =>
        `<tr><td><span class="badge r-${h(s.state)}">${h(RESULTS[s.state] ?? s.state)}</span></td>` +
        `<td class="path">${h(labels.get(id) ?? id)}</td><td>${s.error === null ? '' : `<span class="error">${h(s.error)}</span>`}</td></tr>`,
    )
    .join('')
  const table =
    rows === ''
      ? ''
      : `<div class="scroll"><table class="rows progress"><thead><tr><th>Step</th><th>Row</th><th>Error</th></tr></thead><tbody>${rows}</tbody></table></div>`
  return `<details class="recheck"${checked === undefined ? ' open' : ''}><summary>The re-check</summary>${check}</details>${head}${table}`
}
