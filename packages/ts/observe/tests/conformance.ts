/**
 * Runs the agent-observe conformance suite's cases against this package.
 *
 * `packages/conformance/agent-observe/suite.json` is the family's suite, and
 * this package is its reference implementation. `conformance-write.ts` calls
 * {@link run} to write each case's `expect` or `error`, and
 * `conformance.test.ts` calls it to check them, so the two cannot drift.
 *
 * Every case runs on injected inputs: environment maps, probes, fake
 * runners, temporary directories. Nothing reads this machine.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import type { CommandResult, CommandRunner } from '@osdlc/command-seam'
import { z } from 'zod'

import {
  correlationFromEnv,
  LogEnvelopeSchema,
  newSortableId,
  readTag,
  type LogSource,
} from '../src/envelope.ts'
import { authorFromEnv, sessionEnv } from '../src/env.ts'
import {
  isPermissionNotification,
  normalizeHook,
  normalizeHookText,
  rawNumber,
  rawString,
  rawValue,
  type HookEnvelope,
  type HookHarness,
} from '../src/hook-payload.ts'
import {
  endSession,
  resolveLineage,
  resolveRun,
  runHeadlessSession,
  runInteractiveSession,
  type LifecycleEvent,
  type LifecyclePorts,
} from '../src/lifecycle.ts'
import {
  deriveMachineId,
  machineIdCachePath,
  resolveMachineId,
  resolveOriginator,
  type MachineProbe,
} from '../src/machine.ts'
import {
  defineSessionModel,
  isLegalTransition,
  looseSessionModel,
  type SessionOutcome,
  type SessionRunState,
} from '../src/model.ts'
import {
  parsePsEnvironment,
  processScanSupported,
  scanTaggedProcesses,
} from '../src/process-scan.ts'
import {
  decideReconcile,
  endedAsLost,
  reconcileSessions,
  type BackfillStatus,
  type ReconcilableRecord,
  type ReconcileEvidence,
} from '../src/reconcile.ts'
import { redactPatternProblem } from '../src/redact-pattern.ts'
import { appendRedactedJsonl } from '../src/redacted-writer.ts'
import {
  createRedactor,
  mergeRedactions,
  type RedactionRange,
  type Redactions,
  type RedactorOptions,
} from '../src/redactor.ts'
import { runStateForStatus, type AgentStatus } from '../src/status.ts'
import { appendJsonl, parseJsonl, readJsonlFrom } from '../src/writer.ts'

export const SUITE_PATH = join(import.meta.dirname, '../../../conformance/agent-observe/suite.json')

export interface Case {
  name: string
  input: Record<string, unknown>
  expect?: unknown
  error?: { kind: string }
  platforms?: string[]
  skip?: Record<string, string>
}

export interface Suite {
  family: string
  reference: string
  referenceVersion: string
  sections: Record<string, { description: string; cases: Case[] }>
}

export function readSuite(): Suite {
  return JSON.parse(readFileSync(SUITE_PATH, 'utf8')) as Suite
}

/** The keys a case may set. */
export const CASE_KEYS = ['name', 'input', 'expect', 'error', 'platforms', 'skip']

const PROBE = ['platform', 'files', 'commands', 'hostname']
const REDACTOR = ['env', 'envNames', 'extraPatterns', 'lint']
const LIFECYCLE = ['states', 'nows']

/**
 * Every section this implementation runs, with the keys its `input` may hold
 * (`required` must be there, `optional` may be).
 */
export const INPUT_KEYS: Record<string, { required: string[]; optional: string[] }> = {
  envelope_parse: { required: ['line'], optional: [] },
  envelope_line: {
    required: ['ts', 'kind', 'writer', 'source', 'correlation', 'fields'],
    optional: [],
  },
  correlation_from_env: { required: ['env'], optional: [] },
  author_from_env: { required: ['env'], optional: [] },
  read_tag: { required: ['env', 'name'], optional: [] },
  session_env: {
    required: ['id', 'machine'],
    optional: ['pin', 'task', 'projectRoot', 'run', 'subject', 'author'],
  },
  sortable_id: { required: ['prefix', 'now'], optional: [] },
  machine_id_derive: { required: PROBE, optional: [] },
  machine_id_cache_path: { required: ['env', 'home'], optional: [] },
  machine_id_resolve: { required: [...PROBE, 'cache', 'cacheBefore'], optional: [] },
  resolve_originator: {
    required: ['gitUserName', 'osUser', 'hostname', 'tz', 'identity'],
    optional: [],
  },
  jsonl_append: { required: ['before', 'values'], optional: ['sync'] },
  jsonl_parse: { required: ['text'], optional: [] },
  jsonl_read_from: { required: ['text', 'offset'], optional: [] },
  hook_normalize: { required: ['harness'], optional: ['payload', 'text', 'reads'] },
  permission_notification: { required: ['type'], optional: [] },
  run_state_for_status: { required: ['status'], optional: [] },
  legal_transition: { required: ['from', 'to'], optional: [] },
  reduce_events: { required: ['vocabulary', 'text'], optional: [] },
  record_parse: { required: ['vocabulary', 'record'], optional: [] },
  session_dir: { required: ['vocabulary', 'steps'], optional: [] },
  scan_ps: { required: ['withEnv', 'withoutEnv'], optional: [] },
  scan_darwin: { required: ['first'], optional: ['second'] },
  scan_proc: { required: ['entries'], optional: [] },
  process_scan_supported: { required: ['platform'], optional: [] },
  reconcile_decide: { required: ['process', 'hostOpen', 'quietMs', 'graceMs'], optional: [] },
  reconcile_run: {
    required: ['records', 'nowMs', 'graceMs', 'dryRun', 'machine', 'backfill', 'live'],
    optional: [
      'hostOpen',
      'lastEvidence',
      'reread',
      'endThrows',
      'hasAdapter',
      'hasDigest',
      'digest',
    ],
  },
  ended_as_lost: { required: ['state', 'outcome'], optional: [] },
  lifecycle_end_session: { required: [...LIFECYCLE, 'fallback', 'at', 'cause'], optional: [] },
  lifecycle_headless: { required: [...LIFECYCLE, 'spawn', 'afterExit'], optional: [] },
  lifecycle_interactive: {
    required: [...LIFECYCLE, 'host', 'waits', 'preset', 'open'],
    optional: [],
  },
  resolve_run: { required: ['fallbackSubject', 'env'], optional: ['run', 'subject'] },
  resolve_lineage: { required: ['id', 'startedAt', 'parents', 'alivePids', 'env'], optional: [] },
  redact: { required: ['text'], optional: REDACTOR },
  redact_json: { required: ['value'], optional: REDACTOR },
  redacted_line: { required: ['line'], optional: REDACTOR },
  redactor_create: { required: ['extraPatterns'], optional: [] },
  redact_pattern_problem: { required: ['regex'], optional: [] },
  merge_redactions: { required: ['into', 'from'], optional: [] },
}

/** The sections whose results can depend on the secret rule set (secretlint here). */
export const RULE_SET_SECTIONS = new Set(['redact', 'redact_json', 'redacted_line'])

/**
 * Throws unless `section` is one this implementation runs and `raw` holds the
 * keys that section's `input` must hold, and no others.
 */
export function checkInput(section: string, raw: Record<string, unknown>): void {
  const keys = INPUT_KEYS[section]
  if (keys === undefined) {
    throw new Error(`the suite has a section this implementation does not know: ${section}`)
  }
  for (const key of keys.required) {
    if (!(key in raw)) throw new Error(`${section}: input has no ${key}`)
  }
  for (const key of Object.keys(raw)) {
    if (!keys.required.includes(key) && !keys.optional.includes(key)) {
      throw new Error(`${section}: input key ${key} is not one this section takes`)
    }
  }
}

/** What a case gives: its `expect`, or its `error`. */
export type Outcome = { expect: unknown } | { error: { kind: string } }

/** A case error: the kind the suite records. */
class CaseError extends Error {
  readonly kind: string
  constructor(kind: string) {
    super(kind)
    this.kind = kind
  }
}

/** How a run treats the secret rule set. */
export interface RunOptions {
  /** Run the redactor with an empty rule set in place of secretlint. */
  noRuleSet?: boolean
}

const strictModel = defineSessionModel({
  harness: z.enum(['alpha', 'beta']),
  host: z.enum(['tmux', 'wezterm']),
  launchFlags: z.object({ model: z.string().optional(), verbose: z.boolean().optional() }),
})

function model(name: unknown): typeof looseSessionModel {
  if (name === 'loose') return looseSessionModel
  // The strict model's types are narrower; the runner only passes it JSON.
  if (name === 'strict') return strictModel as unknown as typeof looseSessionModel
  throw new Error(`unknown vocabulary ${String(name)}`)
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'observe-conformance-'))
}

function probe(input: Record<string, unknown>): MachineProbe {
  const files = input['files'] as Record<string, string | null>
  const commands = input['commands'] as Record<string, string | null>
  return {
    platform: input['platform'] as string,
    readFile: (path) => files[path] ?? null,
    run: (argv) => commands[argv.join(' ')] ?? null,
    hostname: () => input['hostname'] as string,
  }
}

function redactorOptions(input: Record<string, unknown>, opts: RunOptions): RedactorOptions {
  const lint = input['lint']
  const options: RedactorOptions = {
    env: (input['env'] as Record<string, string> | undefined) ?? {},
    envNames: (input['envNames'] as string[] | undefined) ?? [],
    extraPatterns: (input['extraPatterns'] as { id: string; regex: string }[] | undefined) ?? [],
  }
  if (lint === 'throw') {
    options.lint = async () => {
      throw new Error('the rule set failed')
    }
  } else if (Array.isArray(lint)) {
    options.lint = async () => lint as RedactionRange[]
  } else if (lint === null || opts.noRuleSet === true) {
    options.lint = async () => []
  }
  return options
}

function hookReads(envelope: HookEnvelope, reads: { fn: string; key: string }[]): unknown[] {
  return reads.map(({ fn, key }) => {
    if (fn === 'string') return rawString(envelope, key) ?? null
    if (fn === 'number') return rawNumber(envelope, key) ?? null
    const value = rawValue(envelope, key)
    return value === undefined ? { present: false } : { present: true, value }
  })
}

/** A `CommandResult` from a case's `{exitCode, stdout, neverExited}`. */
function commandResult(raw: Record<string, unknown> | undefined): CommandResult {
  if (raw === undefined) return { exitCode: 1, stdout: '', stderr: '' }
  if (raw['neverExited'] === true) {
    return {
      exitCode: 1,
      stdout: (raw['stdout'] as string | undefined) ?? '',
      stderr: '',
      neverExited: true,
      reason: 'timeout',
    }
  }
  return { exitCode: raw['exitCode'] as number, stdout: raw['stdout'] as string, stderr: '' }
}

/** Ports that answer from a case's `states` and `nows` and record what is emitted. */
function lifecyclePorts(input: Record<string, unknown>): {
  ports: LifecyclePorts<string>
  emitted: unknown[]
  onEnd: unknown[]
} {
  const states = input['states'] as (SessionRunState | null)[]
  const nows = input['nows'] as string[]
  const emitted: unknown[] = []
  const onEnd: unknown[] = []
  let s = 0
  let n = 0
  const ports: LifecyclePorts<string> = {
    emit: (event: LifecycleEvent<string>, ts?: string) => {
      emitted.push(ts === undefined ? { event } : { event, ts })
    },
    state: () => (states.length === 0 ? null : states[Math.min(s++, states.length - 1)]!),
    now: () => nows[Math.min(n++, nows.length - 1)]!,
    onEnd: (outcome, at) => {
      onEnd.push({ outcome, at })
    },
  }
  return { ports, emitted, onEnd }
}

async function value(
  section: string,
  input: Record<string, unknown>,
  opts: RunOptions,
): Promise<unknown> {
  switch (section) {
    case 'envelope_parse': {
      const parsed = LogEnvelopeSchema.safeParse(input['line'])
      if (!parsed.success) throw new CaseError('invalid_envelope')
      return { envelope: parsed.data, json: JSON.stringify(parsed.data) }
    }
    case 'envelope_line': {
      const envelope = LogEnvelopeSchema.parse({
        v: 1,
        ts: input['ts'],
        kind: input['kind'],
        writer: input['writer'],
        ...(input['correlation'] as object),
        source: input['source'] as LogSource,
      })
      return { json: JSON.stringify({ ...envelope, ...(input['fields'] as object) }) }
    }
    case 'correlation_from_env':
      return correlationFromEnv(input['env'] as Record<string, string>)
    case 'author_from_env':
      return { author: authorFromEnv(input['env'] as Record<string, string>) ?? null }
    case 'read_tag':
      return {
        value: readTag(input['env'] as Record<string, string>, input['name'] as string) ?? null,
      }
    case 'session_env': {
      const env = sessionEnv(input as Parameters<typeof sessionEnv>[0])
      return { env: Object.entries(env).map(([k, v]) => [k, v ?? null]) }
    }
    case 'sortable_id': {
      const prefix = input['prefix'] as string
      const id = newSortableId(prefix, input['now'] as number)
      return {
        head: id.slice(0, prefix.length + 10),
        length: id.length,
        randomIsBase32: /^[0-9A-HJKMNP-TV-Z]{16}$/.test(id.slice(-16)),
      }
    }
    case 'machine_id_derive':
      return { id: deriveMachineId(probe(input)) }
    case 'machine_id_cache_path': {
      const home = input['home'] as string | null
      const path = machineIdCachePath(input['env'] as Record<string, string>, () => {
        if (home === null) throw new Error('no home')
        return home
      })
      return { path }
    }
    case 'machine_id_resolve': {
      const dir = tempDir()
      try {
        const path = join(dir, 'cache', 'machine-id')
        const before = input['cacheBefore'] as string | null
        if (before !== null) {
          mkdirSync(dirname(path), { recursive: true })
          writeFileSync(path, before)
        }
        const id = resolveMachineId(probe(input), input['cache'] === true ? path : null)
        return { id, cacheAfter: existsSync(path) ? readFileSync(path, 'utf8') : null }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    case 'resolve_originator':
      return resolveOriginator(
        '/work',
        {
          gitUserName: () => input['gitUserName'] as string | null,
          osUser: () => input['osUser'] as string | null,
          hostname: () => input['hostname'] as string,
          tz: () => input['tz'] as string,
        },
        input['identity'] as boolean,
      )
    case 'jsonl_append': {
      const dir = tempDir()
      try {
        const path = join(dir, 'sub', 'log.jsonl')
        const before = input['before'] as string | null
        if (before !== null) {
          mkdirSync(dirname(path), { recursive: true })
          writeFileSync(path, before)
        }
        const sync = input['sync'] as boolean | undefined
        for (const v of input['values'] as unknown[]) {
          appendJsonl(path, v, sync === undefined ? {} : { sync })
        }
        return { after: readFileSync(path, 'utf8') }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    case 'jsonl_parse':
      return { values: parseJsonl(input['text'] as string) }
    case 'jsonl_read_from': {
      const dir = tempDir()
      try {
        const path = join(dir, 'log.jsonl')
        const text = input['text'] as string | null
        if (text !== null) writeFileSync(path, text)
        return readJsonlFrom(path, input['offset'] as number)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    case 'hook_normalize': {
      const harness = input['harness'] as HookHarness
      const envelope =
        'text' in input
          ? normalizeHookText(harness, input['text'] as string)
          : normalizeHook(harness, input['payload'])
      const reads = (input['reads'] as { fn: string; key: string }[] | undefined) ?? []
      return { envelope, reads: hookReads(envelope, reads) }
    }
    case 'permission_notification':
      return { waits: isPermissionNotification((input['type'] as string | null) ?? undefined) }
    case 'run_state_for_status':
      return { state: runStateForStatus(input['status'] as AgentStatus) }
    case 'legal_transition':
      return {
        legal: isLegalTransition(input['from'] as SessionRunState, input['to'] as SessionRunState),
      }
    case 'reduce_events': {
      const m = model(input['vocabulary'])
      const events = m.parseSessionEvents(input['text'] as string)
      const reduction = m.reduceSessionEvents(events)
      return {
        eventLines: events.map((e) => JSON.stringify(e)),
        record: reduction.record === null ? null : JSON.stringify(reduction.record, null, 2),
        state: reduction.state,
        outcome: reduction.outcome,
        ignored: reduction.ignored.map((i) => ({ index: i.index, reason: i.reason })),
      }
    }
    case 'record_parse': {
      const parsed = model(input['vocabulary']).SessionRecordSchema.safeParse(input['record'])
      if (!parsed.success) throw new CaseError('invalid_record')
      return { record: parsed.data }
    }
    case 'session_dir':
      return sessionDir(model(input['vocabulary']), input['steps'] as Record<string, unknown>[])
    case 'scan_ps':
      return {
        found: parsePsEnvironment(input['withEnv'] as string, input['withoutEnv'] as string),
      }
    case 'scan_darwin': {
      const calls: string[][] = []
      const runner: CommandRunner = {
        run: (argv) => {
          calls.push([...argv])
          return argv.includes('-E')
            ? commandResult(input['first'] as Record<string, unknown>)
            : commandResult(input['second'] as Record<string, unknown> | undefined)
        },
      }
      return { found: scanTaggedProcesses(runner, { platform: 'darwin' }), calls }
    }
    case 'scan_proc': {
      const dir = tempDir()
      try {
        const entries = input['entries'] as Record<string, string | null>
        for (const [name, environ] of Object.entries(entries)) {
          mkdirSync(join(dir, name), { recursive: true })
          if (environ !== null) writeFileSync(join(dir, name, 'environ'), environ)
        }
        const runner: CommandRunner = {
          run: () => {
            throw new Error('the Linux scan runs nothing')
          },
        }
        const found = scanTaggedProcesses(runner, { platform: 'linux', procDir: dir })
        return { found: found === null ? null : [...found].sort((a, b) => a.pid - b.pid) }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    case 'process_scan_supported':
      return { supported: processScanSupported(input['platform'] as NodeJS.Platform) }
    case 'reconcile_decide':
      return decideReconcile(input as unknown as ReconcileEvidence)
    case 'reconcile_run':
      return reconcileRun(input)
    case 'ended_as_lost':
      return {
        lost: endedAsLost({
          state: input['state'] as SessionRunState,
          outcome: input['outcome'] as SessionOutcome | null,
        }),
      }
    case 'lifecycle_end_session': {
      const { ports, emitted } = lifecyclePorts(input)
      endSession(
        ports,
        input['fallback'] as SessionRunState,
        input['at'] as string,
        input['cause'] as string,
      )
      return { emitted }
    }
    case 'lifecycle_headless':
      return headless(input)
    case 'lifecycle_interactive':
      return interactive(input)
    case 'resolve_run': {
      const given: { run?: string; subject?: string } = {}
      if (typeof input['run'] === 'string') given.run = input['run']
      if (typeof input['subject'] === 'string') given.subject = input['subject']
      const ctx = resolveRun(
        given,
        input['fallbackSubject'] as string | null,
        input['env'] as Record<string, string>,
      )
      const minted = given.run === undefined && ctx.minted
      return {
        ...ctx,
        run: minted && /^r-[0-9A-HJKMNP-TV-Z]{26}$/.test(ctx.run) ? '<new run id>' : ctx.run,
      }
    }
    case 'resolve_lineage': {
      const parents = input['parents'] as Record<string, string | null>
      const alive = input['alivePids'] as number[]
      return {
        parent: resolveLineage({
          id: input['id'] as string,
          startedAt: input['startedAt'] as string,
          parentRecord: (s) => (Object.hasOwn(parents, s) ? { endedAt: parents[s]! } : null),
          pidAlive: (pid) => alive.includes(pid),
          env: input['env'] as Record<string, string>,
        }),
      }
    }
    case 'redact': {
      const redactor = createRedactor(redactorOptions(input, opts))
      return await redactor.redact(input['text'] as string)
    }
    case 'redact_json': {
      const redactor = createRedactor(redactorOptions(input, opts))
      return await redactor.redactJson(input['value'])
    }
    case 'redacted_line': {
      const redactor = createRedactor(redactorOptions(input, opts))
      const dir = tempDir()
      try {
        const path = join(dir, 'lines.jsonl')
        const redactions = await appendRedactedJsonl(path, input['line'], redactor)
        return { text: readFileSync(path, 'utf8'), redactions }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    case 'redactor_create':
      try {
        createRedactor({
          env: {},
          extraPatterns: input['extraPatterns'] as { id: string; regex: string }[],
        })
        return { created: true }
      } catch {
        throw new CaseError('invalid_pattern')
      }
    case 'redact_pattern_problem': {
      const regex = input['regex'] as string
      const problem = redactPatternProblem(regex)
      if (problem === null) return { problem: null }
      return { problem: problem.includes('catastrophic') ? 'catastrophic' : 'invalid' }
    }
    case 'merge_redactions': {
      const into = { ...(input['into'] as Redactions) }
      mergeRedactions(into, input['from'] as Redactions)
      return { result: into }
    }
    default:
      throw new Error(`unknown section ${section}`)
  }
}

function sessionDir(m: typeof looseSessionModel, steps: Record<string, unknown>[]): unknown {
  const dir = tempDir()
  try {
    const results: unknown[] = []
    for (const step of steps) {
      if ('event' in step) {
        try {
          const event = step['event'] as Parameters<typeof m.recordSessionEventAppliedIn>[1]
          const applied = m.recordSessionEventAppliedIn(dir, event, step['ts'] as string)
          const recordPath = join(dir, 'record.json')
          results.push({
            applied: applied === null ? null : applied.applied,
            recordJson: existsSync(recordPath) ? readFileSync(recordPath, 'utf8') : null,
          })
        } catch (err) {
          if (!(err instanceof z.ZodError)) throw err
          results.push({ error: 'invalid_event' })
        }
      } else if ('write' in step) {
        writeFileSync(join(dir, step['write'] as string), step['text'] as string)
        results.push({})
      } else if ('append' in step) {
        appendFileSync(join(dir, step['append'] as string), step['text'] as string)
        results.push({})
      } else if ('read' in step) {
        results.push({ record: m.readSessionRecordIn(dir) })
      } else if ('tail' in step) {
        const tail = m.tailSessionEvents(dir, step['tail'] as number)
        results.push({ events: tail.events.map((e) => JSON.stringify(e)), offset: tail.offset })
      } else {
        throw new Error(`unknown step ${JSON.stringify(step)}`)
      }
    }
    const eventsPath = join(dir, 'events.jsonl')
    return {
      steps: results,
      eventsText: existsSync(eventsPath) ? readFileSync(eventsPath, 'utf8') : null,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function reconcileRun(input: Record<string, unknown>): Promise<unknown> {
  const records = input['records'] as ReconcilableRecord[]
  const hostOpen = (input['hostOpen'] as Record<string, boolean | null | 'throw'>) ?? {}
  const lastEvidence = (input['lastEvidence'] as Record<string, number>) ?? {}
  const reread = (input['reread'] as Record<string, ReconcilableRecord | null>) ?? {}
  const endThrows = (input['endThrows'] as string[]) ?? []
  const hasAdapter = (input['hasAdapter'] as string[]) ?? []
  const hasDigest = (input['hasDigest'] as string[]) ?? []
  const digest = (input['digest'] as Record<string, BackfillStatus>) ?? {}
  const live = input['live'] as string[] | null
  const ended: unknown[] = []
  try {
    const report = await reconcileSessions({
      records,
      now: new Date(input['nowMs'] as number),
      graceMs: input['graceMs'] as number,
      dryRun: input['dryRun'] as boolean,
      machine: input['machine'] as string,
      backfill: input['backfill'] as boolean,
      liveIds: () => (live === null ? null : new Set(live)),
      hostOpen: (r) => {
        const answer = hostOpen[r.id] ?? null
        if (answer === 'throw') throw new Error('the host probe failed')
        return answer
      },
      lastEvidence: (r) => lastEvidence[r.id] ?? 0,
      reread: (id) =>
        Object.hasOwn(reread, id) ? reread[id]! : (records.find((r) => r.id === id) ?? null),
      end: (r, ts, cause) => {
        if (endThrows.includes(r.id)) throw new Error('the end could not be written')
        ended.push({ id: r.id, ts, cause })
      },
      hasAdapter: (harness) => hasAdapter.includes(harness),
      hasDigest: (r) => hasDigest.includes(r.id),
      digest: async (r) => digest[r.id] ?? 'done',
    })
    return { report, ended }
  } catch {
    throw new CaseError('end_failed')
  }
}

async function headless(input: Record<string, unknown>): Promise<unknown> {
  const { ports, emitted, onEnd } = lifecyclePorts(input)
  const spawn = input['spawn'] as { pid: number | null; result: unknown }
  const afterExit = input['afterExit'] as 'ok' | 'throw'
  let returned: unknown
  try {
    const result = await runHeadlessSession(
      ports,
      async (onSpawn) => {
        if (spawn.pid !== null) onSpawn(spawn.pid)
        if (spawn.result === null) throw new Error('spawn')
        return spawn.result as { exitCode: number; timedOut?: boolean }
      },
      (_result, endedAt) => {
        emitted.push({ afterExit: endedAt })
        if (afterExit === 'throw') throw new Error('afterExit')
      },
    )
    returned = { result }
  } catch (err) {
    returned = { error: (err as Error).message }
  }
  return { emitted, onEnd, returned }
}

function interactive(input: Record<string, unknown>): unknown {
  const { ports, emitted, onEnd } = lifecyclePorts(input)
  const open = input['open'] as {
    beforeLaunch: boolean
    result: { exitCode: number; harnessSessionId: string | null } | null
  }
  let returned: unknown
  try {
    const result = runInteractiveSession(ports, {
      host: input['host'] as string,
      waits: input['waits'] as boolean,
      presetHarnessSessionId: input['preset'] as string | null,
      beforeLaunch: () => {
        emitted.push({ marker: 'beforeLaunch' })
      },
      open: (beforeLaunch) => {
        if (open.beforeLaunch) beforeLaunch()
        if (open.result === null) throw new Error('open')
        return open.result
      },
      afterAttach: (opened) => {
        emitted.push({ marker: 'afterAttach', opened })
      },
    })
    returned = { result }
  } catch (err) {
    returned = { error: (err as Error).message }
  }
  return { emitted, onEnd, returned }
}

/** Runs one case's input through this package. */
export async function run(
  section: string,
  input: Record<string, unknown>,
  opts: RunOptions = {},
): Promise<Outcome> {
  checkInput(section, input)
  try {
    return { expect: await value(section, input, opts) }
  } catch (err) {
    if (err instanceof CaseError) return { error: { kind: err.kind } }
    throw err
  }
}
