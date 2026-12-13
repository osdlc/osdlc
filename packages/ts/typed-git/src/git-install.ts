/** The installed git: where it is and which version it reports. */

import { spawnRunner, which } from '@osdlc/command-seam'

import { thrownGitFailure } from './failure.ts'
import { runGitVersion, type GitVersion } from './git-version.ts'
import type { GitEnv } from './verbs.ts'

/** {@link gitInstall}'s answer. */
export interface GitInstall {
  /** The absolute path of the `git` the clients' default runner spawns. */
  path: string
  /** What that git's `git --version` reports. */
  version: GitVersion
}

/** Options for {@link gitInstall}. */
export interface GitInstallOptions {
  /** Entries over `process.env`; only `PATH` (and `PATHEXT` on Windows) matter. */
  env?: GitEnv | undefined
  /**
   * Time limit for `git --version`; 15 s when omitted. A longer one is
   * honoured: this probe is the call's own, not the clients' shared one,
   * which is capped at 15 s.
   */
  timeoutMs?: number | undefined
}

/**
 * The `git` the clients' default runner would spawn, found on an absolute
 * `PATH` entry as that runner finds it, and its version. `null` when there is
 * no such git, or it cannot be run. Any other failure of `git --version`
 * throws the classified failure.
 *
 * It runs that path itself, so the version is the found binary's, whatever
 * `PATH` says between the two steps.
 */
export function gitInstall(opts: GitInstallOptions = {}): GitInstall | null {
  const path = which('git', { absolutePathOnly: true, env: opts.env })
  if (path === undefined) return null
  try {
    const version = runGitVersion(spawnRunner(path), {
      env: opts.env,
      timeoutMs: opts.timeoutMs,
      report: ['--version'],
    })
    return { path, version }
  } catch (error) {
    const kind = thrownGitFailure(error)?.kind
    if (kind === 'not-installed' || kind === 'not-executable') return null
    throw error
  }
}
