import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AgentAdapter, ParsedOutput, RawProcessOutput } from './adapters/types.js'
import type { Conversation } from './conversation.js'
import { buildChildEnv, missingPathReason } from './env.js'
import type { FailureCause } from './failure.js'
import { heldLock } from './locked.js'
import { TMP_TOKEN, type PlannedCall } from './plan.js'
import { applyProjectFile } from './project-files.js'
import { spawnCollect } from './spawn.js'
import type { AgentCallSpec } from './spec.js'

/**
 * Why a run failed, on `AgentResult.error`. `callAgent` returns it instead of
 * throwing.
 *
 * `reason` is open: a later minor release may add reasons. Handle the ones you
 * know and keep a default branch for the rest.
 */
export interface CallError {
  /**
   * - `spawn-failed` — the process never started (binary missing, empty argv, a
   *   NUL byte in an argument, no `PATH` in a trimmed environment, a project file
   *   the call edits held by another run or not editable, or the host stopping
   *   after a forwarded signal).
   * - `timeout` — `timeoutMs` elapsed or the caller aborted.
   * - `nonzero-exit` — the process exited with a nonzero code, or ended on a
   *   signal the runner did not send (such as an out-of-memory kill). For a
   *   signal, `detail` names it.
   * - `agent-error` — the process exited 0 but the agent reported failure, or
   *   the adapter's parser threw on the output.
   * - `output-limit` — stdout or stderr passed `maxOutputBytes`, and the run
   *   was stopped. `detail` names the stream.
   */
  reason: 'spawn-failed' | 'timeout' | 'nonzero-exit' | 'agent-error' | 'output-limit'
  /** A human-readable explanation, taken from the agent's output where there is one. */
  detail: string
  /**
   * Why the provider refused the run, when the adapter can tell from the
   * output: authentication, a rate limit (with its reset time) or exhausted
   * credit. `reason` says how the run ended, `cause` says why. Absent when the
   * adapter has no `classifyFailure`, the output names no such cause, or the
   * run ended by `spawn-failed`, `timeout` or `output-limit`.
   */
  cause?: FailureCause | undefined
}

/** Everything a run produced: normalized fields plus the untouched raw output. */
export interface AgentResult extends ParsedOutput {
  ok: boolean
  exitCode: number | null
  durationMs: number
  error?: CallError | undefined
  /** The plan that ran: argv, env additions, notes and spec. Temp-file paths still read `TMP_TOKEN`. */
  planned: PlannedCall
  /** Raw process output, always preserved. */
  raw: RawProcessOutput
  /** Normalized transcript, when `captureConversation` was requested. */
  conversation?: Conversation | undefined
}

/** Per-run options for `callAgent`, separate from the spec. */
export interface CallOptions {
  /** Also convert the transcript into the normalized conversation model. */
  captureConversation?: boolean | undefined
  /** Abort the run early: kills the child, or skips the spawn if already aborted. */
  signal?: AbortSignal | undefined
  /**
   * Called with the agent's output as it arrives, for a host that shows
   * progress while it waits. Each chunk is decoded UTF-8 text, whole
   * characters only, tagged with its stream; the chunks of one stream join to
   * exactly what `raw` collects. Output is still collected and parsed as
   * usual. Nothing is delivered past `maxOutputBytes`. The callback runs
   * synchronously on the data event, so keep it quick. If it throws, or
   * returns a promise that rejects, the error is swallowed, the callback is
   * not called again for this run, and the run carries on. A returned promise
   * is not awaited.
   */
  onOutput?: ((chunk: string, stream: 'stdout' | 'stderr') => void) | undefined
  /**
   * Called once, right after the process starts, with its pid and its argv
   * (temp-file paths filled in, the binary as named, before the PATH lookup),
   * for a host that tracks running calls. It is not called when nothing starts (an already-aborted
   * signal, a missing binary). A throw, or a returned promise that rejects, is
   * swallowed and the run carries on. A returned promise is not awaited. There
   * is no exit callback: the call settling is the exit.
   */
  onSpawn?: ((info: { pid: number; argv: readonly string[] }) => void) | undefined
}

/**
 * Plan a call without running it: the exact argv, stdin, env, temp files,
 * and capability notes the adapter would use. It has no side effects.
 *
 * @throws Whatever the adapter's `plan` throws. See `templateAdapter`'s
 * `@throws`. `customAdapter` passes on whatever its `args` function throws.
 * @throws {Error} When `spec.permissions.locked` is set and the adapter cannot
 * hold to it, or another field of the spec would loosen it.
 */
export function planCall(adapter: AgentAdapter, spec: AgentCallSpec): PlannedCall {
  return heldLock(adapter.plan(spec), spec)
}

/**
 * Translate the spec through the adapter, run the CLI and normalize the
 * result. Does not throw when the agent fails: a failed run returns
 * `ok: false` with an `error`.
 *
 * Runs the child in its own process group and kills the group on timeout or
 * abort, so it needs POSIX process groups (Linux, macOS). The child inherits
 * the parent's environment plus `spec.env`, unless `spec.inheritEnv` or
 * `spec.unsetEnv` trims it.
 *
 * Because the agent has its own process group, a terminal Ctrl+C or a kill of
 * the host does not reach it, and it keeps running. The group is registered
 * with `@osdlc/command-seam`, so a host that calls
 * `installGroupSignalForwarding()` once gets the fix: SIGINT, SIGTERM or SIGHUP
 * to the host then kills the agent's group, and the host exits `128 + signal`.
 * Once that signal has been forwarded the host is stopping, and a new call
 * starts no agent: it resolves `ok: false` with reason `spawn-failed` and the
 * refusal as `detail`. A host without forwarding must instead pass a `signal`
 * and abort it from its own SIGINT, SIGTERM and SIGHUP handlers. Both work together. The
 * runner installs no signal handlers of its own.
 *
 * @throws The returned promise rejects, rather than resolving `ok: false`,
 * with a `RangeError` when `spec.maxOutputBytes` is `0`, negative or `NaN`,
 * and a `TypeError` when it is not a number (a fraction rounds up). It also
 * rejects when planning throws (see {@link planCall}), when a
 * `TempFile.name` is not a plain file name (empty, or holding `/`, `\` or
 * `..`), or when the per-call temp directory cannot be created or written. A
 * directory that was made is removed. A parser that throws on the output does
 * not reject: the result is `ok: false` with reason `agent-error`.
 */
export async function callAgent(
  adapter: AgentAdapter,
  spec: AgentCallSpec,
  options: CallOptions = {},
): Promise<AgentResult> {
  const maxOutputBytes = outputCap(spec.maxOutputBytes)
  const planned = planCall(adapter, spec)
  const raw = await execute(planned, spec, maxOutputBytes, options)
  return assembleResult(adapter, planned, raw, {
    timeoutMs: spec.timeoutMs,
    maxOutputBytes,
    captureConversation: options.captureConversation === true,
  })
}

/**
 * Turns a finished run into the result: picks the error, parses the output,
 * classifies the cause and converts the conversation. Pure, apart from what
 * the adapter does.
 *
 * @internal Exported for the conformance suite.
 */
export function assembleResult(
  adapter: AgentAdapter,
  planned: PlannedCall,
  raw: RawProcessOutput,
  options: {
    timeoutMs: number | undefined
    maxOutputBytes: number | undefined
    captureConversation: boolean
    /** Passed to `adapter.classifyFailure`; the conformance suite pins `now`. */
    classify?: { now?: Date } | undefined
  },
): AgentResult {
  const { maxOutputBytes } = options

  let error: CallError | undefined
  if (raw.outputLimit !== undefined && !raw.timedOut) {
    error = {
      reason: 'output-limit',
      detail: `${raw.outputLimit} passed maxOutputBytes (${maxOutputBytes} bytes); the run was stopped and its output truncated`,
    }
  } else if (raw.exitCode === null && !raw.timedOut) {
    error =
      raw.signal === undefined
        ? { reason: 'spawn-failed', detail: raw.stderr.trim() }
        : {
            reason: 'nonzero-exit',
            detail: `${planned.argv[0]} was killed by signal ${raw.signal}: ${raw.stderr.trim().slice(0, 500)}`,
          }
  } else if (raw.timedOut) {
    error = {
      reason: 'timeout',
      detail:
        raw.cutShortBy === 'abort'
          ? 'aborted by the caller'
          : `killed after ${options.timeoutMs ?? 0}ms`,
    }
  }

  let parsed: ParsedOutput = { text: raw.stdout.trim() }
  if (error === undefined) {
    try {
      parsed = adapter.parseResult(planned, raw)
    } catch (err) {
      error = {
        reason: 'agent-error',
        detail: `the adapter's parser threw: ${errorMessage(err)}`,
      }
    }
  }

  if (error === undefined && raw.exitCode !== 0) {
    const stderrTail = raw.stderr.trim().slice(0, 500)
    error = {
      reason: 'nonzero-exit',
      detail: [
        parsed.errorDetail,
        stderrTail === ''
          ? `${planned.argv[0]} exited ${raw.exitCode}`
          : `${planned.argv[0]} exited ${raw.exitCode}: ${stderrTail}`,
      ]
        .filter((part) => part !== undefined && part !== '')
        .join('; '),
    }
  } else if (error === undefined && parsed.isError === true) {
    error = {
      reason: 'agent-error',
      detail: parsed.errorDetail ?? 'the agent reported an error',
    }
  }

  if (error !== undefined && (error.reason === 'nonzero-exit' || error.reason === 'agent-error')) {
    try {
      const cause = adapter.classifyFailure?.(raw, options.classify)
      if (cause !== undefined) error.cause = cause
    } catch {
      // classification is best effort and never changes the result
    }
  }

  const result: AgentResult = {
    ...parsed,
    ok: error === undefined,
    exitCode: raw.exitCode,
    durationMs: raw.durationMs,
    error,
    planned,
    raw,
  }
  if (options.captureConversation && adapter.toConversation) {
    try {
      result.conversation = adapter.toConversation(planned, raw)
    } catch (err) {
      result.ok = false
      result.error ??= {
        reason: 'agent-error',
        detail: `the adapter's parser threw: ${errorMessage(err)}`,
      }
    }
  }
  return result
}

/**
 * `maxOutputBytes` as the runner applies it: `undefined` for no cap, else a
 * whole number of bytes, a fraction rounded up. The same rule as
 * `@osdlc/command-seam`.
 */
function outputCap(value: number | undefined): number | undefined {
  if (value === undefined || value === Infinity) return undefined
  if (typeof value !== 'number') {
    throw new TypeError(`maxOutputBytes must be a number, got ${typeof value}`)
  }
  if (!(value > 0)) {
    throw new RangeError(`maxOutputBytes must be a positive number or Infinity, got ${value}`)
  }
  return Math.ceil(value)
}

/** The longest delay `setTimeout` honours. A longer one fires after 1 ms. */
const MAX_TIMER_MS = 2 ** 31 - 1

/**
 * `timeoutMs` as the runner applies it: `undefined` for no timeout (not given,
 * `Infinity`, or not above 0, as before), else whole milliseconds, capped at
 * the longest delay a timer can hold. Without the cap, `Infinity` or a value
 * past 2^31-1 ms would kill the agent at once.
 */
function timeoutCap(value: number | undefined): number | undefined {
  if (value === undefined || value === Infinity || !(value > 0)) return undefined
  return Math.min(Math.ceil(value), MAX_TIMER_MS)
}

function isPlainFileName(name: string): boolean {
  return name !== '' && !name.includes('/') && !name.includes('\\') && !name.includes('..')
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function execute(
  planned: PlannedCall,
  spec: AgentCallSpec,
  maxOutputBytes: number | undefined,
  options: CallOptions,
): Promise<RawProcessOutput> {
  for (const file of planned.tempFiles) {
    if (!isPlainFileName(file.name)) {
      throw new Error(`temp file name ${JSON.stringify(file.name)} is not a plain file name`)
    }
  }
  const restores: Array<() => Promise<void>> = []
  const restoreAll = async (): Promise<void> => {
    for (const restore of restores.splice(0).reverse()) await restore()
  }
  try {
    for (const edit of planned.projectFiles ?? []) {
      restores.push(await applyProjectFile(planned.cwd ?? process.cwd(), edit))
    }
  } catch (err) {
    await restoreAll()
    return { stdout: '', stderr: errorMessage(err), exitCode: null, durationMs: 0, timedOut: false }
  }
  let tempDir: string | undefined
  try {
    if (planned.tempFiles.length > 0) {
      tempDir = await mkdtemp(join(tmpdir(), 'agent-call-'))
    }
    if (tempDir !== undefined) {
      for (const file of planned.tempFiles) {
        await writeFile(join(tempDir, file.name), file.content, 'utf8')
      }
    }
    const dir = tempDir
    // A replacer function, since a `$` in a replacement string is a pattern.
    const resolveTmp = (value: string): string =>
      dir === undefined ? value : value.replaceAll(TMP_TOKEN, () => dir)

    const argv = planned.argv.map(resolveTmp)
    const env = buildChildEnv(process.env, spec, planned.env, resolveTmp)
    const noPath = missingPathReason(argv[0] ?? '', spec, env)
    if (noPath !== undefined) {
      return { stdout: '', stderr: noPath, exitCode: null, durationMs: 0, timedOut: false }
    }

    const startedAt = Date.now()
    const raw = await spawnCollect(argv, {
      stdin: planned.stdin,
      cwd: planned.cwd,
      env,
      timeoutMs: timeoutCap(spec.timeoutMs),
      signal: options.signal,
      maxOutputBytes,
      onOutput: options.onOutput,
      onSpawn: options.onSpawn,
    })
    raw.durationMs = Date.now() - startedAt

    if (tempDir !== undefined) {
      const files: Record<string, string> = {}
      for (const file of planned.tempFiles) {
        if (file.readBack !== true) continue
        try {
          files[file.name] = await readFile(join(tempDir, file.name), 'utf8')
        } catch {
          // The CLI may not have written it, for example when it failed early.
        }
      }
      if (Object.keys(files).length > 0) raw.files = files
    }
    return raw
  } finally {
    try {
      if (tempDir !== undefined) {
        await rm(tempDir, { recursive: true, force: true })
      }
    } finally {
      await restoreAll()
    }
  }
}
