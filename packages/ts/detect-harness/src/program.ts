/**
 * `harnessOfProgram(path)`: which harness the program at a path is, by its install folder, else
 * by what it says of itself. For a command name that more than one harness is installed under:
 * `agent` is Cursor's CLI on one machine and Grok Build on another.
 *
 * It RUNS the program, as `<path> --help`, so a caller chooses to call it: nothing else in this
 * package does, `detect()` with `allowExec` aside (D-02).
 */

import { realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute } from 'node:path'

import {
  ran,
  resolveRunner,
  resolveRunnerAsync,
  type AsyncCommandRunner,
  type CommandResult,
  type CommandRunner,
} from '@osdlc/command-seam'

import { BUILTIN_HARNESSES, type BuiltinHarnessId } from './harnesses.ts'
import { LOCATIONS } from './locations.ts'

/**
 * What a harness's `--help` says that no other's does. `--version` does not tell: Grok Build and
 * an older, unrelated Grok CLI both print `grok 1.…`.
 */
const HELP_SAYS: Partial<Record<BuiltinHarnessId, string>> = {
  cursor: 'Cursor Agent',
  grok: 'Grok Build',
}

const DEFAULT_TIMEOUT_MS = 3_000
/** Help is far shorter. A program that writes without end is stopped here. */
const MAX_HELP_BYTES = 1 << 20
/** How long a program that failed or took too long is not run again: the machine may be busy. */
const RETRY_AFTER_MS = 60_000

/**
 * Options for {@link harnessOfProgram}.
 *
 * @experimental
 */
export interface HarnessOfProgramOptions {
  /** How long the program may take to print its help. Default 3 seconds. */
  timeoutMs?: number | undefined
  /** Runs the program. For tests. */
  runner?: CommandRunner | undefined
}

/**
 * Options for {@link harnessOfProgramAsync}.
 *
 * @experimental
 */
export interface AsyncHarnessOfProgramOptions {
  /** How long the program may take to print its help. Default 3 seconds. */
  timeoutMs?: number | undefined
  /** Runs the program. For tests. */
  runner?: AsyncCommandRunner | undefined
  /** Stops the program. The answer is then `null`, and is not kept. */
  signal?: AbortSignal | undefined
}

/**
 * The answers so far, by file, size and time of change, so an updated program is asked again.
 * A program that failed or took too long is asked again after `until` (`performance.now()`), and
 * before that when it is given longer than `within`, the time it ran out of.
 */
const answers = new Map<
  string,
  { harness: BuiltinHarnessId | null; until?: number; within?: number }
>()

/** The answer known without running the program, or the key to keep one under. */
function known(
  path: string,
  timeoutMs: number,
): { answer: BuiltinHarnessId | null } | { key: string } {
  if (!isAbsolute(path)) return { answer: null }
  let key: string
  try {
    const file = realpathSync(path)
    const slashed = file.replaceAll('\\', '/')
    for (const harness of BUILTIN_HARNESSES) {
      const marker = LOCATIONS[harness].process?.marker
      if (marker !== undefined && slashed.includes(marker)) return { answer: harness }
    }
    const { mtimeMs, size } = statSync(file)
    key = [file, mtimeMs, size].join('\0')
  } catch {
    return { answer: null }
  }
  const kept = answers.get(key)
  const again =
    kept === undefined ||
    (kept.until !== undefined && kept.until <= performance.now()) ||
    (kept.within !== undefined && kept.within < timeoutMs)
  return again ? { key } : { answer: kept.harness }
}

/**
 * Reads the help, and keeps the answer. A program that failed or took too long gave none, and
 * that is kept for a while: else every call would run it again, and wait for it. One that wrote
 * without end would do so again, so that is kept like an answer. One that did not start, or was
 * stopped from outside, did not have its say, so nothing is kept.
 */
function read(key: string, res: CommandResult, timeoutMs: number): BuiltinHarnessId | null {
  if (res.neverExited === true && res.reason !== 'timeout' && res.reason !== 'output') return null
  const says = BUILTIN_HARNESSES.filter((harness) => {
    const words = HELP_SAYS[harness]
    return words !== undefined && res.stdout.includes(words)
  })
  const harness = ran(res) && says.length === 1 ? says[0]! : null
  const failed = !ran(res) && res.reason !== 'output'
  // A call that ran at the same time may have had its answer: a failure does not replace it.
  const kept = answers.get(key)
  if (failed && kept !== undefined && kept.until === undefined) return kept.harness
  answers.set(key, {
    harness,
    ...(failed ? { until: performance.now() + RETRY_AFTER_MS } : {}),
    ...(res.reason === 'timeout' ? { within: timeoutMs } : {}),
  })
  return harness
}

const runOptions = (timeoutMs: number) => ({
  cwd: tmpdir(),
  timeoutMs,
  maxOutputBytes: MAX_HELP_BYTES,
})

/**
 * The harness the program at `path` is, or `null` when neither its install folder nor its help
 * says. `path` is absolute; any other is `null`. Tells Cursor's CLI from Grok Build.
 *
 * **It runs the program**, as `<path> --help`, unless the folder already answers. Do not call it
 * on a program you would not run. The answer is kept for this process until the file changes. A
 * program that failed or took too long is `null`, and is not run again for a minute. Never throws.
 *
 * A program that takes too long is stopped, but not what it started itself:
 * {@link harnessOfProgramAsync} stops that too.
 *
 * @experimental Cursor's help text is the one the harness reference corpus records; its CLI was
 * not run here.
 */
export function harnessOfProgram(
  path: string,
  opts: HarnessOfProgramOptions = {},
): BuiltinHarnessId | null {
  const { timeoutMs = DEFAULT_TIMEOUT_MS } = opts
  const at = known(path, timeoutMs)
  if ('answer' in at) return at.answer
  try {
    return read(
      at.key,
      resolveRunner(path, opts.runner).run(['--help'], runOptions(timeoutMs)),
      timeoutMs,
    )
  } catch {
    return null
  }
}

/**
 * {@link harnessOfProgram} without blocking the event loop while the program runs. Never rejects.
 * A program that takes too long is stopped with everything it started. A process it leaves
 * holding its output is stopped too on macOS and Linux, also when the program ended in time.
 *
 * @experimental Cursor's help text is the one the harness reference corpus records; its CLI was
 * not run here.
 */
export async function harnessOfProgramAsync(
  path: string,
  opts: AsyncHarnessOfProgramOptions = {},
): Promise<BuiltinHarnessId | null> {
  const { signal, timeoutMs = DEFAULT_TIMEOUT_MS } = opts
  const at = known(path, timeoutMs)
  if ('answer' in at) return at.answer
  if (signal?.aborted === true) return null
  try {
    const runner = resolveRunnerAsync(path, opts.runner)
    const res = await runner.run(['--help'], {
      ...runOptions(timeoutMs),
      signal,
      killTree: true,
    })
    return signal?.aborted ? null : read(at.key, res, timeoutMs)
  } catch {
    return null
  }
}
