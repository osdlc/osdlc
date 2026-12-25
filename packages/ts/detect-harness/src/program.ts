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

/** The answers so far, by file, size and time of change, so an updated program is asked again. */
const answers = new Map<string, BuiltinHarnessId | null>()

/** The answer known without running the program, or the key to keep one under. */
function known(path: string): { answer: BuiltinHarnessId | null } | { key: string } {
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
  return kept === undefined ? { key } : { answer: kept }
}

/** Reads the help, and keeps the answer. A program that failed or was stopped gave none. */
function read(key: string, res: CommandResult): BuiltinHarnessId | null {
  if (!ran(res)) return null
  const says = BUILTIN_HARNESSES.filter((harness) => {
    const words = HELP_SAYS[harness]
    return words !== undefined && res.stdout.includes(words)
  })
  const answer = says.length === 1 ? says[0]! : null
  answers.set(key, answer)
  return answer
}

const runOptions = (timeoutMs = DEFAULT_TIMEOUT_MS) => ({ cwd: tmpdir(), timeoutMs })

/**
 * The harness the program at `path` is, or `null` when neither its install folder nor its help
 * says. `path` is absolute; any other is `null`. Tells Cursor's CLI from Grok Build.
 *
 * **It runs the program**, as `<path> --help`, unless the folder already answers. Do not call it
 * on a program you would not run. The answer is kept for this process until the file changes.
 * Never throws.
 *
 * @experimental Cursor's help text is the one the harness reference corpus records; its CLI was
 * not run here.
 */
export function harnessOfProgram(
  path: string,
  opts: HarnessOfProgramOptions = {},
): BuiltinHarnessId | null {
  const at = known(path)
  if ('answer' in at) return at.answer
  try {
    return read(
      at.key,
      resolveRunner(path, opts.runner).run(['--help'], runOptions(opts.timeoutMs)),
    )
  } catch {
    return null
  }
}

/**
 * {@link harnessOfProgram} without blocking the event loop while the program runs. Never rejects.
 *
 * @experimental Cursor's help text is the one the harness reference corpus records; its CLI was
 * not run here.
 */
export async function harnessOfProgramAsync(
  path: string,
  opts: AsyncHarnessOfProgramOptions = {},
): Promise<BuiltinHarnessId | null> {
  const at = known(path)
  if ('answer' in at) return at.answer
  const { signal } = opts
  if (signal?.aborted === true) return null
  try {
    const runner = resolveRunnerAsync(path, opts.runner)
    const res = await runner.run(['--help'], { ...runOptions(opts.timeoutMs), signal })
    return signal?.aborted ? null : read(at.key, res)
  } catch {
    return null
  }
}
