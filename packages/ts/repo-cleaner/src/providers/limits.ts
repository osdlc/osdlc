/**
 * Time limits on the providers' CLIs. `gh` and `glab` wait as long as the
 * network lets them, and a captive portal or a half-connected VPN lets them
 * wait for ever, so every call the providers make goes through
 * {@link timeLimited}. The runner is wrapped rather than each call given a
 * limit, so a call added later has one too.
 */

import { withDefaults, type CommandResult, type CommandRunner } from '@osdlc/command-seam'
import { defaultRunnerFactory, Gh } from '@osdlc/typed-gh'

/** How long asking whether a CLI is there and signed in may take, in ms. */
export const PROBE_TIMEOUT_MS = 15_000

/** How long any other call, such as one page of a listing, may take, in ms. */
export const CALL_TIMEOUT_MS = 60_000

/** `runner` with a limit on every call that does not bring its own. */
export function timeLimited(runner: CommandRunner): CommandRunner {
  const probes = withDefaults(runner, { timeoutMs: PROBE_TIMEOUT_MS })
  const calls = withDefaults(runner, { timeoutMs: CALL_TIMEOUT_MS })
  return {
    ...(runner.binary === undefined ? {} : { binary: runner.binary }),
    run: (argv, opts) =>
      (argv[0] === '--version' || argv[0] === 'auth' ? probes : calls).run(argv, opts),
  }
}

/** A gh client in `cwd` on `runner` (the real gh when absent), {@link timeLimited}. */
export function ghClient(cwd: string, runner: CommandRunner | undefined): Gh {
  return new Gh(cwd, { runner: timeLimited(runner ?? defaultRunnerFactory('gh')) })
}

/** True when the time limit stopped the run. */
export function timedOut(result: CommandResult): boolean {
  return result.reason === 'timeout'
}
