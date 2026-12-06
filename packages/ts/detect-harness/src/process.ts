/**
 * `harnessOfCommand(argv)`: which harness a running process is, from its
 * command line. The signs are {@link LOCATIONS}'s `process`: the name the
 * process runs under, a marker for a name another program could carry, and the
 * first arguments of helper processes that share the name.
 *
 * It answers for the process itself, not for what started it: a shell that
 * runs a harness is not that harness. A harness started through an interpreter
 * that keeps its own name (`node /path/to/cli.js`) is not recognised.
 *
 * Runtime-agnostic: pure.
 */

import { BUILTIN_HARNESSES, type BuiltinHarnessId } from './harnesses.ts'
import { LOCATIONS } from './locations.ts'

/** The last part of a path written with `/` or `\\`, without a Windows `.exe` or `.cmd`. */
function commandName(first: string): string {
  const name = first.slice(Math.max(first.lastIndexOf('/'), first.lastIndexOf('\\')) + 1)
  return name.replace(/\.(exe|cmd)$/i, '')
}

/**
 * The harness whose session the process with this command line is, or `null`.
 * `argv[0]` is the program as the process table shows it, with or without its
 * folder. A helper process that carries a harness's name, such as
 * `codex app-server`, is `null`.
 *
 * @example
 * ```ts
 * harnessOfCommand(['/home/me/.local/bin/claude', '--resume', id]) // 'claude'
 * harnessOfCommand(['codex', 'app-server', '--listen', 'unix://']) // null
 * ```
 *
 * @experimental the signs were seen on macOS only.
 */
export function harnessOfCommand(argv: readonly string[]): BuiltinHarnessId | null {
  const first = argv[0]
  if (first === undefined || first === '') return null
  const name = commandName(first)
  for (const harness of BUILTIN_HARNESSES) {
    const signs = LOCATIONS[harness].process
    if (signs === null || !signs.names.includes(name)) continue
    const { marker, helperArgs } = signs
    if (marker !== undefined && !argv.some((arg) => arg.includes(marker))) continue
    if (helperArgs !== undefined && argv[1] !== undefined && helperArgs.includes(argv[1])) continue
    return harness
  }
  return null
}

/**
 * Every name a harness process runs under: a quick filter before {@link harnessOfCommand}.
 *
 * @experimental the signs were seen on macOS only.
 */
export const HARNESS_PROCESS_NAMES: readonly string[] = BUILTIN_HARNESSES.flatMap(
  (harness) => LOCATIONS[harness].process?.names ?? [],
)
