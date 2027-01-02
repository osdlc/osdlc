/**
 * The phase runner. `survey` is scope, discover and object; `decide` and
 * `recheck` pick what runs; `clean` is prepare, delete and deleted.
 */

import { homedir } from 'node:os'
import { dirname } from 'node:path'

import { globRegExp, isGlob, sameFingerprint } from '@osdlc/repo-cleaner'

import {
  AGENT_WORKTREE,
  agentFolderOf,
  agentFolderReason,
  agentFoldersOf,
} from './agent-folders.ts'
import {
  core,
  explanationOf,
  ExplanationSchema,
  ALLOW_COVERS_ALL,
  CORE_LEGEND,
  legendEntry,
  fromLegend,
  shellQuote,
  withTodo,
  type Explanation,
  type Legend,
} from './explain.ts'
import { accountHome, errorText, isAccountHome, realOr } from './helpers.ts'
import { coveredBy, containsIgnored } from './ignore.ts'
import { bindKit } from './kit.ts'
import {
  acceptRoots,
  boundBy,
  gitReads,
  linkedCheckouts,
  scopeProblem,
  type Bounds,
} from './roots.ts'
import {
  CandidateSchema,
  ObjectionSchema,
  runOutcome,
  STOPPED_PREFIX,
  writeReceipt,
  PLAN_VERSION,
  RECEIPT_VERSION,
  type DescriptorRecord,
  type Dropped,
  type Plan,
  type Receipt,
  type Step,
} from './plan.ts'
import {
  DELETE_OUTCOMES,
  FatalRun,
  isBuiltIn,
  parseVars,
  type Candidate,
  type Ctx,
  type DeleteResult,
  type Detection,
  type Hook,
  type MaybePromise,
  type Objection,
  type PathCandidate,
  type Plugin,
  type RunCtx,
  type Vars,
} from './types.ts'

/** The refusal for a path candidate that is not inside its owner's roots or the targets. */
export const OUTSIDE_ROOTS = 'outside-roots'

/** The protest on a candidate whose `costDescription` is `lost`. */
export const DISCARD_USER_DATA = 'discard-user-data'

/** The protest on a candidate whose idle time could not be measured in the time budget. */
export const UNMEASURED = 'unmeasured'

export { errorText } from './helpers.ts'

/**
 * The note on a plugin that reads state outside the home folder
 * ({@link Plugin.readsOutsideHome}), left out because the run's home is not
 * the account's own, or because the account's home could not be found
 * (`found: false`). `offline` says it still made the objections it can
 * without reading outside ({@link Plugin.objectOffline}).
 */
export function outsideHomeNote({
  found = true,
  offline = false,
}: { found?: boolean; offline?: boolean } = {}): string {
  const why = found ? 'HOME is not your real home' : 'your real home could not be found'
  const still = offline ? '; it still refuses what it can tell without reading outside it' : ''
  return `skipped: ${why}, and this plugin reads state outside it${still}`
}

/**
 * Whether `ctx`'s home is the account's own (see {@link RunCtx.accountHome}):
 * `yes`, `no`, or `unknown` when the account's home could not be found.
 */
function atAccountHome(ctx: RunCtx): 'yes' | 'no' | 'unknown' {
  const account = ctx.accountHome === undefined ? accountHome() : ctx.accountHome
  if (account === null) return 'unknown'
  return isAccountHome(ctx.home ?? homedir(), account) ? 'yes' : 'no'
}

/** The time limit, in milliseconds, of every hook but `delete`, unless the plugin asks for another. */
export const HOOK_LIMIT_MS = 30_000

/** The time limit, in milliseconds, of `delete`, unless the plugin asks for another. */
export const DELETE_LIMIT_MS = 10 * 60_000

/** A hook that ran past its time limit, stopped there or late with its answer. The core reports it as it would a throw. */
export class HookTimeout extends Error {
  override name = 'HookTimeout'
}

/** The longest delay `setTimeout` keeps; a longer one fires at once. */
const MAX_DELAY_MS = 2 ** 31 - 1

/** Whether `ms` is a time limit the core takes: a positive number of milliseconds. */
export const validLimit = (ms: unknown): ms is number =>
  typeof ms === 'number' && Number.isFinite(ms) && ms > 0

/** The time limit of `hook` on `p`: its own when valid, else the default. */
const limitOf = (p: Plugin, hook: Hook): number => {
  const own = p.limits?.[hook]
  return validLimit(own) ? own : hook === 'delete' ? DELETE_LIMIT_MS : HOOK_LIMIT_MS
}

/**
 * Calls one hook of `p` under its time limit, as {@link callWithin} does,
 * except that a `delete` that answers past its limit before the timer fires
 * (it worked synchronously, so the timer could not) has its answer kept: by
 * then it has deleted, and the receipt and the `deleted` hooks must hear so.
 * A `delete` still waiting when the timer fires fails with
 * {@link HookTimeout} and its signal is aborted, though what it started may
 * go on.
 */
const callHook = <T>(
  p: Plugin,
  hook: Hook,
  ctx: RunCtx,
  f: (ctx: Ctx) => MaybePromise<T>,
): Promise<T> => answerWithin(limitOf(p, hook), ctx, f, hook === 'delete')

/**
 * Calls `f` with `ctx`, `targetsGiven` defaulted and a signal of its own, and
 * awaits its answer. Past `ms` the signal is aborted and {@link HookTimeout}
 * thrown. How the core calls every hook (but a `delete` that answers late
 * before the timer fires, whose answer it keeps); the contract suite calls
 * `delete` so.
 *
 * Nothing can stop `f` while it works synchronously: the timer fires only when
 * `f` waits on something. One that then answers past `ms` is late like any
 * other: its answer is dropped, the signal aborted and {@link HookTimeout}
 * thrown. One that throws late keeps its own error, so a {@link FatalRun}
 * still stops the run.
 */
export function callWithin<T>(
  ms: number,
  ctx: RunCtx,
  f: (ctx: Ctx) => MaybePromise<T>,
): Promise<T> {
  return answerWithin(ms, ctx, f, false)
}

/** {@link callWithin}; with `keepLate`, an answer that comes past `ms` is returned, not dropped. */
async function answerWithin<T>(
  ms: number,
  ctx: RunCtx,
  f: (ctx: Ctx) => MaybePromise<T>,
  keepLate: boolean,
): Promise<T> {
  const controller = new AbortController()
  const limit = Math.min(ms, MAX_DELAY_MS)
  const started = performance.now()
  const isLate = (): boolean => performance.now() - started > limit
  const timeOut = (): HookTimeout => {
    const err = new HookTimeout(`timed out after ${ms} ms`)
    controller.abort(err)
    return err
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeOut()), limit)
  })
  try {
    // An async wrapper, so a synchronous throw arrives as a rejection.
    const answer = (async () =>
      f({ ...ctx, targetsGiven: ctx.targetsGiven ?? false, signal: controller.signal }))()
    const answered = await Promise.race([answer, late])
    if (isLate() && !keepLate) throw timeOut()
    return answered
  } catch (err) {
    if (isLate()) timeOut()
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * What {@link survey} found: the plugins that ran, every candidate and
 * objection, and the warnings. {@link plan} turns it into a plan.
 */
export interface Survey {
  /** The detected plugins, in order. */
  plugins: Plugin[]
  /** The run's context after `scope`. */
  ctx: RunCtx
  candidates: Candidate[]
  objections: Objection[]
  warnings: string[]
  /** The linked worktrees of the repositories the targets are in, which path candidates may be or sit in. A linked worktree whose main checkout is in a target is found per candidate instead. */
  linked: string[]
  /** Each detected plugin's roots by path, as its `roots` hook answered less those the core refused; none for a plugin without the hook. */
  roots: Record<string, readonly string[]>
  /** The roots among `roots` each detected plugin declared `{ path, self: true }`, which may be candidates themselves. */
  selfRoots: Record<string, readonly string[]>
  /** The note each plugin's `detect` gave with its answer, by plugin name, whether it runs or not. */
  notes: Record<string, string>
  /** Each note told for a person, by plugin name, when its plugin or the core gave one. */
  noteExplain: Record<string, Explanation>
  /**
   * The plugins left out because they read state outside the home folder and
   * the run's home is not the account's own ({@link Plugin.readsOutsideHome}),
   * in order; each has its note in `notes`.
   */
  guarded: string[]
}

/**
 * `detect`'s answer as whether the plugin runs, its note and its variables,
 * unchecked: only `inspect` shows them, and checks them there; null when it is
 * neither a boolean nor a {@link Detection} with a boolean `active` and a
 * string or no `note`.
 */
function detection(
  answer: unknown,
): { active: boolean; note?: string; vars?: unknown; explain?: Explanation } | null {
  if (typeof answer === 'boolean') return { active: answer }
  if (typeof answer !== 'object' || answer === null) return null
  const { active, note, vars, explain } = answer as Partial<Record<keyof Detection, unknown>>
  if (typeof active !== 'boolean') return null
  if (note !== undefined && typeof note !== 'string') return null
  // An explanation the core cannot read is left out; the note still shows.
  const told = explain === undefined ? undefined : ExplanationSchema.safeParse(explain)
  return {
    active,
    ...(note === undefined ? {} : { note }),
    ...(vars === undefined ? {} : { vars }),
    ...(told?.success === true ? { explain: told.data } : {}),
  }
}

/** The ignore entry a candidate sits in, or a path candidate holds (deleting a directory takes what is inside it). */
function ignoredBy(c: Candidate, ignore: readonly string[]): string | undefined {
  if (c.path === undefined) return c.at === undefined ? undefined : coveredBy(c.at, ignore)
  return coveredBy(c.path, ignore) ?? containsIgnored(c.path, ignore)
}

/**
 * Why `c` is neither a path candidate nor a ref candidate, or null when it is
 * one: a string `path` and no `ref` or `at`, or a string `ref`, a string or no
 * `at`, and no `path`. A plugin written in JavaScript can send anything.
 */
function misshapen(c: Candidate): string | null {
  const path = c.path as unknown
  const ref = c.ref as unknown
  const at = c.at as unknown
  if ((typeof path === 'string') === (typeof ref === 'string')) {
    return 'which must have one of a path and a ref'
  }
  if (typeof path === 'string') {
    if (ref !== undefined) return 'which must have one of a path and a ref'
    if (at !== undefined) return 'a path candidate with an at, which only a ref may have'
    return null
  }
  if (path !== undefined) return 'which must have one of a path and a ref'
  if (at !== undefined && typeof at !== 'string') return 'whose at is not a path'
  return null
}

/**
 * Why a plan would refuse `c`, one of a path and a ref, by the plan's own
 * {@link CandidateSchema}, so survey never keeps a candidate `clean --plan`
 * then refuses; null when the plan takes it.
 */
function unplannable(c: Candidate): string | null {
  const [pathShape, refShape] = CandidateSchema.options
  const read = (c.path === undefined ? refShape : pathShape).safeParse(c)
  if (read.success) return null
  const issue = read.error.issues[0]!
  return `whose ${issue.path.join('.') || 'shape'} a plan refuses: ${issue.message}`
}

/** Why `bounds` does not hold path candidate `c`, or null when it does. */
function outside(c: PathCandidate, bounds: Bounds): string | null {
  if (boundBy(bounds, c.path) !== null) return null
  return `${c.path} is not inside ${c.owner}'s roots (${bounds.roots.join(', ') || 'none'}) or the targets`
}

/**
 * `cs`, each path candidate copied with every other one inside it by real path
 * added to its `requires`: deleting it would delete them too.
 */
function nest(cs: readonly Candidate[]): Candidate[] {
  const real = new Map<string, string>()
  const byReal = new Map<string, string>()
  for (const c of cs) {
    if (c.path === undefined) continue
    real.set(c.id, realOr(c.path))
    byReal.set(real.get(c.id)!, c.id)
  }
  const inner = new Map<string, string[]>()
  for (const [id, path] of real) {
    for (let dir = dirname(path); ; dir = dirname(dir)) {
      const outer = byReal.get(dir)
      if (outer !== undefined) inner.set(outer, [...(inner.get(outer) ?? []), id])
      if (dirname(dir) === dir) break
    }
  }
  return cs.map((c) => {
    const ids = inner.get(c.id)
    return ids === undefined ? c : { ...c, requires: [...new Set([...(c.requires ?? []), ...ids])] }
  })
}

/**
 * One step of a {@link survey} as it happens, for a progress display. A hook
 * is `running`, then `done` or `failed` with how long it took and, for
 * `discover`, `scope`, `roots` and `object`, how many it found. Warnings come
 * as they are made, before the step that made them ends.
 */
export type SurveyEvent =
  | { type: 'start'; plugins: string[] }
  | { type: 'skipped'; plugin: string }
  | { type: 'hook'; plugin: string; hook: Hook; state: 'running' }
  | {
      type: 'hook'
      plugin: string
      hook: Hook
      state: 'done' | 'failed'
      ms: number
      /** What it found: candidates, targets, roots or objections. */
      found?: number | undefined
      /** For `detect`: whether the plugin runs here. */
      detected?: boolean | undefined
      error?: string | undefined
    }
  | { type: 'warning'; text: string }
  | { type: 'done'; candidates: number; ms: number }

/** Options for {@link survey}, {@link inspect} and {@link recheck}. */
export interface SurveyOptions {
  /** Called with each {@link SurveyEvent}; what it throws is ignored. */
  onProgress?: ((event: SurveyEvent) => void) | undefined
}

/** The end of one hook's step: `done` or `failed`, with what it found. */
type EndStep = (
  end: { state: 'done'; found?: number; detected?: boolean } | { state: 'failed'; error: string },
) => void

/** Sends a survey's {@link SurveyEvent}s, each new warning first. Does nothing without a listener. */
class Progress {
  private sent = 0
  private readonly began = performance.now()
  private readonly warnings: readonly string[]
  private readonly on: SurveyOptions['onProgress']
  constructor(warnings: readonly string[], on: SurveyOptions['onProgress']) {
    this.warnings = warnings
    this.on = on
  }

  emit(event: SurveyEvent): void {
    if (this.on === undefined) return
    while (this.sent < this.warnings.length) {
      this.send({ type: 'warning', text: this.warnings[this.sent++]! })
    }
    this.send(event)
  }

  /** Marks `hook` of `p` running; the answer ends it. */
  step(p: Plugin, hook: Hook): EndStep {
    const t = performance.now()
    this.emit({ type: 'hook', plugin: p.name, hook, state: 'running' })
    return (end) => {
      const ms = Math.round(performance.now() - t)
      this.emit({ type: 'hook', plugin: p.name, hook, ms, ...end })
    }
  }

  /** Milliseconds since the survey began. */
  elapsed(): number {
    return Math.round(performance.now() - this.began)
  }

  private send(event: SurveyEvent): void {
    try {
      this.on?.(event)
    } catch {
      // A broken display does not stop the survey.
    }
  }
}

const silent = (warnings: readonly string[]): Progress => new Progress(warnings, undefined)

/** Calls one hook; a throw or a timeout, other than {@link FatalRun}, is `failed`, its text. */
async function tryHook<T>(
  p: Plugin,
  hook: Hook,
  at: RunCtx,
  f: (ctx: Ctx) => MaybePromise<T>,
): Promise<{ value: T } | { failed: string }> {
  try {
    return { value: await callHook(p, hook, at, f) }
  } catch (err) {
    if (err instanceof FatalRun) throw err
    return { failed: errorText(err) }
  }
}

/** `answer` when it is a list; otherwise none, with a warning. */
const listFrom = (p: Plugin, hook: Hook, answer: unknown, warnings: string[]): unknown[] => {
  if (Array.isArray(answer)) return answer
  warnings.push(
    `${p.name}: ${hook} answered ${JSON.stringify(answer) ?? String(answer)}, which is not a list; it proposed nothing`,
  )
  return []
}

/** What `detect` said of one plugin. */
interface Detected {
  plugin: Plugin
  detected: boolean
  /** The note `detect` gave with its answer. */
  note?: string | undefined
  /** The note told for a person. */
  explain?: Explanation | undefined
  /** The variables `detect` gave with its answer, unchecked. */
  vars?: unknown
  /** What `detect` threw or timed out with, or why its answer was left out; absent when it answered a boolean or a {@link Detection}. */
  error?: string | undefined
  /** Whether `skip` left it out, so its `detect` did not run. */
  skipped?: true | undefined
  /** Whether the core left it out for the home ({@link Plugin.readsOutsideHome}), so its `detect` did not run. */
  guarded?: true | undefined
}

/**
 * Each plugin's detection, in the order of `all`; a second plugin of a name is
 * left out, and a `limits` entry the core does not take is ignored, each with
 * a warning. A plugin `skip` picks is listed as skipped and its `detect` not
 * run. One that reads state outside the home folder
 * ({@link Plugin.readsOutsideHome}) is not detected, with
 * {@link outsideHomeNote} as its note and its `detect` not run, when the
 * run's home is not the account's own and `ctx.outsideHome` does not name it.
 * A failed `detect` is its plugin's `error`, and a warning too when
 * `warnFailures` is set, in its place among the others.
 */
async function detectAll(
  all: readonly Plugin[],
  ctx: RunCtx,
  warnings: string[],
  {
    warnFailures,
    skip,
    progress = silent(warnings),
  }: {
    warnFailures: boolean
    skip?: ((p: Plugin) => boolean) | undefined
    progress?: Progress | undefined
  },
): Promise<Detected[]> {
  // No kit keeps an earlier run's bounds while this one's hooks run.
  for (const p of all) bindKit(p, undefined)
  const names = new Set<string>()
  const detections: Detected[] = []
  let home: ReturnType<typeof atAccountHome> | undefined
  const guardedHere = (q: Plugin): boolean =>
    q.readsOutsideHome === true && ctx.outsideHome?.includes(q.name) !== true
  for (const p of all) {
    if (names.has(p.name)) {
      warnings.push(`${p.name}: a second plugin of that name was left out`)
      continue
    }
    names.add(p.name)
    if (skip?.(p) === true) {
      detections.push({ plugin: p, detected: false, skipped: true })
      progress.emit({ type: 'skipped', plugin: p.name })
      continue
    }
    if (p.readsOutsideHome === true && ctx.outsideHome?.includes(p.name) !== true) {
      // Checked once, and only when a plugin needs it: it reads the password entry and two real paths.
      home ??= atAccountHome(ctx)
      if (home !== 'yes') {
        const offline = p.objectOffline !== undefined
        const note = outsideHomeNote({ found: home === 'no', offline })
        // --plugin runs only what it names, and opts in each one it names: this run's others, and this one.
        const others = [
          ...new Set(all.filter((q) => skip?.(q) !== true && !guardedHere(q)).map((q) => q.name)),
        ]
        const explain = core('outside-home-skip', note, [
          {
            text: 'Run it with this HOME and keep the other plugins: set this in the config',
            flag: `plugins.${p.name}.outsideHome: true`,
          },
          {
            text: 'Or run it this time only. --plugin runs only the plugins it names, so this names the ones this run used as well',
            flag: `--plugin ${shellQuote([...others, p.name].join(','))}`,
          },
        ])
        detections.push({ plugin: p, detected: false, guarded: true, note, explain })
        continue
      }
    }
    for (const [hook, ms] of Object.entries(p.limits ?? {})) {
      if (ms !== undefined && !validLimit(ms)) {
        warnings.push(
          `${p.name}: limits.${hook} is ${String(ms)}, not a positive number of milliseconds; the default was used`,
        )
      }
    }
    const running = detections.filter((d) => d.detected).map((d) => d.plugin.name)
    const end = progress.step(p, 'detect')
    const r = await tryHook<unknown>(p, 'detect', { ...ctx, running }, (x) => p.detect(x))
    if ('failed' in r) {
      if (warnFailures) warnings.push(`${p.name}: detect failed: ${r.failed}`)
      detections.push({ plugin: p, detected: false, error: r.failed })
      end({ state: 'failed', error: r.failed })
      continue
    }
    const answer = r.value
    const found = detection(answer)
    if (found === null) {
      const error = `detect answered ${JSON.stringify(answer) ?? String(answer)}, which is neither a boolean nor { active, note?, vars? }`
      if (warnFailures) warnings.push(`${p.name}: ${error}; it was left out`)
      detections.push({ plugin: p, detected: false, error })
      end({ state: 'failed', error })
      continue
    }
    detections.push({
      plugin: p,
      detected: found.active,
      note: found.note,
      vars: found.vars,
      explain: found.explain,
    })
    end({ state: 'done', detected: found.active })
  }
  return detections
}

/**
 * The context whose targets the detected `plugins`' `scope` added to, less
 * those its `ignore` covers, and that `ignore` itself; a failed `scope`, or an
 * answer or entry the core does not take ({@link scopeProblem}), is a warning.
 */
async function scopeOf(
  plugins: readonly Plugin[],
  ctx: RunCtx,
  warnings: string[],
  progress: Progress = silent(warnings),
): Promise<RunCtx & { ignore: readonly string[] }> {
  const ignore = ctx.ignore ?? []
  const targets = ctx.targets.filter((t) => coveredBy(t, ignore) === undefined)
  const home = ctx.home ?? homedir()
  for (const p of plugins) {
    if (p.scope === undefined) continue
    const end = progress.step(p, 'scope')
    const r = await tryHook<unknown>(p, 'scope', ctx, (x) => p.scope!(x))
    if ('failed' in r) {
      warnings.push(`${p.name}: scope failed: ${r.failed}`)
      end({ state: 'failed', error: r.failed })
      continue
    }
    const before = targets.length
    for (const root of listFrom(p, 'scope', r.value, warnings)) {
      if (typeof root !== 'string') {
        warnings.push(`${p.name}: scope: left out ${JSON.stringify(root)}, which is not a path`)
        continue
      }
      const why = scopeProblem(root, home)
      if (why !== null) {
        warnings.push(`${p.name}: scope: left out ${root}: ${why}`)
        continue
      }
      if (!targets.includes(root) && coveredBy(root, ignore) === undefined) targets.push(root)
    }
    end({ state: 'done', found: targets.length - before })
  }
  return { ...ctx, targets, ignore }
}

const detectedOf = (detections: readonly Detected[]): Plugin[] =>
  detections.filter((d) => d.detected).map((d) => d.plugin)

/** One plugin's roots, as {@link askRoots} accepted them. */
interface AskedRoots {
  roots: readonly string[]
  self: readonly string[]
  /** Why it has none though its `roots` hook ran: what the hook threw or timed out with, or why each root it gave was left out. */
  failed?: string | undefined
}

/**
 * Each of `plugins`' roots, asked once per plugin so a throwing `roots` warns
 * once, less those the core refuses (see `rootProblem` in `./roots.ts`), each
 * with a warning; and the linked checkouts and home they were checked against.
 * The linked checkouts run `git` once per target, so they are found only when
 * a plugin answers a root to check against them; `linked` is undefined when
 * none did.
 */
async function askRoots(
  plugins: readonly Plugin[],
  scoped: RunCtx,
  warnings: string[],
  progress: Progress = silent(warnings),
): Promise<{ rootsOf: Map<string, AskedRoots>; linked: string[] | undefined; home: string }> {
  let linked: string[] | undefined
  const home = scoped.home ?? homedir()
  const rootsOf = new Map<string, AskedRoots>()
  for (const p of plugins) {
    if (p.roots === undefined) continue
    const end = progress.step(p, 'roots')
    const r = await tryHook<unknown>(p, 'roots', scoped, (x) => p.roots!(x))
    if ('failed' in r) {
      warnings.push(`${p.name}: roots failed: ${r.failed}`)
      rootsOf.set(p.name, { roots: [], self: [], failed: `roots failed: ${r.failed}` })
      end({ state: 'failed', error: r.failed })
      continue
    }
    if (Array.isArray(r.value) && r.value.length > 0) linked ??= linkedCheckouts(scoped.targets)
    const accepted = acceptRoots(r.value, { targets: scoped.targets, linked: linked ?? [], home })
    for (const problem of accepted.problems) warnings.push(`${p.name}: roots: ${problem}`)
    const none = accepted.roots.length === 0 && accepted.problems.length > 0
    rootsOf.set(p.name, {
      roots: accepted.roots,
      self: accepted.self,
      ...(none ? { failed: `roots: ${accepted.problems.join('; ')}` } : {}),
    })
    end({ state: 'done', found: accepted.roots.length })
  }
  return { rootsOf, linked, home }
}

/** One plugin as `inspect` found it. */
export interface PluginState {
  name: string
  detected: boolean
  /** Set when a factory workstation-cleaner ships built it. */
  builtIn?: true | undefined
  /** Set when `skip` picked it: its `detect` did not run, so it is not detected. */
  skipped?: true | undefined
  /** Set when the core left it out for the home ({@link Plugin.readsOutsideHome}): its `detect` did not run, and its note says why. */
  guarded?: true | undefined
  /** Why it was not detected: what `detect` threw or timed out with, or why its answer was left out. Absent when `detect` answered a boolean or a {@link Detection}. */
  reason?: string | undefined
  /** The note `detect` gave with its answer, whether the plugin is detected or not. */
  note?: string | undefined
  /** The variables `detect` gave with its answer (`Detection.vars`), whether the plugin is detected or not. */
  vars?: Readonly<Vars> | undefined
  /** Its roots by path, as its `roots` hook answered less those the core refused; empty without the hook, or when it is not detected. */
  roots: readonly string[]
  /**
   * Why `roots` is empty though the plugin has a `roots` hook and is detected:
   * what the hook threw or timed out with, or why the core left out each root
   * it gave. Its candidates outside the targets are then refused `outside-roots`.
   */
  rootsFailed?: string | undefined
  /** The roots among `roots` declared `{ path, self: true }`, which may be candidates themselves. */
  selfRoots: readonly string[]
}

/** What {@link inspect} found: each plugin's state, the scoped context and the warnings. */
export interface Inspection {
  plugins: PluginState[]
  /** The run's context after `scope`. */
  ctx: RunCtx
  /** A failed `scope` or `roots`, a `scope` answer, a root, `vars` or a `limits` entry the core does not take, and a second plugin of one name. A failed `detect` is its plugin's `reason` instead. */
  warnings: string[]
}

/**
 * Detect, scope and roots, and nothing else: whether each plugin applies
 * here, why not, and where it may delete. A root the core refuses (see
 * `rootProblem` in `./roots.ts`) is left out with a warning, as in `survey`.
 * `roots` is asked after `scope` with no `discover`, where `survey` asks it
 * after `discover`, so a root a plugin takes from what it discovered (git's
 * gone worktrees) is not listed. It proposes and deletes nothing, so it is
 * quick where `discover` walks every checkout; git is asked once per target
 * only when a plugin gives a root to check; plugins are asked one after
 * another, so each hook that hangs adds its time limit. A plugin `skip`
 * picks is listed as `skipped`, after the check for a second plugin of its
 * name, and none of its hooks run.
 */
export async function inspect(
  all: readonly Plugin[],
  ctx: RunCtx,
  { skip }: { skip?: ((p: Plugin) => boolean) | undefined } = {},
): Promise<Inspection> {
  const warnings: string[] = []
  const detections = await detectAll(all, ctx, warnings, { warnFailures: false, skip })
  const detected = detectedOf(detections)
  const scoped = await scopeOf(detected, ctx, warnings)
  const { rootsOf } = await askRoots(detected, scoped, warnings)
  const plugins = detections.map((d): PluginState => {
    const r = rootsOf.get(d.plugin.name)
    const vars = d.vars === undefined ? undefined : parseVars(d.vars)
    if (vars !== undefined && 'failed' in vars) {
      warnings.push(`${d.plugin.name}: detect answered vars it cannot show: ${vars.failed}`)
    }
    return {
      name: d.plugin.name,
      detected: d.detected,
      ...(isBuiltIn(d.plugin) ? { builtIn: true as const } : {}),
      ...(d.skipped === undefined ? {} : { skipped: d.skipped }),
      ...(d.guarded === undefined ? {} : { guarded: d.guarded }),
      ...(d.error === undefined ? {} : { reason: d.error }),
      ...(d.note === undefined ? {} : { note: d.note }),
      ...(vars === undefined || 'failed' in vars ? {} : { vars: vars.vars }),
      roots: r?.roots ?? [],
      ...(r?.failed === undefined ? {} : { rootsFailed: r.failed }),
      selfRoots: r?.self ?? [],
    }
  })
  return { plugins, ctx: scoped, warnings }
}

/** A `plugin-error` refusal told for a person: the plugin could not check, so the core refuses. */
const pluginError = (name: string, reason: string): Explanation => ({
  ...legendEntry(CORE_LEGEND, 'plugin-error', reason, { fill: { name } }),
  title: `${name} could not check it`,
})

/**
 * `o` with its explanation: its own, else its plugin's legend entry for its
 * code with the reason as `why`. A protest says how to allow it.
 */
function explained(o: Objection, legend: Legend | undefined): Objection {
  const own = o.explain ?? fromLegend(legend, o.code, o.reason)
  if (own === undefined) return o
  const allow =
    o.level === 'protest'
      ? [
          {
            text: `Allow it when the plan is made, if you accept it. ${ALLOW_COVERS_ALL}`,
            flag: `--allow ${shellQuote(o.code)}`,
          },
        ]
      : []
  return { ...o, explain: withTodo(own, allow) }
}

/**
 * Scope, discover and object, one plugin at a time in the order of `all`,
 * each hook awaited under its time limit. A plugin that throws or times out
 * in `detect`, or answers neither a boolean nor a {@link Detection}, is left
 * out; a note it gives is kept in `notes`. One that throws or times out in
 * `scope` or `discover`, or answers anything but a list, proposes nothing,
 * with a warning; an entry of that list that is not a path or a candidate is
 * left out with a warning. One that throws or times out in `object` refuses
 * every candidate, since what it would object to is unknown, and an
 * objection it answers that a plan would refuse (an unknown level, a reason
 * that is not a string) refuses its candidate instead, with a warning. A path
 * candidate outside its owner's roots and the targets is refused
 * `outside-roots`, and a root the core refuses (see `rootProblem`
 * in `./roots.ts`) is left out with a warning. A candidate with both a path
 * and a ref, or neither, or a path and an `at`, or any field a plan would
 * refuse (such as an unknown `costDescription`), is dropped. A `limits` entry
 * that is not a positive number is warned of and the default used. A `lost`
 * candidate is held and protested `discard-user-data`, and an `unmeasured`
 * one protested `unmeasured`. A {@link FatalRun} from any phase goes to the
 * caller. Two candidates with the
 * same id, or path candidates with the same real path, are one: the first
 * plugin's stands, with a warning naming both. A path candidate with others
 * inside it requires them, so they go first, and one of them that does not
 * run blocks it.
 */
export async function survey(
  all: readonly Plugin[],
  ctx: RunCtx,
  options: SurveyOptions = {},
): Promise<Survey> {
  const warnings: string[] = []
  const progress = new Progress(warnings, options.onProgress)
  progress.emit({ type: 'start', plugins: all.map((p) => p.name) })
  const detections = await detectAll(all, ctx, warnings, { warnFailures: true, progress })
  const notes: Record<string, string> = {}
  const noteExplain: Record<string, Explanation> = {}
  for (const d of detections) {
    if (d.note !== undefined) notes[d.plugin.name] = d.note
    if (d.explain !== undefined) noteExplain[d.plugin.name] = d.explain
  }
  const plugins = detectedOf(detections)
  const leftOut = detections.filter((d) => d.guarded === true).map((d) => d.plugin)
  const scoped = await scopeOf(plugins, ctx, warnings, progress)
  const targets = scoped.targets
  const ignore = scoped.ignore

  const discovered: Candidate[] = []
  const first = new Map<string, string>()
  const atReal = new Map<string, Candidate>()
  for (const p of plugins) {
    if (p.discover === undefined) continue
    const end = progress.step(p, 'discover')
    const r = await tryHook<unknown>(p, 'discover', scoped, (x) =>
      p.discover!({
        ...x,
        // One stopped by its limit may still be running: what it says then is not of this survey.
        warn: (text) => {
          if (!x.signal.aborted) warnings.push(`${p.name}: ${text}`)
        },
      }),
    )
    if ('failed' in r) {
      warnings.push(`${p.name}: discover failed: ${r.failed}`)
      end({ state: 'failed', error: r.failed })
      continue
    }
    const before = discovered.length
    for (const entry of listFrom(p, 'discover', r.value, warnings)) {
      if (typeof entry !== 'object' || entry === null) {
        warnings.push(`${p.name}: dropped ${JSON.stringify(entry)}, which is not a candidate`)
        continue
      }
      const c = entry as Candidate
      const bad = c.owner === p.name ? (misshapen(c) ?? unplannable(c)) : null
      if (c.owner !== p.name) {
        warnings.push(`${p.name}: dropped ${c.id}, which names ${c.owner} as its owner`)
      } else if (bad !== null) {
        warnings.push(`${p.name}: dropped ${c.id}, ${bad}`)
      } else if (first.has(c.id)) {
        warnings.push(`duplicate ${c.id}: kept ${first.get(c.id)}'s, dropped ${p.name}'s`)
      } else {
        const real = c.path === undefined ? undefined : realOr(c.path)
        const same = real === undefined ? undefined : atReal.get(real)
        if (same !== undefined) {
          warnings.push(
            `duplicate ${real}: kept ${same.owner}'s ${same.id}, dropped ${p.name}'s ${c.id}`,
          )
          continue
        }
        first.set(c.id, p.name)
        if (real !== undefined) atReal.set(real, c)
        discovered.push(
          c.costDescription === 'lost'
            ? {
                ...c,
                held: true,
                heldBecause:
                  c.heldBecause ??
                  core('held:lost', c.why, [
                    {
                      text: 'Pick it and allow the loss, if you are sure',
                      flag: `--pick ${shellQuote(c.id)} --allow discard-user-data`,
                    },
                  ]),
              }
            : c,
        )
      }
    }
    end({ state: 'done', found: discovered.length - before })
  }
  const left = new Map<string, number>()
  const candidates = nest(
    discovered.filter((c) => {
      const dir = ignoredBy(c, ignore)
      if (dir !== undefined) left.set(dir, (left.get(dir) ?? 0) + 1)
      return dir === undefined
    }),
  )
  for (const [dir, n] of left) warnings.push(`ignore ${dir}: left out ${n} candidate(s)`)

  const known = new Set(candidates.map((c) => c.id))
  const objections: Objection[] = []
  // Asked after `discover`, so a plugin may root what it found (git's gone worktrees).
  const asked = await askRoots(plugins, scoped, warnings, progress)
  const { rootsOf, home } = asked
  const linked = asked.linked ?? linkedCheckouts(targets)
  const boundsOf = (name: string): Bounds => ({
    roots: rootsOf.get(name)?.roots ?? [],
    self: rootsOf.get(name)?.self ?? [],
    targets,
    linked,
    home,
  })
  for (const p of plugins) bindKit(p, boundsOf(p.name))
  // Git is asked once per repository for every candidate of this survey; `delete` and `kit.remove` ask afresh.
  const reads = gitReads()
  const agentFolders = agentFoldersOf(scoped)
  for (const c of candidates) {
    const agents = agentFolderOf(c, agentFolders)
    if (agents !== undefined) {
      objections.push({
        by: 'workstation-cleaner',
        candidate: c.id,
        level: 'refuse',
        code: AGENT_WORKTREE,
        reason: agentFolderReason(c, agents),
        explain: core('agent-worktree', agentFolderReason(c, agents)),
      })
    }
    // Taken out again below when its owner protests the loss by name.
    if (c.costDescription === 'lost') {
      objections.push({
        by: 'workstation-cleaner',
        candidate: c.id,
        level: 'protest',
        code: DISCARD_USER_DATA,
        reason: 'deleting it loses data that cannot be fetched or built again',
        explain: core('discard-user-data', c.why, [
          {
            text: 'Pick it and allow the loss, both when the plan is made',
            flag: `--pick ${shellQuote(c.id)} --allow discard-user-data`,
          },
        ]),
      })
    }
    if (c.unmeasured === true) {
      objections.push({
        by: 'workstation-cleaner',
        candidate: c.id,
        level: 'protest',
        code: UNMEASURED,
        reason: 'how long it sat unused could not be measured in the time budget',
        explain: core('unmeasured', c.why),
      })
    }
    if (c.path === undefined) continue
    const why = outside(c, { ...boundsOf(c.owner), reads })
    if (why !== null) {
      objections.push({
        by: 'workstation-cleaner',
        candidate: c.id,
        level: 'refuse',
        code: OUTSIDE_ROOTS,
        reason: why,
        explain: core('outside-roots', why),
      })
    }
  }
  // A plugin left out for the home still refuses what it can tell without reading outside it.
  const objectors: Array<[Plugin, 'object' | 'objectOffline']> = [
    ...plugins.map((p): [Plugin, 'object'] => [p, 'object']),
    ...leftOut.map((p): [Plugin, 'objectOffline'] => [p, 'objectOffline']),
  ]
  for (const [p, hook] of objectors) {
    const ask = p[hook]?.bind(p)
    if (ask === undefined) continue
    const end = progress.step(p, hook)
    const before = objections.length
    try {
      for (const o of await callHook(p, hook, scoped, (x) => ask(candidates, x))) {
        if (!known.has(o.candidate)) continue
        const own = { ...o, by: p.name }
        const read = ObjectionSchema.safeParse(own)
        if (read.success) {
          objections.push(own)
          continue
        }
        // What it meant to stop is unknown, so it refuses, as an `object` that throws does.
        const issue = read.error.issues[0]!
        const reason = `${p.name}: ${hook} answered an objection to ${o.candidate} whose ${issue.path.join('.')} a plan refuses: ${issue.message}`
        warnings.push(reason)
        objections.push({
          by: p.name,
          candidate: o.candidate,
          level: 'refuse',
          code: 'plugin-error',
          reason,
          explain: pluginError(p.name, reason),
        })
      }
      end({ state: 'done', found: objections.length - before })
    } catch (err) {
      if (err instanceof FatalRun) throw err
      const reason = `${p.name}: ${hook} failed: ${errorText(err)}`
      warnings.push(reason)
      end({ state: 'failed', error: errorText(err) })
      for (const c of candidates) {
        objections.push({
          by: p.name,
          candidate: c.id,
          level: 'refuse',
          code: 'plugin-error',
          reason,
          explain: pluginError(p.name, reason),
        })
      }
    }
  }
  // A loss its owner already protests by name needs no second, generic protest.
  const ownerOf = new Map(candidates.map((c) => [c.id, c.owner]))
  const named = new Set(
    objections
      .filter(
        (o) => o.coversLoss === true && o.level === 'protest' && ownerOf.get(o.candidate) === o.by,
      )
      .map((o) => o.candidate),
  )
  const kept =
    named.size === 0
      ? objections
      : objections.filter(
          (o) =>
            !(
              o.by === 'workstation-cleaner' &&
              o.code === DISCARD_USER_DATA &&
              named.has(o.candidate)
            ),
        )
  const legends = new Map<string, Legend | undefined>(
    [...plugins, ...leftOut].map((p) => [p.name, p.legend]),
  )
  const told = kept.map((o) => explained(o, legends.get(o.by)))
  const roots = Object.fromEntries(plugins.map((p) => [p.name, boundsOf(p.name).roots]))
  const selfRoots = Object.fromEntries(plugins.map((p) => [p.name, boundsOf(p.name).self]))
  progress.emit({ type: 'done', candidates: candidates.length, ms: progress.elapsed() })
  return {
    plugins,
    ctx: scoped,
    candidates,
    objections: told,
    warnings,
    linked,
    roots,
    selfRoots,
    notes,
    noteExplain,
    guarded: leftOut.map((p) => p.name),
  }
}

/**
 * What a person chose, as {@link decide} reads it. Candidates are named by id.
 *
 *   `select` work on exactly these, instead of the default: every candidate
 *            its owner has not held for review and nothing refuses or
 *            protests. For a checklist (`clean -i`) or a run that already
 *            chose.
 *   `pick`   also run these: a candidate held for review
 *            (`held: true`) runs only when picked or selected.
 *   `spare`  leave these alone: an id, a path (a ref candidate's ref,
 *            `at`, or `<at>:<ref>`, as a git branch's path was), a name
 *            (every candidate of that name, as a branch and the worktree
 *            that has it), or a glob (`*`, `**`, `?`) over ids, paths and
 *            names.
 *
 * The same words repo-cleaner's approval uses, with the same meaning.
 */
export interface Selection {
  select: readonly string[] | null
  pick: readonly string[]
  spare: readonly string[]
}

/** The default selection: nothing chosen, picked or spared. */
export const DEFAULT_SELECTION: Selection = { select: null, pick: [], spare: [] }

/** Whether `entry`, one `spare`, names `c`. */
export function spares(entry: string, c: Candidate): boolean {
  const names = [
    c.id,
    c.path ?? c.ref,
    ...(c.at === undefined ? [] : [c.at]),
    // A git branch's path was `<repo>:<branch>`, and a spare may still name it so.
    ...(c.at === undefined || c.ref === undefined ? [] : [`${c.at}:${c.ref}`]),
    ...(c.name === undefined ? [] : [c.name]),
  ]
  if (isGlob(entry)) {
    const re = globRegExp(entry)
    return names.some((n) => re.test(n))
  }
  return names.includes(entry)
}

/**
 * Refuses a selection that contradicts itself: a candidate both chosen and
 * spared by the same text.
 *
 * @experimental
 */
export function checkSelection(sel: Selection): void {
  const chosen = [...(sel.select ?? []), ...sel.pick]
  const both = chosen.find((id) => sel.spare.includes(id))
  if (both !== undefined) throw new SelectionError(`${both} is both picked and spared`)
}

/**
 * A selection that cannot be honoured as typed.
 *
 * @experimental
 */
export class SelectionError extends Error {
  override name = 'SelectionError'
}

/** A plan whose candidates belong to a plugin this install does not have. */
export class StalePlan extends Error {
  override name = 'StalePlan'
}

/** A plan of `s`: every candidate and objection, and what was chosen and allowed. */
export function plan(
  s: Pick<Survey, 'candidates' | 'objections' | 'warnings'>,
  opts: {
    targets?: readonly string[] | undefined
    targetsGiven?: boolean | undefined
    ignore?: readonly string[] | undefined
    /** The descriptor plugins the survey ran; none when undefined. */
    descriptors?: readonly DescriptorRecord[] | undefined
    select?: readonly string[] | null | undefined
    pick?: readonly string[] | undefined
    spare?: readonly string[] | undefined
    allow?: readonly string[] | undefined
    now?: Date
  } = {},
): Plan {
  const selection: Selection = {
    select: opts.select === undefined || opts.select === null ? null : [...opts.select],
    pick: [...(opts.pick ?? [])],
    spare: [...(opts.spare ?? [])],
  }
  checkSelection(selection)
  return {
    version: PLAN_VERSION,
    createdAt: (opts.now ?? new Date()).toISOString(),
    targets: [...(opts.targets ?? [])],
    targetsGiven: opts.targetsGiven ?? false,
    select: selection.select === null ? null : [...selection.select],
    pick: [...selection.pick],
    spare: [...selection.spare],
    allow: [...(opts.allow ?? [])],
    ignore: [...(opts.ignore ?? [])],
    descriptors: (opts.descriptors ?? []).map((d) => ({ ...d })),
    warnings: s.warnings,
    // A copy, so a plugin that mutates and returns the same objects on re-discovery cannot change the plan.
    candidates: structuredClone(s.candidates),
    objections: structuredClone(s.objections),
  }
}

/** What a plan runs, and what it leaves out and why, as {@link decide} works it out. */
export interface Decision {
  /** What runs, each candidate after the ones it requires. */
  run: Candidate[]
  dropped: Dropped[]
}

/**
 * What runs: the selected ids, or without a selection every candidate its
 * owner has not marked `held: true` and nothing objects to at `refuse`
 * or `protest`; then the picked ids too; then less what is spared. A spared
 * candidate that would have run is dropped as `spared`, a refused one as
 * `blocked`, an un-granted protest as `not-allowed`, an unknown id as `gone`.
 * A candidate whose requirement does not run is dropped as `blocked`, and so
 * on up the chain, its detail naming each such requirement and what would let
 * it run (see {@link explainer}). A `note` never gates.
 */
export function decide(
  candidates: readonly Candidate[],
  objections: readonly Objection[],
  selection: Selection,
  allow: readonly string[],
): Decision {
  const byId = new Map(candidates.map((c) => [c.id, c]))
  const granted = new Set(allow)
  const byCandidate = new Map<string, Objection[]>()
  for (const o of objections) {
    if (o.level !== 'note')
      byCandidate.set(o.candidate, [...(byCandidate.get(o.candidate) ?? []), o])
  }
  const gating = (id: string, level: Objection['level']): Objection[] =>
    (byCandidate.get(id) ?? []).filter((o) => o.level === level)
  const unmet = (id: string): Objection[] =>
    gating(id, 'protest').filter((o) => !granted.has(o.code))
  // With no selection, only what no owner has held back: an owner marks a candidate
  // `held: true` when it wants a person to choose it.
  const base =
    selection.select ??
    candidates
      .filter(
        (c) => c.held !== true && gating(c.id, 'refuse').length === 0 && unmet(c.id).length === 0,
      )
      .map((c) => c.id)

  const dropped: Dropped[] = []
  const running = new Map<string, Candidate>()
  for (const id of new Set([...base, ...selection.pick])) {
    const c = byId.get(id)
    const spare = c === undefined ? undefined : selection.spare.find((e) => spares(e, c))
    if (spare !== undefined) {
      dropped.push({
        id,
        reason: 'spared',
        detail: `--spare ${spare}`,
        explain: core('drop:spared', `--spare ${spare}`),
      })
      continue
    }
    const refused = gating(id, 'refuse')
    const missing = unmet(id)
    if (c === undefined) {
      dropped.push({
        id,
        reason: 'gone',
        detail: 'no plugin proposes it now',
        explain: core('drop:gone', `No plugin proposes ${id} now.`),
      })
    } else if (refused.length > 0) {
      const detail = refused.map((o) => `${o.by}: ${o.reason}`).join('; ')
      dropped.push({
        id,
        reason: 'blocked',
        detail,
        explain: firstOf(refused, 'drop:blocked', detail),
      })
    } else if (missing.length > 0) {
      const codes = [...new Set(missing.map((o) => o.code))]
      const detail = `needs --allow ${codes.join(', ')}`
      dropped.push({
        id,
        reason: 'not-allowed',
        detail,
        explain: withTodo(firstOf(missing, 'drop:not-allowed', detail), [
          {
            text: `Allow it when the plan is made, if you accept it. ${ALLOW_COVERS_ALL}`,
            flag: codes.map((code) => `--allow ${shellQuote(code)}`).join(' '),
          },
        ]),
      })
    } else running.set(id, c)
  }
  const explain = explainer(byId, gating, unmet, selection, dropped)
  return { ...closeRequires(running, dropped, explain), dropped }
}

/**
 * The explanation of the first of `objections` that has one, with every
 * objection's reason as `why`; else the core's `key` with `detail`.
 */
function firstOf(objections: readonly Objection[], key: string, detail: string): Explanation {
  const first = objections.find((o) => o.explain !== undefined)?.explain
  if (first === undefined) return core(key, detail)
  const why = objections.map((o) => o.explain?.why ?? o.reason).join(' ')
  return { ...first, why }
}

/** Why a candidate does not run, worded to follow "which": what would let it run. */
type Explain = (id: string) => string

/** `d` worded to follow "which". */
function because(d: Dropped): string {
  if (d.reason === 'not-allowed') return d.detail
  if (d.reason === 'spared') return `is spared (${d.detail})`
  if (d.reason === 'gone') return 'is gone'
  return `is ${d.reason}: ${d.detail}`
}

/**
 * Explains, from the candidates and the selection, why one does not run:
 * gone, spared, refused (and by whom), or what it needs (`--pick <id>` for
 * one held or not selected, when the plan is made, `--allow <code>` for a
 * protest not granted);
 * failing those, its entry in `dropped`, as for one blocked by its own
 * requirement.
 */
function explainer(
  byId: ReadonlyMap<string, Candidate>,
  gating: (id: string, level: Objection['level']) => Objection[],
  unmet: (id: string) => Objection[],
  selection: Selection,
  dropped: readonly Dropped[],
): Explain {
  return (id) => {
    const c = byId.get(id)
    if (c === undefined) return 'is gone'
    const spare = selection.spare.find((e) => spares(e, c))
    if (spare !== undefined) return `is spared (--spare ${spare})`
    const refused = gating(id, 'refuse')
    if (refused.length > 0) {
      return `is refused (${refused.map((o) => `${o.by}: ${o.reason}`).join('; ')})`
    }
    const chosen =
      selection.pick.includes(id) ||
      (selection.select === null ? c.held !== true : selection.select.includes(id))
    const codes = [...new Set(unmet(id).map((o) => o.code))]
    const needs = [
      ...(chosen ? [] : [`--pick ${shellQuote(id)}`]),
      ...(codes.length > 0 ? [`--allow ${codes.join(', ')}`] : []),
    ]
    // A saved plan takes no --pick or --allow at `clean --plan`: they go where it is made.
    if (needs.length > 0) return `needs ${needs.join(' ')}${chosen ? '' : ' when the plan is made'}`
    const entry = dropped.find((d) => d.id === id)
    return entry === undefined ? 'does not run' : because(entry)
  }
}

/** True when following `requires` from `c` leads back to `c`. */
function requiresItself(c: Candidate, running: ReadonlyMap<string, Candidate>): boolean {
  const seen = new Set<string>()
  const stack = [...(c.requires ?? [])]
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    if (id === c.id) return true
    if (seen.has(id)) continue
    seen.add(id)
    stack.push(...(running.get(id)?.requires ?? []))
  }
  return false
}

/**
 * Drop what requires something that is not running or is in a cycle, until
 * none does, naming each requirement that does not run and, by `explain`,
 * why; order the rest, requirements first.
 */
function closeRequires(
  running: Map<string, Candidate>,
  dropped: Dropped[],
  explain: Explain,
): { run: Candidate[] } {
  for (let again = true; again;) {
    again = false
    for (const c of running.values()) {
      const lacking = (c.requires ?? []).filter((r) => !running.has(r))
      const cyclic = lacking.length === 0 && requiresItself(c, running)
      if (lacking.length === 0 && !cyclic) continue
      running.delete(c.id)
      const detail = cyclic
        ? 'its requirements form a cycle'
        : lacking.map((r) => `requires ${r}, which ${explain(r)}`).join('; ')
      dropped.push({
        id: c.id,
        reason: 'blocked',
        detail,
        explain: cyclic
          ? core('drop:cycle', detail)
          : core(
              'drop:requires',
              detail,
              lacking.map((r) => ({ text: `First let ${r} run: it ${explain(r)}` })),
            ),
      })
      again = true
    }
  }
  const run: Candidate[] = []
  const seen = new Set<string>()
  const visit = (c: Candidate): void => {
    if (seen.has(c.id)) return
    seen.add(c.id)
    for (const r of c.requires ?? []) visit(running.get(r)!)
    run.push(c)
  }
  for (const c of running.values()) visit(c)
  return { run }
}

/**
 * What the plan decided, from its own candidates and objections.
 *
 * @experimental
 */
export function decidePlan(p: Plan): Decision {
  return decide(
    p.candidates,
    p.objections,
    { select: p.select, pick: p.pick, spare: p.spare },
    p.allow,
  )
}

/** Whether `c`, `capped` now or in the plan, may free more than `before`, its row in the plan; one without a size may. */
const outgrew = (before: Candidate, c: Candidate): boolean =>
  (before.capped === true || c.capped === true) &&
  (before.bytes === undefined || c.bytes === undefined || c.bytes > before.bytes)

/** The owners of `plan`'s candidates that `known` does not name, each once, in order. */
function unknownOwners(plan: Plan, known: Iterable<string>): string[] {
  const have = new Set(known)
  return [...new Set(plan.candidates.map((c) => c.owner))].filter((n) => !have.has(n))
}

/**
 * Judge a plan against the world now. Surveys again and decides over exactly
 * what the plan would run, so a refusal that appeared since is `blocked`, a
 * protest nobody granted `not-allowed`, a vanished candidate `gone`, and one whose evidence
 * moved (repo-cleaner's `sameFingerprint`), that its owner holds now and did not
 * then, or a `capped` one that grew, `changed`. One held then that is held no
 * longer still runs.
 *
 * A plugin left out now for the home ({@link Plugin.readsOutsideHome}) cannot
 * check again what it objected to, nor `prepare` it: every candidate it
 * objected to in the plan, at any level, is `blocked`, and every one it owns
 * is `gone`, each saying why.
 *
 * `known` names every plugin this install has, skipped ones too; it defaults
 * to `plugins`' names. A candidate whose owner `known` lacks throws
 * {@link StalePlan} instead of being dropped as `gone`.
 */
export async function recheck(
  p: Plan,
  plugins: readonly Plugin[],
  ctx: RunCtx,
  known: Iterable<string> = plugins.map((q) => q.name),
  options: SurveyOptions = {},
): Promise<{ decision: Decision; survey: Survey }> {
  const strangers = unknownOwners(p, known)
  if (strangers.length > 0) {
    throw new StalePlan(
      `no plugin named ${strangers.join(', ')}, which the plan's candidates belong to; sweep again`,
    )
  }
  const decided = decidePlan(p)
  const ignore = [...new Set([...(ctx.ignore ?? []), ...p.ignore])]
  const fresh = await survey(plugins, { ...ctx, ignore, allow: p.allow }, options)
  const planned: Decision = { ...decided, run: [], dropped: [...decided.dropped] }
  const guarded = new Set(fresh.guarded)
  const skippedNow = (name: string): string => `${name} was ${fresh.notes[name] ?? 'skipped'}`
  for (const c of decided.run) {
    const dir = ignoredBy(c, ignore)
    const by = [
      ...new Set(
        p.objections.filter((o) => o.candidate === c.id && guarded.has(o.by)).map((o) => o.by),
      ),
    ]
    if (dir !== undefined) {
      const detail = `inside ignored ${dir}`
      planned.dropped.push({
        id: c.id,
        reason: 'ignored',
        detail,
        explain: core('drop:ignored', detail),
      })
    } else if (guarded.has(c.owner)) {
      const detail = `its owner ${skippedNow(c.owner)}`
      planned.dropped.push({
        id: c.id,
        reason: 'gone',
        detail,
        explain: core('owner-skipped', detail, fresh.noteExplain[c.owner]?.todo),
      })
    } else if (by.length > 0) {
      const objected = by.map((b) => `${b} objected to it in the plan, and ${skippedNow(b)}`)
      planned.dropped.push({
        id: c.id,
        reason: 'blocked',
        detail: objected.join('; '),
        explain: core(
          'owner-skipped',
          objected.join('; '),
          by.flatMap((b) => fresh.noteExplain[b]?.todo ?? []),
        ),
      })
    } else planned.run.push(c)
  }
  const now = decide(
    fresh.candidates,
    fresh.objections,
    { select: planned.run.map((c) => c.id), pick: [], spare: [] },
    p.allow,
  )
  // A plan's allows are fixed: `clean --plan` takes no --allow, so say where it goes.
  const dropped = [...planned.dropped, ...now.dropped].map((d): Dropped =>
    d.reason === 'not-allowed' ? { ...d, detail: `${d.detail} when the plan is made` } : d,
  )
  const changed = (id: string, detail: string, explain = core('drop:changed', detail)): void => {
    dropped.push({ id, reason: 'changed', detail, explain })
  }
  const kept = new Map<string, Candidate>()
  const plannedById = new Map(planned.run.map((q) => [q.id, q]))
  for (const c of now.run) {
    const before = plannedById.get(c.id)
    if (before !== undefined && !sameFingerprint(before.evidence, c.evidence)) {
      changed(c.id, 'its evidence moved since the plan')
    } else if (before !== undefined && before.held !== true && c.held === true) {
      // Nobody chose it held, not even by a pick.
      const detail = 'it is held for review now, and was not in the plan'
      changed(
        c.id,
        detail,
        c.heldBecause === undefined
          ? core('drop:changed', detail)
          : { ...c.heldBecause, title: `Held now: ${c.heldBecause.title}` },
      )
    } else if (before !== undefined && outgrew(before, c)) {
      const size = (b: number | undefined): string => (b === undefined ? 'no size' : `${b} bytes`)
      changed(c.id, `the plan showed ${size(before.bytes)}, now ${size(c.bytes)}`)
    } else kept.set(c.id, c)
  }
  const explain: Explain = (id) => {
    const entry = dropped.find((d) => d.id === id)
    return entry === undefined ? 'does not run' : because(entry)
  }
  return { decision: { ...closeRequires(kept, dropped, explain), dropped }, survey: fresh }
}

/** Options for {@link clean}. All are optional. */
export interface CleanOptions {
  /** Where the plan came from, for the receipt. */
  source?: string
  /** Plan the steps and run no phase after the re-check. */
  dryRun?: boolean
  /** The receipt is rewritten here after every step. */
  receiptPath?: string
  /** What the caller dropped before this re-check, such as the skips a preview showed: the receipt lists them ahead of its own. */
  dropped?: readonly Dropped[]
  /** Every plugin name this install has, as {@link recheck} takes it. */
  known?: Iterable<string> | undefined
  /** The clock the receipt's times are read from. Default: the system clock. */
  now?: () => Date
  /**
   * Per protest code, the rows a person allowed it for, as `clean -i` asks
   * row by row. A plan's `allow` is one list, so at delete time a row that
   * carries one of these codes and was not asked about it is dropped.
   *
   * @experimental
   */
  grantedFor?: GrantedFor
  /** Called with each {@link CleanEvent}; what it throws is ignored. */
  onProgress?: ((event: CleanEvent) => void) | undefined
  /**
   * Stops the run between candidates once aborted, such as on Ctrl-C: the
   * candidate deleting goes on to its end, and each one after it is
   * `skipped`, so the receipt ends `failed`.
   */
  signal?: AbortSignal | undefined
}

/**
 * One step of a {@link clean} as it happens, for a progress display: the
 * re-check's {@link SurveyEvent}s, then `checked` with how many run, once
 * the receipt's first save is done, then each candidate's step, `running`
 * and then its result.
 */
export type CleanEvent =
  | SurveyEvent
  | { type: 'checked'; run: number; dropped: number }
  | { type: 'step'; id: string; state: 'running' }
  | { type: 'step'; id: string; state: Step['result']; error: string | null }

/**
 * Per protest code, the ids it was allowed for.
 *
 * @experimental
 */
export type GrantedFor = ReadonlyMap<string, ReadonlySet<string>>

/**
 * `d` without each row that carries a protest whose code `granted` allowed
 * for other rows only, and without any row that requires one left out; each
 * goes to `dropped`. A yes given for one row never covers another.
 */
export function onlyGranted(
  d: Decision,
  objections: readonly Objection[],
  granted: GrantedFor,
): Decision {
  const unasked = (id: string): string[] => [
    ...new Set(
      objections
        .filter(
          (o) =>
            o.candidate === id &&
            o.level === 'protest' &&
            granted.has(o.code) &&
            granted.get(o.code)!.has(id) !== true,
        )
        .map((o) => o.code),
    ),
  ]
  const dropped: Dropped[] = []
  const out = new Set<string>()
  let run = d.run.filter((c) => {
    const codes = unasked(c.id)
    if (codes.length === 0) return true
    const detail = `carries ${codes.join(', ')}, which was allowed for other rows and not asked about for this one`
    dropped.push({
      id: c.id,
      reason: 'not-allowed',
      detail,
      explain: core('drop:not-allowed', detail, [
        { text: 'Run clean -i again, so it is asked about', flag: 'workstation-cleaner clean -i' },
      ]),
    })
    out.add(c.id)
    return false
  })
  // What requires a row left out does not run either; `run` lists requirements first.
  run = run.filter((c) => {
    const gone = (c.requires ?? []).find((r) => out.has(r))
    if (gone === undefined) return true
    const detail = `requires ${gone}, which was left out`
    dropped.push({ id: c.id, reason: 'blocked', detail, explain: core('drop:requires', detail) })
    out.add(c.id)
    return false
  })
  return { run, dropped: [...d.dropped, ...dropped] }
}

/**
 * Re-check `p`, then for each candidate, one at a time: `prepare` on every
 * plugin, `delete` on its owner, `deleted` on the others. A throw or time-out
 * in `prepare` or `delete` fails that candidate and skips those requiring it;
 * a {@link FatalRun} stops the run and skips the rest. `deleted` failures are
 * recorded and change nothing. Every kit is unbound after.
 */
export async function clean(
  p: Plan,
  plugins: readonly Plugin[],
  ctx: RunCtx,
  opts: CleanOptions = {},
): Promise<Receipt> {
  try {
    return await cleanBound(p, plugins, ctx, opts)
  } finally {
    // No kit keeps this run's bounds once it is over.
    for (const q of plugins) bindKit(q, undefined)
  }
}

/** {@link clean}, leaving each kit bound as its last delete or the re-check bound it. */
async function cleanBound(
  p: Plan,
  plugins: readonly Plugin[],
  ctx: RunCtx,
  opts: CleanOptions,
): Promise<Receipt> {
  const now = opts.now ?? (() => new Date())
  const head = { version: RECEIPT_VERSION, plan: opts.source ?? '(swept)' } as const
  const emit = (event: CleanEvent): void => {
    try {
      opts.onProgress?.(event)
    } catch {
      // A broken display does not stop the clean.
    }
  }
  let checked: Awaited<ReturnType<typeof recheck>>
  try {
    checked = await recheck(p, plugins, ctx, opts.known, { onProgress: opts.onProgress })
  } catch (err) {
    // A throw from the re-check still leaves a receipt saying nothing ran.
    if (opts.receiptPath !== undefined && opts.dryRun !== true) {
      const at = now().toISOString()
      try {
        writeReceipt(opts.receiptPath, {
          ...head,
          status: 'failed',
          startedAt: at,
          finishedAt: at,
          warnings: [...p.warnings],
          dropped: [...(opts.dropped ?? [])],
          steps: [],
        })
      } catch {
        // the original error is the one to report
      }
    }
    throw err
  }
  const decision =
    opts.grantedFor === undefined
      ? checked.decision
      : onlyGranted(checked.decision, checked.survey.objections, opts.grantedFor)
  const s: Survey = { ...checked.survey, ctx: { ...checked.survey.ctx, run: [...decision.run] } }
  const receipt: Receipt = {
    ...head,
    status: opts.dryRun === true ? 'dry-run' : 'running',
    startedAt: now().toISOString(),
    finishedAt: null,
    warnings: [...p.warnings, ...s.warnings],
    dropped: [...(opts.dropped ?? []), ...decision.dropped],
    steps: [],
  }
  const save = (): void => {
    if (opts.receiptPath !== undefined) writeReceipt(opts.receiptPath, receipt)
  }
  save()
  // After the first save, so a listener can count on the receipt being there.
  emit({ type: 'checked', run: decision.run.length, dropped: decision.dropped.length })
  const byName = new Map(s.plugins.map((q) => [q.name, q]))
  const stopped = new Set<string>()
  let fatal: string | null = null

  try {
    for (const c of decision.run) {
      const step: Step = {
        id: c.id,
        owner: c.owner,
        preparedBy: [],
        result: 'ok',
        delete: null,
        error: null,
        notified: [],
      }
      receipt.steps.push(step)
      emit({ type: 'step', id: c.id, state: 'running' })
      if (fatal === null && opts.signal?.aborted === true) fatal = 'interrupted'
      const halted = c.requires?.find((r) => stopped.has(r))
      const skip =
        fatal !== null
          ? `${STOPPED_PREFIX}${fatal}`
          : halted !== undefined
            ? `requires ${halted}, which did not complete`
            : null
      if (skip !== null) {
        step.result = 'skipped'
        step.error = skip
        step.explain = core(fatal !== null ? 'step:stopped' : 'step:requires-failed', skip)
      } else if (opts.dryRun === true) {
        step.result = 'would-run'
      } else {
        fatal = await runOne(c, step, s, byName.get(c.owner))
      }
      if (step.result === 'failed' || step.result === 'skipped') stopped.add(c.id)
      save()
      emit({ type: 'step', id: c.id, state: step.result, error: step.error })
    }
  } catch (err) {
    // A write or a plugin escaped: leave a receipt that says the run did not finish.
    receipt.status = 'failed'
    if (opts.dryRun !== true) receipt.outcome = 'stopped'
    receipt.finishedAt = now().toISOString()
    try {
      save()
    } catch {
      // the original error is the one to report
    }
    throw err
  }

  receipt.finishedAt = now().toISOString()
  if (opts.dryRun !== true) {
    receipt.status = receipt.steps.some((x) => x.result === 'failed' || x.result === 'skipped')
      ? 'failed'
      : 'complete'
    receipt.outcome = runOutcome(receipt.steps, fatal !== null, receipt.dropped.length)
  }
  save()
  return receipt
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

/**
 * A `delete`'s answer as a {@link DeleteResult}: a string is its text. An
 * `outcome` it does not know, or `freed` that is not a count of bytes, is
 * left out; the delete happened, so its answer is kept, not failed.
 */
export function deleteAnswer(answer: unknown): DeleteResult {
  if (typeof answer === 'string') return { text: answer }
  if (!isRecord(answer) || typeof answer['text'] !== 'string') return { text: String(answer) }
  const outcome = answer['outcome']
  const freed = answer['freed']
  return {
    text: answer['text'],
    ...((DELETE_OUTCOMES as readonly unknown[]).includes(outcome)
      ? { outcome: outcome as DeleteResult['outcome'] }
      : {}),
    ...(typeof freed === 'number' && Number.isFinite(freed) && freed >= 0 ? { freed } : {}),
  }
}

/** A `deleted` hook's answer, as its receipt entry adds it: `not-tracked` and its text, or nothing. */
function notTracked(told: unknown): { outcome?: 'not-tracked'; text?: string } {
  if (!isRecord(told) || told['outcome'] !== 'not-tracked') return {}
  const text = told['text']
  return { outcome: 'not-tracked', ...(typeof text === 'string' ? { text } : {}) }
}

/** Prepare, delete and notify one candidate, recording on `step`. Returns the message of a {@link FatalRun}, else null. */
async function runOne(
  c: Candidate,
  step: Step,
  s: Survey,
  owner: Plugin | undefined,
): Promise<string | null> {
  // The thrown explanation wins over the core's `key`, which says only where it failed.
  const fail = (err: unknown, prefix = '', key = 'step:failed'): string | null => {
    step.result = 'failed'
    step.error = prefix + errorText(err)
    const own = explanationOf(err)
    step.explain =
      own === undefined ? core(key, step.error) : { ...own, why: own.why ?? step.error }
    return err instanceof FatalRun ? step.error : null
  }
  // A folder made since the survey, or a link moved, may put it in an agent's folder now; checked before any prepare.
  const agents = agentFolderOf(c, agentFoldersOf(s.ctx))
  if (agents !== undefined) return fail(agentFolderReason(c, agents), '', 'step:agent-worktree')
  for (const q of s.plugins) {
    if (q.prepare === undefined) continue
    try {
      const said = await callHook(q, 'prepare', s.ctx, (x) => q.prepare!(c, x))
      step.preparedBy.push(q.name)
      if (typeof said === 'string') (step.prepared ??= []).push(`${q.name}: ${said}`)
    } catch (err) {
      return fail(err, `${q.name}: prepare failed: `, 'step:prepare-failed')
    }
  }
  if (owner?.delete === undefined) {
    return fail(`${c.owner} cannot delete`, '', 'step:cannot-delete')
  }
  // A ref has no folder to check; a path is checked again on its real path, which may have moved since the survey.
  let bounds: Bounds | undefined
  if (c.path !== undefined) {
    let answer: unknown
    try {
      answer =
        owner.roots === undefined
          ? []
          : await callHook(owner, 'roots', s.ctx, (x) => owner.roots!(x))
    } catch (err) {
      return fail(err, `${c.owner}: roots failed: `, 'step:roots-failed')
    }
    // Git is asked afresh: a worktree made since the survey must still refuse the root that holds it.
    const linked = linkedCheckouts(s.ctx.targets)
    const at = { targets: s.ctx.targets, linked, home: s.ctx.home ?? homedir() }
    const { roots, self, problems } = acceptRoots(answer, at)
    bounds = { roots, self, ...at }
    const why = outside(c, bounds)
    if (why !== null) {
      return fail(
        problems.length === 0 ? why : `${why}; roots refused: ${problems.join('; ')}`,
        '',
        'step:outside-roots',
      )
    }
  }
  // The owner's kit removes within what was just checked; a ref delete removes no folder.
  bindKit(owner, bounds)
  try {
    const answer: unknown = await callHook(owner, 'delete', s.ctx, async (x) => {
      // Bound by this call's signal too, which no other run binds.
      bindKit(owner, bounds, x.signal)
      try {
        return await owner.delete!(c, x)
      } finally {
        bindKit(owner, undefined, x.signal)
      }
    })
    const said = deleteAnswer(answer)
    step.delete = said.text
    if (said.outcome !== undefined) step.outcome = said.outcome
    if (said.freed !== undefined) step.freed = said.freed
  } catch (err) {
    return fail(err)
  }
  for (const q of s.plugins) {
    if (q === owner || q.deleted === undefined) continue
    try {
      const told: unknown = await callHook(q, 'deleted', s.ctx, (x) => q.deleted!(c, x))
      step.notified.push({ plugin: q.name, error: null, ...notTracked(told) })
    } catch (err) {
      step.notified.push({ plugin: q.name, error: errorText(err) })
    }
  }
  return null
}
