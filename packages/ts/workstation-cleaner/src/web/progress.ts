/**
 * A survey's progress as the page shows it while the survey runs: each
 * plugin's steps so far, folded from the server's events, and as HTML. Plain
 * strings, no DOM and no Node, as `render.ts` is.
 */

import type { ProgressEvent, SurveyStatus } from './model.ts'
import { escapeHtml as h } from './render.ts'

/**
 * Where one plugin is: `waiting` for its turn in the next phase, `running` a
 * hook, `done`, `not here` when `detect` said no, `skipped` when the flags
 * left it out, `failed` when `detect` failed.
 */
export type PluginProgressState = 'waiting' | 'running' | 'done' | 'not here' | 'skipped' | 'failed'

/** One hook of one plugin: how long it took, what it found or why it failed. */
export interface StepProgress {
  hook: string
  state: 'running' | 'done' | 'failed'
  ms?: number | undefined
  found?: number | undefined
  error?: string | undefined
}

/** One plugin's progress. */
export interface PluginProgress {
  name: string
  state: PluginProgressState
  /** The hook running now, or the last that ran. */
  phase: string | null
  steps: StepProgress[]
  /** Time spent in its hooks so far. */
  ms: number
  /** Candidates its `discover` proposed. */
  candidates: number
}

/** A survey's progress, folded from its events. */
export interface ProgressView {
  plugins: PluginProgress[]
  warnings: string[]
  /** The phase running now: the hook of the step that started last. */
  phase: string | null
  candidates: number
  /** Set once the survey has ended. */
  done: { candidates: number; ms: number } | null
}

/** Folds `events`, in the order they came, into each plugin's progress. */
export function foldProgress(events: readonly ProgressEvent[]): ProgressView {
  const plugins = new Map<string, PluginProgress>()
  const view: ProgressView = { plugins: [], warnings: [], phase: null, candidates: 0, done: null }
  const of = (name: string): PluginProgress => {
    let p = plugins.get(name)
    if (p === undefined) {
      p = { name, state: 'waiting', phase: null, steps: [], ms: 0, candidates: 0 }
      plugins.set(name, p)
    }
    return p
  }
  for (const e of events) {
    switch (e.type) {
      case 'start':
        for (const name of e.plugins) of(name)
        break
      case 'skipped':
        of(e.plugin).state = 'skipped'
        break
      case 'warning':
        view.warnings.push(e.text)
        break
      case 'hook': {
        const p = of(e.plugin)
        p.phase = e.hook
        if (e.state === 'running') {
          view.phase = e.hook
          p.state = 'running'
          p.steps.push({ hook: e.hook, state: 'running' })
          break
        }
        const step = [...p.steps].reverse().find((s) => s.hook === e.hook && s.state === 'running')
        const ended: StepProgress = {
          hook: e.hook,
          state: e.state,
          ms: e.ms,
          found: e.found,
          error: e.error,
        }
        if (step === undefined) p.steps.push(ended)
        else Object.assign(step, ended)
        p.ms += e.ms
        if (e.hook === 'discover' && e.found !== undefined) {
          p.candidates += e.found
          view.candidates += e.found
        }
        if (e.hook === 'detect') {
          p.state = e.state === 'failed' ? 'failed' : e.detected === false ? 'not here' : 'waiting'
        } else {
          p.state = 'waiting'
        }
        break
      }
      case 'done':
        view.done = { candidates: e.candidates, ms: e.ms }
        view.phase = null
        for (const p of plugins.values()) if (p.state === 'waiting') p.state = 'done'
        break
    }
  }
  view.plugins = [...plugins.values()]
  return view
}

const seconds = (ms: number): string =>
  ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`

const STATE_CLASS: Record<PluginProgressState, string> = {
  waiting: 'p-waiting',
  running: 'p-running',
  done: 'p-done',
  'not here': 'p-off',
  skipped: 'p-off',
  failed: 'p-failed',
}

/** What the survey does next, by the hook a plugin finished last. */
const NEXT: Record<string, string> = {
  detect: 'detected, waiting for discover',
  scope: 'scoped, waiting for discover',
  discover: 'found, waiting for roots',
  roots: 'waiting for objections',
  object: 'checked, waiting for the others',
  objectOffline: 'checked, waiting for the others',
}

/** A plugin's state in words: a waiting one says what it waits for. */
const stateLabel = (p: PluginProgress): string =>
  p.state === 'waiting' ? (p.phase === null ? 'waiting' : (NEXT[p.phase] ?? 'waiting')) : p.state

function stepText(s: StepProgress): string {
  const what =
    s.state === 'running'
      ? 'running'
      : s.state === 'failed'
        ? `failed${s.ms === undefined ? '' : ` after ${seconds(s.ms)}`}`
        : `${seconds(s.ms ?? 0)}${s.found === undefined ? '' : `, ${s.found}`}`
  const title = s.error === undefined ? '' : ` title="${h(s.error)}"`
  return `<span class="step st-${s.state}"${title}>${h(s.hook)} ${h(what)}</span>`
}

/**
 * The progress card: the elapsed time, the phase running, how many plugins
 * are through, the candidates found so far, then a row per plugin and each
 * warning as it came. `title` names what runs: the survey, or a clean's re-check.
 */
export function renderProgress(
  status: Pick<SurveyStatus, 'state' | 'elapsedMs' | 'error'>,
  view: ProgressView,
  title = 'Survey',
): string {
  const total = view.plugins.length
  const now = view.plugins.find((p) => p.state === 'running')
  const head =
    status.state === 'running'
      ? `${h(title)} running: ${seconds(status.elapsedMs)}, ` +
        (view.phase === null
          ? 'loading the plugins'
          : `phase <code>${h(view.phase)}</code>` +
            (now === undefined
              ? ''
              : `: ${h(now.name)}, plugin ${view.plugins.indexOf(now) + 1} of ${total}`)) +
        `; ${view.candidates} candidate(s) so far`
      : status.state === 'failed'
        ? `The ${h(title.toLowerCase())} failed after ${seconds(status.elapsedMs)}: ${h(status.error ?? 'unknown error')}`
        : `Last ${h(title.toLowerCase())}: ${seconds(status.elapsedMs)}, ${view.done?.candidates ?? view.candidates} candidate(s)`
  const rows = view.plugins
    .map(
      (p) =>
        `<tr data-state="${h(p.state)}"><td>${h(p.name)}</td>` +
        `<td><span class="badge ${STATE_CLASS[p.state]}">${h(stateLabel(p))}</span></td>` +
        `<td>${p.phase === null ? '<span class="muted">-</span>' : `<code>${h(p.phase)}</code>`}</td>` +
        `<td class="num">${p.steps.length === 0 ? '<span class="muted">-</span>' : h(seconds(p.ms))}</td>` +
        `<td class="num">${p.candidates}</td>` +
        `<td class="steps">${p.steps.map(stepText).join(' ')}</td></tr>`,
    )
    .join('')
  const table =
    total === 0
      ? ''
      : '<div class="scroll"><table class="rows progress"><thead><tr><th>Plugin</th><th>State</th><th>Phase</th>' +
        '<th class="num">Time</th><th class="num">Found</th><th>Steps (time, and what each found)</th></tr></thead><tbody>' +
        rows +
        '</tbody></table></div>'
  const warnings =
    view.warnings.length === 0
      ? ''
      : `<h3>Warnings, as they came (${view.warnings.length})</h3><ul class="warnings">` +
        view.warnings.map((w) => `<li>${h(w)}</li>`).join('') +
        '</ul>'
  return `<p class="progress-head">${head}</p>${table}${warnings}`
}
