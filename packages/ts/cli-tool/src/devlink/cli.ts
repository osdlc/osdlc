/**
 * `<tool> dev <verb>` for a tool with no CLI framework of its own. The verbs
 * are commands of the package's command model, in `dev-app.ts`; this module
 * loads them only when `dev` is asked for, so that a tool's other runs do not
 * pay for the command model and zod. A tool with its own command registry
 * mounts `ops.ts` directly and never reaches this.
 */

import { EXIT } from '../exit.ts'
import type { CliContext, CliIo } from '../io.ts'
import type { OpOptions } from './ops.ts'
import type { ToolSpec } from './spec.ts'

/**
 * The output interface the dev command writes through: the package's one
 * {@link CliIo}, re-exported here for the devlink entry. It is the stable
 * root interface, so it is not experimental here either.
 */
export type { CliIo }

/**
 * The output interface backed by the real process streams. Kept here rather
 * than taken from `../io.ts`, whose runtime imports the devlink entry avoids.
 * @experimental
 */
export const processIo: CliIo = {
  stdout: (t) => process.stdout.write(t),
  stderr: (t) => process.stderr.write(t),
}

/**
 * Options for running the `dev` command, including the output interface.
 * @experimental
 */
export interface RunOptions extends OpOptions {
  io?: CliIo
  /** Defaults to `process.platform`. On `win32` the command reports itself unavailable. */
  platform?: NodeJS.Platform
  /** What the streams are connected to, for the width of the help. Absent means no terminal. */
  terminal?: CliContext['terminal']
  /** The tool's version, which `<tool> dev --version` and the JSON help print. Default `unknown`. */
  version?: string | undefined
}

/**
 * Run `argv` (the words after `dev`). Resolves to the exit code.
 *
 * `opts.self` is the checkout the running code belongs to. `install` and a
 * bare `link` need it when the cwd is elsewhere.
 * @experimental
 */
export async function runDevCli(
  spec: ToolSpec,
  argv: readonly string[],
  opts: RunOptions = {},
): Promise<number> {
  const io = opts.io ?? processIo
  // The launcher and the shims are POSIX shell scripts.
  if ((opts.platform ?? process.platform) === 'win32') {
    io.stderr(`${spec.name} dev: not available on Windows; the launcher is a POSIX shell script\n`)
    return EXIT.error
  }
  const { devApp } = await import('./dev-app.ts')
  return devApp(spec, opts).run(argv, {
    io,
    cwd: opts.cwd ?? process.cwd(),
    env: opts.env ?? process.env,
    ...(opts.terminal === undefined ? {} : { terminal: opts.terminal }),
  })
}
