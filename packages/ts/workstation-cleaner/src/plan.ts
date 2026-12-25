/** The flat plan and receipt: one list of candidates, one step per candidate. */

import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { atomicWrite } from '@osdlc/etag-write'
import { z } from 'zod'

import { ExplanationSchema } from './explain.ts'
import { COST_DESCRIPTIONS, DELETE_OUTCOMES, DROP_REASONS, LEVELS } from './types.ts'

/**
 * 3: a plan records the file behind each descriptor plugin it ran. A plan of
 * another version is refused (see {@link parsePlan}).
 *
 * @experimental
 */
export const PLAN_VERSION = 3
/**
 * The receipt format's version, which {@link ReceiptSchema} reads.
 *
 * @experimental
 */
export const RECEIPT_VERSION = 1

const candidateFields = {
  id: z.string(),
  kind: z.string(),
  owner: z.string(),
  why: z.string(),
  bytes: z.number().optional(),
  evidence: z.record(z.string(), z.unknown()),
  requires: z.array(z.string()).optional(),
  name: z.string().optional(),
  held: z.boolean().optional(),
  heldBecause: ExplanationSchema.optional(),
  costDescription: z.enum(COST_DESCRIPTIONS).optional(),
  unmeasured: z.boolean().optional(),
  capped: z.boolean().optional(),
}

export const CandidateSchema = z.union([
  z.object({
    ...candidateFields,
    path: z.string(),
    ref: z.never().optional(),
    at: z.never().optional(),
  }),
  z.object({
    ...candidateFields,
    ref: z.string(),
    at: z.string().optional(),
    path: z.never().optional(),
  }),
])

export const ObjectionSchema = z.object({
  by: z.string(),
  candidate: z.string(),
  level: z.enum(LEVELS),
  code: z.string(),
  reason: z.string(),
  coversLoss: z.boolean().optional(),
  explain: ExplanationSchema.optional(),
})

/**
 * A descriptor plugin a plan ran: its name, where its file came from, the file, and the file's sha256.
 *
 * @experimental
 */
export const DescriptorRecordSchema = z
  .object({
    name: z.string(),
    source: z.enum(['shipped', 'user', 'flag']),
    path: z.string(),
    sha256: z.string(),
  })
  .strict()

/** A descriptor plugin a plan ran, as a plan records it. */
export type DescriptorRecord = z.infer<typeof DescriptorRecordSchema>

/**
 * The plan file, as `plan -o` writes it: the targets and options it was swept
 * with, every candidate and every objection. {@link parsePlan} reads one.
 *
 * @experimental
 */
export const PlanSchema = z
  .object({
    version: z.literal(PLAN_VERSION),
    createdAt: z.string(),
    /** The targets the plan was swept over, so `clean --plan` checks the same place. */
    targets: z.array(z.string()),
    /** Whether a person named the targets, as `RunCtx.targetsGiven`, so `clean --plan` tells plugins the same. */
    targetsGiven: z.boolean(),
    /** Exactly these candidate ids; null means the default: every one nothing objects to and no owner holds for review. */
    select: z.array(z.string()).nullable(),
    /** Candidate ids run as well as the default or the selection. */
    pick: z.array(z.string()),
    /** Ids, paths, names or globs left alone. */
    spare: z.array(z.string()),
    /** The protest codes granted by name. */
    allow: z.array(z.string()),
    /** The ignore list the plan was swept with; `clean --plan` honours it as well as the current one. */
    ignore: z.array(z.string()).default([]),
    /**
     * Each descriptor plugin the plan ran, by name. `clean --plan` stops
     * unless it is given each `--descriptor` among them again, and when any
     * is replaced, edited or gone, or a plugin the plan's candidates belong
     * to is now a descriptor it does not record.
     */
    descriptors: z.array(DescriptorRecordSchema),
    warnings: z.array(z.string()),
    candidates: z.array(CandidateSchema),
    objections: z.array(ObjectionSchema),
  })
  .strict()

/** A saved plan: what a sweep found and what a plain `clean` of it runs. */
export type Plan = z.infer<typeof PlanSchema>

const DroppedSchema = z.object({
  id: z.string(),
  reason: z.enum(DROP_REASONS),
  detail: z.string(),
  /** The reason told for a person. */
  explain: ExplanationSchema.optional(),
})

/** A candidate the re-check left out, why ({@link DROP_REASONS}), and the detail. */
export type Dropped = z.infer<typeof DroppedSchema>

export const StepSchema = z.object({
  id: z.string(),
  owner: z.string(),
  /** The plugins whose `prepare` ran without failing, in order. */
  preparedBy: z.array(z.string()),
  /** What a `prepare` reported doing, as `<plugin>: <sentence>`; absent when none did. */
  prepared: z.array(z.string()).optional(),
  result: z.enum(['ok', 'failed', 'skipped', 'would-run']),
  /** The owner's result sentence; null when the delete did not run. */
  delete: z.string().nullable(),
  /** What the delete came to, when its owner said; absent in a receipt from before it was recorded. */
  outcome: z.enum(DELETE_OUTCOMES).optional(),
  /** Bytes the delete freed, when its owner measured them. */
  freed: z.number().optional(),
  /** Why it did not complete: a failed prepare or delete, or the reason it was skipped. */
  error: z.string().nullable(),
  /**
   * Each plugin told after the delete, with its error if it failed, and
   * `outcome: 'not-tracked'` with its `text` when it kept no record of it.
   */
  notified: z.array(
    z.object({
      plugin: z.string(),
      error: z.string().nullable(),
      outcome: z.literal('not-tracked').optional(),
      text: z.string().optional(),
    }),
  ),
  /** Why it failed or was skipped, told for a person. */
  explain: ExplanationSchema.optional(),
})

/**
 * One step of a receipt: a candidate the run was to delete, and what came of
 * it, which may be that it was not tried (`skipped`, or `would-run` in a dry run).
 */
export type Step = z.infer<typeof StepSchema>

/**
 * What a run came to, for a person: `done`, every row deleted; `partly-done`,
 * some deleted and some not; `nothing-deleted`; `stopped`, the run stopped
 * before its end (Ctrl-C, or a failure that stops every row after it).
 */
export const RUN_OUTCOMES = ['done', 'partly-done', 'nothing-deleted', 'stopped'] as const

/**
 * What a run came to: one of {@link RUN_OUTCOMES}. More values may be added in a minor release, so handle one you do not know.
 */
export type RunOutcome = (typeof RUN_OUTCOMES)[number]

/**
 * The receipt file `clean` writes: the plan it ran, each step and its
 * result, and what the re-check left out.
 *
 * @experimental
 */
export const ReceiptSchema = z.object({
  version: z.literal(RECEIPT_VERSION),
  plan: z.string(),
  /**
   * `failed` when any row's step failed or was skipped; see `outcome` for how much was
   * done. Rows the re-check left out (`dropped`) do not count here, so `complete` can
   * come with `outcome: 'partly-done'`.
   */
  status: z.enum(['dry-run', 'running', 'complete', 'failed']),
  /** What the run came to, once it finished; absent in a dry run, a running one, and an older receipt. */
  outcome: z.enum(RUN_OUTCOMES).optional(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  warnings: z.array(z.string()),
  dropped: z.array(DroppedSchema),
  steps: z.array(StepSchema),
})

/** What a `clean` did, step by step. */
export type Receipt = z.infer<typeof ReceiptSchema>

/** How {@link clean} words a row skipped because the run stopped; an older receipt is read by it. */
export const STOPPED_PREFIX = 'the run stopped: '

/**
 * What a finished run of `steps` came to (see {@link RUN_OUTCOMES}).
 * `stopped`: the run stopped before its end; unset, read from the steps, as
 * an older receipt that records no outcome says it only there. `leftOut`:
 * how many rows the re-check left out, which keep a run from being done.
 *
 * @experimental
 */
export function runOutcome(steps: readonly Step[], stopped?: boolean, leftOut = 0): RunOutcome {
  const halted =
    stopped ??
    steps.some((s) => s.result === 'skipped' && (s.error ?? '').startsWith(STOPPED_PREFIX))
  if (halted) return 'stopped'
  const ok = steps.filter((s) => s.result === 'ok').length
  if (ok === 0) return 'nothing-deleted'
  return ok === steps.length && leftOut === 0 ? 'done' : 'partly-done'
}

/**
 * Parse a plan's JSON text; `source` names where it came from, for the error.
 * A plan of another version, or one of this version this one cannot read (one
 * written before a field it needs, such as `targetsGiven`), is refused: sweep again.
 *
 * @experimental
 */
export function parsePlan(text: string, source: string): Plan {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`${source}: not JSON`)
  }
  const version = (json as { version?: unknown } | null)?.version
  if (version !== undefined && version !== PLAN_VERSION) {
    throw new Error(
      `${source}: a version ${JSON.stringify(version)} plan; this workstation-cleaner reads version ${PLAN_VERSION}: sweep again`,
    )
  }
  const parsed = PlanSchema.safeParse(json)
  if (!parsed.success && version === PLAN_VERSION) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(plan)'}: ${i.message}`)
    throw new Error(
      `${source}: a version ${PLAN_VERSION} plan this workstation-cleaner cannot read (${issues.join('; ')}): sweep again`,
    )
  }
  if (!parsed.success) {
    throw new Error(
      `${source}: not a workstation-cleaner plan (version ${PLAN_VERSION}): ${parsed.error.message}`,
    )
  }
  return parsed.data
}

/**
 * Read the plan file at `path`, as {@link parsePlan} reads its text.
 *
 * @experimental
 */
export function readPlan(path: string): Plan {
  return parsePlan(readFileSync(path, 'utf8'), path)
}

/**
 * The mode of a folder made for plans, receipts or the run log: only you may list or read it.
 *
 * @experimental
 */
export const STATE_DIR_MODE = 0o700

/**
 * The mode of a plan, a receipt and the run log, which list paths in your home: only you may read them.
 *
 * @experimental
 */
export const STATE_FILE_MODE = 0o600

/** `data` as JSON at `path`, atomically, readable only by you; a missing folder above it is made {@link STATE_DIR_MODE}. */
function writeJsonPrivate(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: STATE_DIR_MODE })
  atomicWrite(path, `${JSON.stringify(data, null, 2)}\n`, { mode: STATE_FILE_MODE })
}

/**
 * Write `plan` to `path` as JSON, atomically: a reader never sees half a file. The file is
 * mode {@link STATE_FILE_MODE}.
 *
 * @experimental
 */
export function writePlan(path: string, plan: Plan): void {
  writeJsonPrivate(path, plan)
}

/**
 * Write `receipt` to `path` as JSON, atomically, as {@link clean} does after every step. The
 * file is mode {@link STATE_FILE_MODE}.
 *
 * @experimental
 */
export function writeReceipt(path: string, receipt: Receipt): void {
  writeJsonPrivate(path, receipt)
}
