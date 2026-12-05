/**
 * The web view's script: sign in with the boot token, then draw each tab from
 * the server's routes, and clean the rows a person ticks once they confirm
 * what a dry run of them shows. The plan and receipt views are `render.ts`'s,
 * the same markup the `report` command writes to a file, with a tick per row.
 */

import type { ConfigReport, PluginRow } from '../cli.ts'
import { renderCleanProgress, renderConfirm, renderTickGroups, tickTotal } from './clean.ts'
import {
  ACTION_LABELS,
  ACTIONS,
  type CleanProgressEvent,
  type CleanRequest,
  type CleanStatus,
  type CleanView,
  type HistoryView,
  type PlanView,
  type ProgressEvent,
  type ReceiptEntry,
  type ReceiptView,
  type SurveyStatus,
} from './model.ts'
import { foldProgress, renderProgress } from './progress.ts'
import {
  escapeHtml as h,
  formatBytes,
  HOW_IT_WORKS,
  rawJson,
  renderPlan,
  renderReceipt,
  rowData,
  tallyText,
  tickKinds,
} from './render.ts'

const TOKEN_KEY = 'workstation-cleaner.token'

const $ = (id: string): HTMLElement => document.getElementById(id)!

let token = ''
try {
  token = sessionStorage.getItem(TOKEN_KEY) ?? ''
} catch {
  // Storage off: the token lasts until a reload.
}

function keep(value: string): void {
  token = value
  try {
    sessionStorage.setItem(TOKEN_KEY, value)
  } catch {
    // As above.
  }
}

/** Trade the one-shot boot token for the bearer token. */
async function signIn(boot: string): Promise<boolean> {
  const res = await fetch('/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ boot }),
    cache: 'no-store',
  })
  if (!res.ok) return false
  const body = (await res.json()) as { token?: unknown }
  if (typeof body.token !== 'string') return false
  keep(body.token)
  return true
}

/**
 * One API call with the bearer token, and `send` as its JSON body when given; throws
 * with the server's message, or `notFound` for a 404.
 */
async function api<T>(
  path: string,
  method: 'GET' | 'POST' = 'GET',
  notFound?: string,
  send?: unknown,
): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(send === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(send === undefined ? {} : { body: JSON.stringify(send) }),
    cache: 'no-store',
  })
  if (res.status === 401) throw new Error('signed out: start the server again for a new link')
  if (res.status === 404 && notFound !== undefined) throw new Error(notFound)
  const body = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`)
  return body
}

const errorCard = (err: unknown): string =>
  `<p class="card error">${h(err instanceof Error ? err.message : String(err))}</p>`

// ---------------------------------------------------------------- raw JSON

/** Where a view's raw JSON comes from, and what to say when the server no longer has it. */
interface RawSource {
  path: string
  /** The name a download gets. */
  file: string
  gone: string
}

/** The raw JSON the page has asked for, by route: each is fetched once, when first wanted. */
const rawCache = new Map<string, Promise<unknown>>()

function rawOf(source: RawSource): Promise<unknown> {
  let answer = rawCache.get(source.path)
  if (answer === undefined) {
    answer = api<unknown>(source.path, 'GET', source.gone)
    // A failure is not kept, so the next ask tries again.
    answer.catch(() => rawCache.delete(source.path))
    rawCache.set(source.path, answer)
  }
  return answer
}

/** What the open raw view shows, for Copy and Download. */
const shown: { text: string; file: string; ask: number } = { text: '', file: '', ask: 0 }

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()))

/** Open the raw view on `source`: its data, re-formatted with two-space indents. */
async function showRaw(title: string, source: RawSource): Promise<void> {
  const ask = ++shown.ask
  const dialog = $('raw') as HTMLDialogElement
  const buttons = ['raw-copy', 'raw-download'].map((id) => $(id) as HTMLButtonElement)
  $('raw-title').textContent = title
  $('raw-size').textContent = ''
  $('raw-state').textContent = 'Loading...'
  $('raw-text').textContent = ''
  for (const b of buttons) b.disabled = true
  if (!dialog.open) dialog.showModal()
  try {
    const text = rawJson(await rawOf(source))
    // The dialog shows first: a large plan's text takes a moment to lay out.
    await nextFrame()
    if (ask !== shown.ask) return
    Object.assign(shown, { text: `${text}\n`, file: source.file })
    $('raw-text').textContent = text
    $('raw-size').textContent = formatBytes(new Blob([shown.text]).size)
    $('raw-state').textContent = ''
    for (const b of buttons) b.disabled = false
  } catch (err) {
    if (ask === shown.ask)
      $('raw-state').textContent = err instanceof Error ? err.message : String(err)
  }
}

async function copyRaw(): Promise<void> {
  try {
    await navigator.clipboard.writeText(shown.text)
    $('raw-state').textContent = 'Copied.'
  } catch {
    // No clipboard access: select the text, for Ctrl-C or Cmd-C.
    const range = document.createRange()
    range.selectNodeContents($('raw-text'))
    getSelection()?.removeAllRanges()
    getSelection()?.addRange(range)
    $('raw-state').textContent = 'Selected: press Ctrl-C or Cmd-C to copy.'
  }
}

function downloadRaw(): void {
  const url = URL.createObjectURL(new Blob([shown.text], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = shown.file
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** The raw source of the plan and of the receipt on show; null before there is one. */
const rawSources: { plan: RawSource | null; receipt: RawSource | null } = {
  plan: null,
  receipt: null,
}

/** Fill a row's `raw` fold from its view's JSON the first time it opens. */
function fillFold(event: Event, source: RawSource | null): void {
  const fold = event.target
  if (!(fold instanceof HTMLDetailsElement) || !fold.classList.contains('raw') || !fold.open) return
  const id = fold.dataset['rawId']
  const pre = fold.querySelector('pre')
  if (id === undefined || pre === null || source === null || fold.dataset['filled'] === 'yes')
    return
  pre.textContent = 'Loading...'
  rawOf(source).then(
    (doc) => {
      const row = rowData(doc, id)
      pre.textContent = row === undefined ? 'This row is not in the saved data.' : rawJson(row)
      fold.dataset['filled'] = 'yes'
    },
    (err: unknown) => {
      pre.textContent = err instanceof Error ? err.message : String(err)
    },
  )
}

// ---------------------------------------------------------------- tabs

const loaded = new Set<string>()

function showTab(name: string): void {
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav.tabs button')) {
    b.setAttribute('aria-selected', String(b.dataset['tab'] === name))
  }
  for (const s of document.querySelectorAll<HTMLElement>('[role=tabpanel]')) {
    s.hidden = s.id !== `tab-${name}`
  }
  if (loaded.has(name)) return
  loaded.add(name)
  if (name === 'plugins') void loadPlugins()
  if (name === 'history') void loadHistory()
}

// ---------------------------------------------------------------- status

function options(select: HTMLSelectElement, values: Array<[string, string]>): void {
  select.innerHTML =
    '<option value="">all</option>' +
    values.map(([v, label]) => `<option value="${h(v)}">${h(label)}</option>`).join('')
}

/** Show only the rows the three filters allow; hide a plugin with none left. */
function applyFilters(): void {
  const plugin = ($('f-plugin') as HTMLSelectElement).value
  const cost = ($('f-cost') as HTMLSelectElement).value
  const action = ($('f-action') as HTMLSelectElement).value
  let shown = 0
  for (const group of $('status-out').querySelectorAll<HTMLElement>('section.group')) {
    let left = 0
    for (const row of group.querySelectorAll<HTMLTableRowElement>('tbody tr')) {
      const ok =
        (plugin === '' || row.dataset['plugin'] === plugin) &&
        (cost === '' || row.dataset['cost'] === cost) &&
        (action === '' || row.dataset['action'] === action)
      row.hidden = !ok
      if (ok) left += 1
    }
    group.hidden = left === 0
    shown += left
  }
  $('f-count').textContent = `${shown} shown`
  // The group ticks and their counts follow what the filters show.
  updateTicks()
}

/** The events of the survey the server runs, or ran last, as far as this page has them. */
const seen: { run: number; events: ProgressEvent[]; next: number } = {
  run: -1,
  events: [],
  next: 0,
}

/** Asks for the survey's events since the last ask, and draws them. */
async function pollProgress(): Promise<SurveyStatus> {
  const status = await api<SurveyStatus>(`/api/survey/progress?run=${seen.run}&since=${seen.next}`)
  if (status.run !== seen.run) {
    seen.run = status.run
    seen.events = []
  }
  seen.events.push(...status.events)
  seen.next = status.next
  const box = $('progress-out') as HTMLDetailsElement
  box.hidden = status.state === 'idle'
  if (status.state === 'running') box.open = true
  $('progress-body').innerHTML = renderProgress(status, foldProgress(seen.events))
  return status
}

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function runSurvey(): Promise<void> {
  const button = $('run') as HTMLButtonElement
  button.disabled = true
  // The rows on show are no longer the survey's to clean.
  ticking = null
  updateTicks()
  // Shown again when this survey ends: until then its plan is not there to see.
  ;($('raw-plan') as HTMLButtonElement).hidden = true
  $('run-state').textContent = 'Surveying...'
  // The survey answers once, at its end; meanwhile its progress is polled.
  let ended = false
  const answer = api<PlanView>('/api/survey', 'POST').finally(() => {
    ended = true
  })
  const polling = (async () => {
    while (!ended) {
      await pollProgress().catch(() => undefined)
      await pause(250)
    }
    await pollProgress().catch(() => undefined)
  })()
  try {
    const started = Date.now()
    const view = await answer
    // The last survey's plan is not wanted again: let it go.
    if (rawSources.plan !== null) rawCache.delete(rawSources.plan.path)
    rawSources.plan =
      view.run === undefined
        ? null
        : {
            path: `/api/survey/raw?run=${view.run}`,
            file: `workstation-cleaner-plan-${view.createdAt.replace(/[:.]/g, '-')}.json`,
            gone: 'This survey’s plan is gone: a later survey has ended since. Run the survey again.',
          }
    ;($('raw-plan') as HTMLButtonElement).hidden = rawSources.plan === null
    $('status-out').innerHTML = renderPlan(view, {}, true)
    options(
      $('f-plugin') as HTMLSelectElement,
      view.plugins.map((p) => [p, p]),
    )
    options(
      $('f-cost') as HTMLSelectElement,
      view.costs.map((c) => [c, c]),
    )
    options(
      $('f-action') as HTMLSelectElement,
      ACTIONS.filter((a) => view.byAction[a].count > 0).map((a) => [a, ACTION_LABELS[a]]),
    )
    $('filters').hidden = view.total.count === 0
    applyFilters()
    setUpTicks(view)
    $('run-state').textContent =
      `Surveyed in ${((Date.now() - started) / 1000).toFixed(1)} s: ${tallyText(view.total)} found. Nothing was deleted.`
  } catch (err) {
    $('status-out').innerHTML = errorCard(err)
    $('run-state').textContent = 'The survey failed.'
  } finally {
    await polling
    // Folded away once it ends; open it to see each plugin's timings.
    ;($('progress-out') as HTMLDetailsElement).open = false
    button.disabled = false
  }
}

// ---------------------------------------------------------------- clean

/** The survey whose rows are ticked, and each row's id with `~`; null while there is none to clean from. */
let ticking: { run: number; labels: Map<string, string> } | null = null

/** A clean or its dry run is running here. */
let cleaning = false

const tickBoxes = (): HTMLInputElement[] => [
  ...$('status-out').querySelectorAll<HTMLInputElement>('input.tick'),
]

/** Whether the filters hide the row of `box`. */
const hiddenRow = (box: HTMLInputElement): boolean => box.closest('tr')?.hidden === true

/** The rows a group tick takes: those the filters show that delete by default, whose `by` is `value`; all such rows without `by`. */
const groupBoxes = (by?: string, value?: string): HTMLInputElement[] =>
  tickBoxes().filter(
    (b) =>
      b.dataset['kind'] === 'group' &&
      !hiddenRow(b) &&
      (by === undefined || b.closest('tr')?.dataset[by] === value),
  )

/** Draw the group ticks of `view`'s rows, and show the tick bar when any row has a tick. */
function setUpTicks(view: PlanView): void {
  const rows = view.groups.flatMap((g) => g.candidates)
  const kinds = tickKinds(view)
  const grouped = rows.filter((c) => kinds.get(c.id) === 'group')
  const values = (vs: string[]) => [...new Set(vs)].map((v) => ({ value: v, label: v }))
  // No group by default action: a group tick takes only one action, `run`.
  $('tick-groups').innerHTML = renderTickGroups([
    { by: 'plugin', label: 'Plugin', values: values(grouped.map((c) => c.owner)) },
    { by: 'cost', label: 'Cost', values: values(grouped.map((c) => c.cost ?? 'not said')) },
  ])
  ticking =
    view.run === undefined
      ? null
      : { run: view.run, labels: new Map(rows.map((c) => [c.id, c.label])) }
  $('select-bar').hidden = rows.every((c) => kinds.get(c.id) === null)
  updateTicks()
}

/**
 * The running total, the Clean button, and each group tick over the rows the
 * filters show: on when all its rows are ticked, half when some, off and
 * disabled when the filters show none of them.
 */
function updateTicks(): void {
  const t = { rows: 0, yes: 0, hidden: 0, bytes: 0, unsized: 0 }
  for (const b of tickBoxes()) {
    if (!b.checked) continue
    t.rows += 1
    if (b.closest('tr')?.dataset['action'] === 'review') t.yes += 1
    if (hiddenRow(b)) t.hidden += 1
    const size = b.dataset['bytes']
    if (size === undefined || size === '') t.unsized += 1
    else t.bytes += Number(size)
  }
  $('tick-total').textContent = tickTotal(t)
  ;($('clean') as HTMLButtonElement).disabled = cleaning || ticking === null || t.rows === 0
  for (const g of $('tick-groups').querySelectorAll<HTMLInputElement>('input.group-tick')) {
    const boxes = groupBoxes(g.dataset['by']!, g.dataset['value']!)
    const on = boxes.filter((b) => b.checked).length
    g.checked = boxes.length > 0 && on === boxes.length
    g.indeterminate = on > 0 && on < boxes.length
    g.disabled = boxes.length === 0
    const count = g.parentElement?.querySelector('.count')
    if (count) count.textContent = String(boxes.length)
  }
}

/** The ids of the ticked rows the filters hide. */
const hiddenTicked = (): Set<string> =>
  new Set(
    tickBoxes()
      .filter((b) => b.checked && hiddenRow(b))
      .map((b) => b.dataset['id']!),
  )

/** The ticked rows, and per protest code the held rows ticked that carry it: a yes for each alone. */
function ticked(): Pick<CleanRequest, 'ids' | 'allow'> {
  const ids: string[] = []
  const allow: Record<string, string[]> = {}
  for (const b of tickBoxes()) {
    if (!b.checked) continue
    const id = b.dataset['id']!
    ids.push(id)
    for (const code of JSON.parse(b.dataset['codes'] ?? '[]') as string[]) {
      ;(allow[code] ??= []).push(id)
    }
  }
  return { ids, allow }
}

/** The events of the clean the server runs, or ran last, as far as this page has them. */
const seenClean: { run: number; events: CleanProgressEvent[]; next: number } = {
  run: -1,
  events: [],
  next: 0,
}

async function pollClean(): Promise<CleanStatus> {
  const status = await api<CleanStatus>(
    `/api/clean/progress?run=${seenClean.run}&since=${seenClean.next}`,
  )
  if (status.run !== seenClean.run) {
    seenClean.run = status.run
    seenClean.events = []
  }
  seenClean.events.push(...status.events)
  seenClean.next = status.next
  const box = $('clean-progress')
  box.hidden = status.state === 'idle'
  box.innerHTML = renderCleanProgress(status, seenClean.events, ticking?.labels)
  return status
}

/** Send `request` and show the clean's progress until it answers. */
async function sendClean(request: CleanRequest): Promise<CleanView> {
  cleaning = true
  ;($('run') as HTMLButtonElement).disabled = true
  updateTicks()
  let ended = false
  const answer = api<CleanView>('/api/clean', 'POST', undefined, request).finally(() => {
    ended = true
  })
  const polling = (async () => {
    while (!ended) {
      await pollClean().catch(() => undefined)
      await pause(250)
    }
    await pollClean().catch(() => undefined)
  })()
  try {
    return await answer
  } finally {
    await polling
    cleaning = false
    ;($('run') as HTMLButtonElement).disabled = false
    updateTicks()
  }
}

/** The dry run the open confirmation shows, and what was ticked for it. */
let pending: { view: CleanView; allow: CleanRequest['allow'] } | null = null

/** Clean pressed: a dry run of the ticked rows, then the confirmation it builds. */
async function startClean(): Promise<void> {
  if (ticking === null) return
  const asked = ticked()
  $('clean-out').innerHTML = ''
  try {
    const view = await sendClean({ run: ticking.run, ...asked, dryRun: true })
    pending = { view, allow: asked.allow }
    $('confirm-body').innerHTML = renderConfirm(view, hiddenTicked())
    ;($('confirm-yes') as HTMLButtonElement).disabled = view.run.length === 0
    ;($('confirm-yes') as HTMLButtonElement).textContent =
      view.run.length === 0 ? 'Delete' : `Delete ${tallyText(view.total)}`
    ;($('confirm') as HTMLDialogElement).showModal()
  } catch (err) {
    $('clean-out').innerHTML = errorCard(err)
  }
}

/**
 * Confirm pressed: clean exactly the rows the dry run said would run, each
 * held one allowed for itself alone. The server checks them once more and
 * runs no row the dry run left out. Then the survey runs again: the rows on
 * show are no longer what is on disk.
 */
async function confirmClean(): Promise<void> {
  ;($('confirm') as HTMLDialogElement).close()
  const shown = pending
  pending = null
  if (shown === null || ticking === null) return
  const ids = shown.view.run.map((r) => r.id)
  const allow = Object.fromEntries(
    Object.entries(shown.allow)
      .map(([code, rows]) => [code, rows.filter((id) => ids.includes(id))] as const)
      .filter(([, rows]) => rows.length > 0),
  )
  try {
    const leftOut = shown.view.dropped.map((d) => d.id)
    const view = await sendClean({ run: ticking.run, ids, allow, dryRun: false, leftOut })
    const receipt = view.receipt
    $('clean-out').innerHTML =
      receipt === undefined
        ? ''
        : `<section class="card clean-done"><div class="toolbar"><h2>Clean finished</h2>` +
          `<a href="#history" id="open-receipt">Open ${h(receipt.name)} in History</a></div>` +
          renderReceipt(receipt.view, undefined) +
          '</section>'
    if (receipt !== undefined) {
      $('open-receipt').addEventListener('click', (e) => {
        e.preventDefault()
        void openReceipt(receipt.name)
      })
    }
  } catch (err) {
    $('clean-out').innerHTML = errorCard(err)
  } finally {
    // The receipts list has a new one.
    loaded.delete('history')
  }
  await runSurvey()
}

/** Show the History tab with the receipt `name` open. */
async function openReceipt(name: string): Promise<void> {
  loaded.add('history')
  showTab('history')
  await loadHistory(name)
}

// ---------------------------------------------------------------- plugins

interface PluginsBody {
  targets: string[]
  ignore: string[]
  warnings: string[]
  plugins: PluginRow[]
}

function pluginCard(p: PluginRow, settings: ConfigReport['settings'][string] | undefined): string {
  const state = !p.enabled
    ? '<span class="plugin-state off">disabled</span>'
    : p.detected
      ? '<span class="plugin-state on">detected</span>'
      : '<span class="plugin-state off">not detected</span>'
  const roots =
    p.roots.length === 0
      ? `none, the targets alone${p.rootsFailed === null ? '' : ` (${h(p.rootsFailed)})`}`
      : p.roots
          .map((r) => `<code>${h(r)}</code>${p.selfRoots.includes(r) ? ' (itself too)' : ''}`)
          .join('<br>')
  const vars =
    p.vars.length === 0
      ? ''
      : `<dt>Variables</dt><dd>${p.vars
          .map(
            (v) =>
              `<div><code>\${${h(v.name)}}</code> = ${v.value === null ? '<span class="muted">no value</span>' : `<code>${h(v.value)}</code>`}${v.from === null ? '' : ` <span class="muted">from ${h(v.from)}</span>`}</div>`,
          )
          .join('')}</dd>`
  const rows = (settings ?? [])
    .map(
      (r) =>
        `<tr><td><code>${h(r.key)}</code></td><td>${r.value === undefined ? '<span class="muted">not set</span>' : `<code>${h(JSON.stringify(r.value))}</code>`}</td><td>${h(r.source === 'shared' ? 'top-level idleHours' : r.source)}</td><td>${h(r.description)}</td></tr>`,
    )
    .join('')
  const table =
    rows === ''
      ? ''
      : `<details><summary>Settings (${settings!.length})</summary><div class="scroll"><table class="rows"><thead><tr><th>Key</th><th>Value</th><th>From</th><th>Meaning</th></tr></thead><tbody>${rows}</tbody></table></div></details>`
  return (
    `<section class="card"><h3>${h(p.name)} ${state} <span class="muted">${h(p.source)}</span></h3><dl>` +
    (p.reason === null ? '' : `<dt>Why</dt><dd>${h(p.reason)}</dd>`) +
    (p.note === null ? '' : `<dt>Note</dt><dd>${h(p.note)}</dd>`) +
    `<dt>Roots</dt><dd>${roots}</dd>` +
    (p.replaces === undefined
      ? ''
      : `<dt>Replaces</dt><dd>the ${h(p.replaces.source)} <code>${h(p.replaces.path)}</code></dd>`) +
    vars +
    `</dl>${table}</section>`
  )
}

async function loadPlugins(): Promise<void> {
  const out = $('plugins-out')
  try {
    const [plugins, config] = await Promise.all([
      api<PluginsBody>('/api/plugins'),
      api<ConfigReport>('/api/config'),
    ])
    const doc = config.document
    const warnings = [...plugins.warnings, ...config.warnings]
    out.innerHTML =
      '<section class="card"><dl>' +
      `<dt>Config</dt><dd><code>${h(doc.file)}</code>${doc.fileExists ? '' : ' <span class="muted">(not found: defaults)</span>'}</dd>` +
      `<dt>Targets</dt><dd>${plugins.targets.map((t) => `<code>${h(t)}</code>`).join(', ') || 'none'}</dd>` +
      `<dt>Ignored</dt><dd>${plugins.ignore.map((t) => `<code>${h(t)}</code>`).join(', ') || 'none'}</dd>` +
      `<dt>Agent folders</dt><dd>${[...doc.agentFolders, ...doc.defaultAgentFolders].map((t) => `<code>${h(t)}</code>`).join(', ')}</dd>` +
      `<dt>idleHours</dt><dd>${doc.idleHours === null ? 'not set (24 unless a plugin says)' : h(String(doc.idleHours))}</dd>` +
      '</dl></section>' +
      (warnings.length === 0
        ? ''
        : `<section class="card warn"><h3>Warnings</h3><ul>${warnings.map((w) => `<li>${h(w)}</li>`).join('')}</ul></section>`) +
      plugins.plugins.map((p) => pluginCard(p, config.settings[p.name])).join('')
  } catch (err) {
    out.innerHTML = errorCard(err)
  }
}

// ---------------------------------------------------------------- history

async function showReceipt(name: string): Promise<void> {
  const out = $('receipt-out')
  for (const tr of document.querySelectorAll<HTMLElement>('.history tr[data-name]')) {
    tr.setAttribute('aria-current', String(tr.dataset['name'] === name))
  }
  out.innerHTML = '<p class="muted">Loading...</p>'
  try {
    const view = await api<ReceiptView>(`/api/receipt?name=${encodeURIComponent(name)}`)
    const source: RawSource = {
      path: `/api/receipt/raw?name=${encodeURIComponent(name)}`,
      file: name,
      gone: 'This receipt is gone from the state folder.',
    }
    rawSources.receipt = source
    out.innerHTML =
      `<div class="toolbar"><h2>${h(name)}</h2><button class="plain" id="raw-receipt">Raw JSON</button></div>` +
      renderReceipt(view, {})
    $('raw-receipt').addEventListener('click', () => void showRaw(`Raw JSON: ${name}`, source))
    out.scrollIntoView({ behavior: 'smooth', block: 'start' })
  } catch (err) {
    out.innerHTML = errorCard(err)
  }
}

/** A receipt's result in the History list: its outcome, and its headline after the label. */
function historyResult(r: ReceiptEntry): string {
  if (r.outcome === null || r.headline === null) {
    return `<span class="badge s-${h(r.status ?? '')}">${h(r.status ?? '')}</span>`
  }
  const label = r.headline.split(': ')[0]!
  const rest = r.headline.slice(label.length + 2)
  return `<span class="badge o-${h(r.outcome)}">${h(label)}</span> <span class="muted">${h(rest)}</span>`
}

/** The History tab, with the receipt `open` shown, or else the newest. */
async function loadHistory(open?: string): Promise<void> {
  const out = $('history-out')
  try {
    const view = await api<HistoryView>('/api/history')
    const receipts =
      view.receipts.length === 0
        ? '<p class="muted">No receipts yet. <code>clean</code> writes one each time it deletes.</p>'
        : '<div class="scroll"><table class="rows history"><thead><tr><th>Started</th><th>Result</th><th class="num">Deleted</th><th class="num">Not done</th><th>Plan</th></tr></thead><tbody>' +
          view.receipts
            .map(
              (r) =>
                `<tr data-name="${h(r.name)}" tabindex="0"><td>${h(r.startedAt ?? r.name)}</td><td>${r.error === null ? historyResult(r) : `<span class="error">${h(r.error)}</span>`}</td><td class="num">${r.deleted}</td><td class="num">${r.notDone}</td><td class="path">${h(r.source ?? '')}</td></tr>`,
            )
            .join('') +
          '</tbody></table></div>'
    const log =
      view.log.length === 0
        ? '<p class="muted">The run log is empty.</p>'
        : '<div class="scroll"><table class="rows log"><thead><tr><th>At</th><th>Status</th><th>Plan</th><th>Receipt</th></tr></thead><tbody>' +
          view.log
            .map(
              (l) =>
                `<tr><td>${h(l.at ?? '')}</td><td>${h(l.status ?? '')}</td><td class="path">${h(l.source ?? '')}</td><td class="path">${h(l.receipt ?? '')}</td></tr>`,
            )
            .join('') +
          '</tbody></table></div>'
    out.innerHTML =
      `<section class="group"><h3>Receipts <span class="muted">${h(view.receiptsDir ?? 'no state folder')}</span></h3>${receipts}</section>` +
      `<section class="group"><h3>Run log <span class="muted">${h(view.logFile ?? '')}</span></h3>${log}</section>`
    for (const tr of out.querySelectorAll<HTMLElement>('tr[data-name]')) {
      const open = (): void => void showReceipt(tr.dataset['name']!)
      tr.addEventListener('click', open)
      tr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') open()
      })
    }
    const first = open ?? view.receipts[0]?.name
    if (first !== undefined) void showReceipt(first)
  } catch (err) {
    out.innerHTML = errorCard(err)
  }
}

// ---------------------------------------------------------------- start

async function start(): Promise<void> {
  // Take the boot token out of the address bar first: it is spent below.
  const url = new URL(location.href)
  const boot = url.searchParams.get('boot')
  if (boot !== null) {
    url.searchParams.delete('boot')
    history.replaceState(null, '', url.pathname + url.search + url.hash)
  }
  // A new link wins over a token this tab kept, which a restarted server no longer knows.
  const signedIn = (boot !== null && (await signIn(boot))) || token !== ''
  if (!signedIn) {
    document.querySelector('.wrap')!.innerHTML =
      '<p class="card error">Not signed in. The link works once and for 60 seconds: start <code>workstation-cleaner serve</code> again for a new one.</p>'
    return
  }
  $('how-out').innerHTML = HOW_IT_WORKS
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav.tabs button')) {
    b.addEventListener('click', () => showTab(b.dataset['tab']!))
  }
  $('run').addEventListener('click', () => void runSurvey())
  $('raw-plan').addEventListener('click', () => {
    if (rawSources.plan !== null)
      void showRaw('Raw JSON: the plan this survey made', rawSources.plan)
  })
  $('raw-copy').addEventListener('click', () => void copyRaw())
  $('raw-download').addEventListener('click', downloadRaw)
  $('raw-close').addEventListener('click', () => ($('raw') as HTMLDialogElement).close())
  // A fold's toggle does not bubble: listen in the capture phase.
  $('status-out').addEventListener('toggle', (e) => fillFold(e, rawSources.plan), true)
  $('receipt-out').addEventListener('toggle', (e) => fillFold(e, rawSources.receipt), true)
  for (const id of ['f-plugin', 'f-cost', 'f-action'])
    $(id).addEventListener('change', applyFilters)
  $('status-out').addEventListener('change', (e) => {
    if (e.target instanceof HTMLInputElement && e.target.classList.contains('tick')) updateTicks()
  })
  $('tick-groups').addEventListener('change', (e) => {
    const g = e.target
    if (!(g instanceof HTMLInputElement) || !g.classList.contains('group-tick')) return
    for (const b of groupBoxes(g.dataset['by']!, g.dataset['value']!)) b.checked = g.checked
    updateTicks()
  })
  $('tick-all').addEventListener('click', () => {
    for (const b of groupBoxes()) b.checked = true
    updateTicks()
  })
  $('tick-none').addEventListener('click', () => {
    for (const b of tickBoxes()) b.checked = false
    updateTicks()
  })
  $('clean').addEventListener('click', () => void startClean())
  $('confirm-yes').addEventListener('click', () => void confirmClean())
  $('confirm-no').addEventListener('click', () => {
    pending = null
    ;($('confirm') as HTMLDialogElement).close()
  })
  const tab = new URL(location.href).hash.slice(1)
  showTab(['status', 'plugins', 'history', 'how'].includes(tab) ? tab : 'status')
  // The survey is what the page is for: run it once on load.
  await runSurvey()
}

void start()
