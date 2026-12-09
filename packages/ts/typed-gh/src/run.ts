/**
 * `runVerb` and `runVerbAsync` run one call through a runner the caller
 * owns, with everything it asks for applied: a {@link GhVerb}, or each step
 * of a {@link GhSteps}.
 *
 * A verb carries more than `argv`: `input` (a payload on stdin), `env` (the
 * target host as `GH_HOST`), and `checked` (whether a non-zero exit throws).
 * `verb.parse(await runner.run(verb.argv))` drops the first two with no
 * error, so a query goes to github.com and a review is never sent. These two
 * functions apply all of it. `Gh` and `AsyncGh` call them too.
 */

import {
  CommandFailed,
  type AsyncCommandRunner,
  type AsyncCommandRunOptions,
  type CommandRunner,
  type CommandRunOptions,
} from '@osdlc/command-seam'

import { ghFailureError, runCheckedGh, runCheckedGhAsync, settle } from './doors.ts'
import { isSteps, NO_COLOUR_ENV, type GhCall, type GhVerb } from './verbs.ts'

/** The verb's `env` over {@link NO_COLOUR_ENV}, or the verb's `env` alone when `leaveColour` is set. */
function verbEnv(verb: GhVerb<unknown>): Record<string, string | undefined> | undefined {
  if (verb.leaveColour === true) return verb.env
  return { ...NO_COLOUR_ENV, ...verb.env }
}

/** What a verb run is given besides the verb: the directory and the cap on the call. */
export interface RunVerbOptions {
  cwd: string
  /** Hard cap on the call, as in command-seam. */
  timeoutMs?: number | undefined
}

/** {@link RunVerbOptions} for {@link runVerbAsync}, with the abort signal. */
export interface RunVerbAsyncOptions extends RunVerbOptions {
  /** Aborts the call. The runner stops the child process. */
  signal?: AbortSignal | undefined
}

/**
 * Run `call` through `runner` and return its parsed value. It applies the
 * verb's `input`, `env` and `checked`, and the `timeoutMs` option. A failed
 * `gh` throws a `FailureError` carrying the classified `GhFailure`. Output
 * that cannot be read throws one of kind `unreadable`. A query for one thing
 * returns `null` when GitHub says there is no such thing.
 *
 * A {@link GhSteps} runs each of its verbs this way, in turn, and returns
 * what its steps return. The first failed run throws, and no later step
 * runs. `timeoutMs` caps each run, not the whole call.
 *
 * A plain `(binary, argv, opts) => result` function is not a runner. Wrap it
 * as `{ run: (argv, opts) => fn('gh', argv, opts) }`.
 */
export function runVerb<T>(call: GhCall<T>, runner: CommandRunner, opts: RunVerbOptions): T {
  if (!isSteps(call)) return runOne(call, runner, opts)
  const steps = call.steps()
  let step = steps.next()
  while (step.done !== true) step = steps.next(runOne(step.value, runner, opts))
  return step.value
}

function runOne<T>(verb: GhVerb<T>, runner: CommandRunner, opts: RunVerbOptions): T {
  const run: CommandRunOptions = { cwd: opts.cwd }
  if (verb.input !== undefined) run.input = verb.input
  const env = verbEnv(verb)
  if (env !== undefined) run.env = env
  if (opts.timeoutMs !== undefined) run.timeoutMs = opts.timeoutMs
  const result = verb.checked ? runCheckedGh(runner, verb.argv, run) : runner.run(verb.argv, run)
  return settle(verb, result, runner.binary)
}

/**
 * {@link runVerb} for an `AsyncCommandRunner`. It rejects where `runVerb`
 * throws. An aborted `signal` stops the run in progress. A step of a
 * {@link GhSteps} whose signal is already aborted rejects with the `aborted`
 * failure without reaching the runner, so no later step runs. A single verb
 * goes to the runner, which reports the abort, so a probe such as `api`
 * still answers with it rather than rejecting.
 */
export async function runVerbAsync<T>(
  call: GhCall<T>,
  runner: AsyncCommandRunner,
  opts: RunVerbAsyncOptions,
): Promise<T> {
  if (!isSteps(call)) return runOneAsync(call, runner, opts)
  const steps = call.steps()
  let step = steps.next()
  while (step.done !== true) {
    // Otherwise only a runner that honours the signal stops the step, which
    // may be a write: the one after a read the abort landed behind.
    if (opts.signal?.aborted === true) throw abortedBefore(step.value, runner)
    step = steps.next(await runOneAsync(step.value, runner, opts))
  }
  return step.value
}

/** The classified `aborted` failure for a step the signal stopped before it started. */
function abortedBefore(verb: GhVerb<unknown>, runner: AsyncCommandRunner): unknown {
  const result = {
    exitCode: 1,
    stdout: '',
    stderr: '',
    neverExited: true,
    reason: 'abort' as const,
    error: 'The operation was aborted',
  }
  return ghFailureError(new CommandFailed(verb.argv, result, runner.binary))
}

async function runOneAsync<T>(
  verb: GhVerb<T>,
  runner: AsyncCommandRunner,
  opts: RunVerbAsyncOptions,
): Promise<T> {
  const run: AsyncCommandRunOptions = { cwd: opts.cwd }
  if (verb.input !== undefined) run.input = verb.input
  const env = verbEnv(verb)
  if (env !== undefined) run.env = env
  if (opts.timeoutMs !== undefined) run.timeoutMs = opts.timeoutMs
  if (opts.signal !== undefined) run.signal = opts.signal
  const result = verb.checked
    ? await runCheckedGhAsync(runner, verb.argv, run)
    : await runner.run(verb.argv, run)
  return settle(verb, result, runner.binary)
}
