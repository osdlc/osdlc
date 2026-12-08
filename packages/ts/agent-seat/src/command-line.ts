/**
 * The command line a host runs for a {@link CommandRequest}: its argv under its env, with the
 * caller's session id. Imports neither zod nor `@osdlc/detect-harness`, so the hosts' argv
 * builders (`hosts/orca-argv.ts`, `hosts/herdr-app-argv.ts`) load without them.
 */

import type { EnvOverrides } from '@osdlc/command-seam'
import { commandString, shellJoin, shellQuote } from '@osdlc/command-seam/quote'

import type { CommandRequest } from './contract.ts'

/**
 * The variable a host sets in the pane to the caller's session id
 * ({@link CommandRequest.sessionId}), so a process in the pane (a hook, a wrapper) can tell
 * which session it belongs to. Set through {@link commandArgv} on POSIX only:
 * on Windows it would force the command through PowerShell (see `withEnv`), so pass it in
 * `env` there. A value the caller sets for this name in `env` wins.
 */
export const SESSION_ID_ENV = 'AGENT_SEAT_SESSION_ID'

/**
 * `argv` carrying `env`, so the vars reach the process whatever terminal runs it.
 * POSIX: prefixed with `env [-u K ...] [K=V ...]`. win32 has no `env`, so the
 * argv becomes a `powershell -Command` that sets (`$env:K='V'`) or clears
 * (`Remove-Item Env:K`) each variable and then runs the original command.
 *
 * Windows limits (not run on Windows): `powershell` is Windows PowerShell 5.1,
 * which passes an argument containing `"` to a native program without escaping
 * it (the program sees it split, or with the quotes gone) and drops an empty
 * argument; and `-Command` turns the program's exit code into 0 or 1. Every
 * word of the command is single-quoted, even one that needs no quoting: Windows
 * PowerShell 5.1 drops a bare `--` (the guard `harnessArgv` puts before the
 * prompt) and splits a bare `-name.value`, which a quoted word avoids.
 *
 * @throws Error if a variable name is not a plain identifier.
 */
export function withEnv(
  argv: string[],
  env: EnvOverrides | undefined,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const entries = Object.entries(env ?? {})
  if (entries.length === 0) return argv
  if (platform === 'win32') {
    for (const [k] of entries) assertEnvName(k)
    const sets = entries.map(([k, v]) =>
      v === undefined
        ? `Remove-Item -ErrorAction SilentlyContinue ${powershellLiteral(`Env:${k}`)}`
        : `$env:${k} = ${powershellLiteral(v)}`,
    )
    return [
      'powershell',
      '-NoProfile',
      '-Command',
      `${sets.join('; ')}; & ${argv.map(powershellLiteral).join(' ')}`,
    ]
  }
  const unset: string[] = []
  const pairs: string[] = []
  for (const [k, v] of entries) {
    assertEnvName(k)
    if (v === undefined) unset.push('-u', k)
    else pairs.push(`${k}=${v}`)
  }
  return ['env', ...unset, ...pairs, ...argv]
}

/**
 * Throws unless `name` is a plain identifier. PowerShell takes the name unquoted, `env`
 * misreads a name holding `=` or starting with `-`, and a shell treats `K=V` as an
 * assignment only when `K` is an identifier.
 */
function assertEnvName(name: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    throw new Error(`invalid environment variable name: ${name}`)
}

/**
 * `argv` as one command line with `env` as a plain POSIX assignment prefix
 * (`K=V cmd`), for typing into an interactive shell. Unlike `env K=V cmd` (see
 * {@link withEnv}) the shell resolves the command itself, so a shell function or alias
 * still runs. It is a string, not an argv: `commandString` quotes a first word that
 * holds `=`, so an argv cannot carry the prefix.
 *
 * On win32 there is no such prefix, so the line is `commandString(withEnv(argv, env, 'win32'))`.
 *
 * @throws RangeError if argv is empty; Error if a value is `undefined` (a prefix cannot
 * unset) or a name is not a plain identifier.
 *
 * @example
 * envPrefixLine(['a', 'x y'], { K: 'v w' }, 'linux') // K='v w' a 'x y'
 */
export function envPrefixLine(
  argv: string[],
  env: EnvOverrides | undefined,
  platform: NodeJS.Platform = process.platform,
): string {
  if (argv.length === 0) throw new RangeError('argv must not be empty')
  if (platform === 'win32') {
    return commandString(withEnv(argv, env, platform), { platform })
  }
  const entries = Object.entries(env ?? {})
  for (const [k, v] of entries) {
    assertEnvName(k)
    if (v === undefined)
      throw new Error(`cannot unset ${k} in an assignment prefix: use withEnv for \`env -u\``)
  }
  const assigns = entries.map(([k, v]) => `${k}=${shellQuote(v!)}`)
  return [...assigns, shellJoin(argv)].join(' ')
}

/**
 * `req.argv` under `req.env`: what a host runs for a {@link CommandRequest}. With a
 * `req.sessionId`, on POSIX, the env also sets {@link SESSION_ID_ENV} to it, unless `req.env`
 * names that variable itself. Windows gets no such variable: one alone would put a command that
 * had no env behind PowerShell (see {@link withEnv}).
 *
 * @throws Error if `req.argv` is empty, even when `req.env` is set.
 */
export function commandArgv(
  req: Pick<CommandRequest, 'argv' | 'env' | 'sessionId'>,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (req.argv.length === 0) throw new Error('empty argv')
  // `req.env` is spread last, so the caller's own value for the name wins.
  return withEnv(req.argv, { ...sessionEnv(req, platform), ...req.env }, platform)
}

/** The variable that tells a session its id ({@link SESSION_ID_ENV}); none on Windows or without an id. */
function sessionEnv(
  req: Pick<CommandRequest, 'sessionId'>,
  platform: NodeJS.Platform,
): Record<string, string> {
  return req.sessionId === undefined || platform === 'win32'
    ? {}
    : { [SESSION_ID_ENV]: req.sessionId }
}

/**
 * {@link commandArgv} as one line for a host that types the command into the person's shell
 * (Orca, cmux, otty, herdr, a new window). The session id goes in a plain `K=V` prefix
 * ({@link envPrefixLine}), not under `env`: the shell still resolves the command itself, so a
 * harness that is a shell alias or function runs. `req.env` stays under `env`, as before, and
 * so wins over the prefix.
 *
 * @throws Error if `req.argv` is empty.
 *
 * @example
 * commandLine({ argv: ['claude', 'hi'], sessionId: 'pr 7' }, 'linux') // AGENT_SEAT_SESSION_ID='pr 7' claude hi
 */
export function commandLine(
  req: Pick<CommandRequest, 'argv' | 'env' | 'sessionId'>,
  platform: NodeJS.Platform = process.platform,
): string {
  if (req.argv.length === 0) throw new Error('empty argv')
  return envPrefixLine(withEnv(req.argv, req.env, platform), sessionEnv(req, platform), platform)
}

/** `word` as a single-quoted PowerShell literal, each single quote (typographic ones too) doubled. */
function powershellLiteral(word: string): string {
  return `'${word.replace(/['‘’‚‛]/g, (q) => q + q)}'`
}
