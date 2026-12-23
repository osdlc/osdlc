/**
 * The shapes the report and the web view draw: a plan or a receipt made
 * ready to show. `../view.ts` builds them in Node, where the core's decide
 * runs; `render.ts` turns them into HTML in Node and in the browser alike.
 * Types only, so the browser bundle pulls in nothing of Node.
 */

import type { Explanation, TodoItem } from '../explain.ts'
import type { CleanEvent, SurveyEvent } from '../run.ts'

export type { Explanation }

/**
 * What a candidate does by default, with nothing picked or allowed beyond the
 * plan: `run` is deleted, `review` waits for a person (held by its owner, or a
 * protest not allowed), `refused` is blocked by an objection, `blocked` waits
 * on a candidate inside it that does not run, `spared` was left alone by name,
 * `gone` was selected and is not among the plan's candidates.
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

/**
 * A count and the bytes it covers; `unsized` counts the rows with no size.
 *
 * @experimental
 */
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

/**
 * What a run came to, for a person: the receipt's `outcome`, `dry-run` for a
 * dry run, and `running` for one not finished (or that stopped without
 * saying so).
 *
 * @experimental
 */
export type ResultOutcome =
  'done' | 'partly-done' | 'nothing-deleted' | 'stopped' | 'dry-run' | 'running'

/**
 * One row of a result card.
 *
 * @experimental
 */
export interface ResultRow {
  id: string
  /** The short name: `<repo> · .worktrees/x`, `…/scratchpad/wt/x`, `~/.cache/uv`. */
  name: string
  /** The full id, with `~` for home, for a hover or a fold. */
  full: string
  kind: string
  owner: string
  /** What happened to it, in plain words; null when the card says it all. */
  text: string | null
  /** Bytes it freed, or would; null when not known. */
  bytes: number | null
  /** The facts a fold shows: the plugin, what it said, who prepared it, who was told. */
  details: Array<{ label: string; value: string }>
}

/**
 * Rows with one cause, told once: the explanation's title, what it means,
 * why (when it is the same for every row) and what to do, then the rows.
 *
 * @experimental
 */
export interface ResultCard {
  title: string
  means?: string | undefined
  why?: string | undefined
  todo?: TodoItem[] | undefined
  rows: ResultRow[]
  /** What the rows freed, or would: in a Deleted card. */
  bytes?: Tally | undefined
}

/**
 * One kind of result: what was deleted, refused, failed, skipped, or noted.
 *
 * @experimental
 */
export interface ResultSection {
  key: 'deleted' | 'would-run' | 'refused' | 'failed' | 'skipped' | 'notes'
  title: string
  /** How many rows it holds; a note counts once per row it names. */
  count: number
  cards: ResultCard[]
}

/**
 * A run's results as one model: the headline, the counts, and the rows by
 * outcome with rows of one cause merged. The web clean, History, the
 * report and the command line all show this.
 *
 * @experimental
 */
export interface ResultSummary {
  outcome: ResultOutcome
  /** `Done`, `Partly done`, `Nothing deleted`, `Stopped`, `Dry run`, `Not finished`. */
  label: string
  /** `Partly done: 14 deleted, 17.4 GB freed · 10 refused · 1 skipped`. */
  headline: string
  counts: {
    /** Deleted: removed, space back. */
    deleted: number
    /** Done, though there was nothing left to delete. */
    alreadyGone: number
    /** Done, and no space came back. */
    freedNothing: number
    wouldRun: number
    refused: number
    failed: number
    skipped: number
    leftOut: number
  }
  freed: Tally
  sections: ResultSection[]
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
  /** The results as a person reads them. */
  summary: ResultSummary
}

/** One receipt in the state folder, as the history lists it. */
export interface ReceiptEntry {
  /** The file's name in `receipts/`, which `/api/receipt?name=` takes. */
  name: string
  startedAt: string | null
  status: string | null
  /** What the run came to, and its headline; null when it could not be read. */
  outcome: ResultOutcome | null
  headline: string | null
  source: string | null
  steps: number
  /** Rows deleted, as its headline counts them: not those already gone or that freed nothing. */
  deleted: number
  /** Rows not done: refused, failed or skipped. */
  notDone: number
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

/** What the page sends to `POST /api/clean`: the ticked rows of survey `run`, never a plan. */
export interface CleanRequest {
  /** The survey whose plan the server kept: the last to end. */
  run: number
  /** The ticked rows' ids. */
  ids: string[]
  /** Per protest code, the ticked held rows it is allowed for: a yes for each row alone. */
  allow: Record<string, string[]>
  /** Check again and say what would run; delete nothing. */
  dryRun: boolean
  /**
   * With a real run: the rows still ticked that the last dry run left out,
   * which the receipt names with the dry run's reason. Others are not named.
   */
  leftOut?: string[]
}

/** One row a clean runs, or would run, named for a person. */
export interface CleanRow {
  id: string
  label: string
  owner: string
  cost: string | null
  bytes: number | null
}

/** The answer to `POST /api/clean`: what ran, or would, after the re-check. */
export interface CleanView {
  kind: 'clean'
  /** The clean's number, for `GET /api/clean/progress`. */
  clean: number
  /** The survey whose plan it ran. */
  survey: number
  dryRun: boolean
  /** The rows that run, or would, in the order they run. */
  run: CleanRow[]
  total: Tally
  byPlugin: Array<{ plugin: string } & Tally>
  /** Each row that runs only because its box was ticked: one its plugin holds, or that carries a protest, with each protest. */
  allowed: Array<
    CleanRow & { held: boolean; protests: Array<{ by: string; code: string; reason: string }> }
  >
  /** Each row whose cost of deleting is `lost`. */
  lost: CleanRow[]
  /** Each ticked row the re-check left out, and why. */
  dropped: Array<{ id: string; label: string; reason: string; detail: string }>
  warnings: string[]
  /** A real run's receipt: its file name in `receipts/`, and as the history shows it. */
  receipt?: { name: string; view: ReceiptView } | undefined
}

/** One step of a clean as the page gets it: a {@link CleanEvent} and when it came, in milliseconds since the clean began. */
export type CleanProgressEvent = CleanEvent & { at: number }

/**
 * The clean the server runs, or ran last, as `GET /api/clean/progress`
 * answers; as {@link SurveyStatus}. A dry run counts as a clean: it checks
 * again as a real one does.
 */
export interface CleanStatus {
  /** 0 before the first clean. */
  run: number
  /** The survey whose plan it runs. */
  survey: number
  dryRun: boolean
  state: 'idle' | 'running' | 'done' | 'failed'
  startedAt: string | null
  elapsedMs: number
  events: CleanProgressEvent[]
  next: number
  error?: string | undefined
}
