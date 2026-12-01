/**
 * The shapes the report and the web view draw: a plan or a receipt made
 * ready to show. `../view.ts` builds them in Node, where the core's decide
 * runs; `render.ts` turns them into HTML in Node and in the browser alike.
 * Types only, so the browser bundle pulls in nothing of Node.
 */

import type { Explanation } from '../explain.ts'
import type { SurveyEvent } from '../run.ts'

export type { Explanation }

/**
 * What a candidate does by default, with nothing picked or allowed beyond the
 * plan: `run` is deleted, `review` waits for a person (held by its owner, or a
 * protest not allowed), `refused` is blocked by an objection, `blocked` waits
 * on a candidate inside it that does not run, `spared` was left alone by name.
 */
export type Action = 'run' | 'review' | 'refused' | 'blocked' | 'spared' | 'gone'

/** Every action, in the order the page lists them. */
export const ACTIONS: readonly Action[] = ['run', 'review', 'refused', 'blocked', 'spared', 'gone']

/** What each action is called on the page. */
export const ACTION_LABELS: Record<Action, string> = {
  run: 'deletes',
  review: 'held for review',
  refused: 'refused',
  blocked: 'blocked',
  spared: 'spared',
  gone: 'gone',
}

/** One objection, as shown under its candidate. */
export interface ObjectionView {
  by: string
  level: 'refuse' | 'protest' | 'note'
  code: string
  reason: string
  /** The objection told for a person, when its plugin or the core gave one. */
  explain?: Explanation | undefined
}

/**
 * One entry of the "What these mean" card: a state that shows on the page,
 * keyed by who raised it and its code, as two plugins may use one code.
 */
export interface LegendRow {
  /** `<by>/<code>`, the anchor rows link to. */
  key: string
  by: string
  code: string
  /** `refuse`, `protest`, `note`, `held`, a drop reason or a step result. */
  level: string
  title: string
  means: string
  todo: Array<{ text: string; flag?: string | undefined }>
}

/** One candidate, ready to show. */
export interface CandidateView {
  id: string
  /** The id with the home folder written `~`. */
  label: string
  /** The folder, with `~` for home; for a ref, `<at>:<ref>`. */
  where: string
  kind: string
  /** A finer kind from the evidence, such as `node-modules`, when it says one. */
  subkind: string | null
  owner: string
  why: string
  /** `none`, `re-download`, `rebuild`, `lost`, or null when the plugin does not say. */
  cost: string | null
  bytes: number | null
  /** Hours idle, read from the reason text when it gives them; null otherwise. */
  idleHours: number | null
  held: boolean
  action: Action
  /** Why it does not run, or what would let it; null for one that runs. */
  actionDetail: string | null
  /** Why it does not run, told for a person; absent for one that runs. */
  explain?: Explanation | undefined
  /** The legend key of `explain`. */
  explainKey?: string | undefined
  objections: ObjectionView[]
  /** The ids that must go first. */
  requires: string[]
}

/** A count and the bytes it covers; `unsized` counts the rows with no size. */
export interface Tally {
  count: number
  bytes: number
  unsized: number
}

/** A plan, ready to show. */
export interface PlanView {
  kind: 'plan'
  /** In the web view: the survey's number, to ask for its raw plan. */
  run?: number
  createdAt: string
  targets: string[]
  ignore: string[]
  allow: string[]
  pick: string[]
  spare: string[]
  warnings: string[]
  /** Each plugin's `detect` note, when the view came from a live survey. */
  notes: Record<string, string>
  /** Each note told for a person, when its plugin or the core gave one. */
  noteExplain: Record<string, Explanation>
  /** What each state on the page means. */
  legend: LegendRow[]
  /** The plugins, in run order, each with its candidates. */
  groups: Array<{ plugin: string; candidates: CandidateView[]; total: Tally; runs: Tally }>
  /** Every candidate, by its default action. */
  byAction: Record<Action, Tally>
  /** What a plain `clean` would delete: by plugin and by cost. */
  wouldDelete: {
    total: Tally
    /** Each plugin's share, with its rows by cost of deleting (`not said` for none). */
    byPlugin: Array<{ plugin: string; costs: Array<{ cost: string } & Tally> } & Tally>
    byCost: Array<{ cost: string } & Tally>
  }
  total: Tally
  plugins: string[]
  costs: string[]
}

/** One step of a receipt, with its candidate's row when the plan was found. */
export interface StepView {
  id: string
  label: string
  owner: string
  result: 'ok' | 'failed' | 'skipped' | 'would-run'
  /** The owner's sentence for what it deleted. */
  sentence: string | null
  error: string | null
  prepared: string[]
  /** The plugins told after the delete whose hook failed, with the error. */
  notifyErrors: Array<{ plugin: string; error: string }>
  candidate: CandidateView | null
  /** Why it failed or was skipped, told for a person. */
  explain?: Explanation | undefined
}

/** A receipt, ready to show. */
export interface ReceiptView {
  kind: 'receipt'
  status: 'dry-run' | 'running' | 'complete' | 'failed'
  startedAt: string
  finishedAt: string | null
  /** Where the plan came from, as the receipt records it: a file, or `(swept)`. */
  source: string
  /** Whether the plan was found, so sizes and reasons could be joined to the steps. */
  planFound: boolean
  warnings: string[]
  steps: StepView[]
  dropped: Array<{
    id: string
    label: string
    reason: string
    detail: string
    explain?: Explanation | undefined
  }>
  freed: Tally
  failed: number
  skipped: number
  /** What each state on the page means. */
  legend: LegendRow[]
}

/** One receipt in the state folder, as the history lists it. */
export interface ReceiptEntry {
  /** The file's name in `receipts/`, which `/api/receipt?name=` takes. */
  name: string
  startedAt: string | null
  status: string | null
  source: string | null
  steps: number
  deleted: number
  failed: number
  /** Why it could not be read, when it could not. */
  error: string | null
}

/** One line of the run log. */
export interface LogEntry {
  at: string | null
  source: string | null
  receipt: string | null
  status: string | null
}

/** The state folder's receipts and the run log, newest first. */
export interface HistoryView {
  receiptsDir: string | null
  logFile: string | null
  receipts: ReceiptEntry[]
  log: LogEntry[]
}

/** One survey step as the page gets it: a {@link SurveyEvent} and when it came, in milliseconds since the survey began. */
export type ProgressEvent = SurveyEvent & { at: number }

/**
 * The survey the server runs, or ran last, as `GET /api/survey/progress`
 * answers: its events from `since` on, and where to ask from next. Every
 * viewer sees the same run; `run` counts the runs since the server started.
 */
export interface SurveyStatus {
  /** 0 before the first survey. */
  run: number
  state: 'idle' | 'running' | 'done' | 'failed'
  startedAt: string | null
  /** How long it has run, or ran. */
  elapsedMs: number
  events: ProgressEvent[]
  /** The `since` to ask with next. */
  next: number
  error?: string | undefined
}
