/**
 * The git client and failure reading shared by the operations. `GitOptions` and
 * `gitOptionsOf` are public; the rest is internal.
 */

import { stderrOrError, type CommandResult, type CommandRunner } from '@osdlc/command-seam'
import { Git, type GitFailure } from '@osdlc/typed-git'

import { GitFailed } from './errors.ts'

/**
 * Where and how an operation runs git. `cwd` is the local repository, by
 * default `process.cwd()`: it holds the objects a push sends and the mirror
 * refs a fetch writes. `env` is merged over the process environment for every
 * git call, for settings such as `GIT_SSH_COMMAND`.
 *
 * `runner` starts every git call the operation makes, as typed-git's `Git`
 * client takes one: wrap it to set or clear variables in each child (typed-git's
 * `withoutRepositoryVars` clears the `GIT_DIR` a git hook exports), or pass a
 * fake in tests. It is called with `cwd` and git's arguments, without the
 * binary name. Without it, `git` is found on an absolute `PATH` entry. No
 * operation reads output as bytes, so there is no bytes runner to pass.
 *
 * An `undefined` field means the same as a missing one.
 */
export interface GitOptions {
  cwd?: string | undefined
  env?: Readonly<Record<string, string>> | undefined
  runner?: CommandRunner | undefined
}

export function client(opts: GitOptions): Git {
  return new Git(opts.cwd ?? process.cwd(), {
    ...(opts.env === undefined ? {} : { env: { ...opts.env } }),
    ...(opts.runner === undefined ? {} : { runner: opts.runner }),
  })
}

/**
 * Only the {@link GitOptions} of `opts`, with the missing ones left out, for
 * code that passes its git settings on to an operation. A wrapper whose own
 * options extend `GitOptions` passes `...gitOptionsOf(opts)`, so a field added
 * here later reaches every call without another edit.
 */
export function gitOptionsOf(opts: GitOptions): GitOptions {
  return {
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    ...(opts.env === undefined ? {} : { env: opts.env }),
    ...(opts.runner === undefined ? {} : { runner: opts.runner }),
  }
}

/**
 * git's messages in English whatever the user's locale, so the markers in
 * `classify.ts` match. typed-git's `push` sets this itself.
 */
export const C_LOCALE = { env: { LC_ALL: 'C' } } as const

/** git's own result for a failure, or one built from its message when git did not run. */
export function failureResult(failure: GitFailure): CommandResult {
  return (
    failure.cause?.result ?? {
      exitCode: failure.exitCode ?? 1,
      stdout: '',
      stderr: failure.message,
    }
  )
}

/**
 * The `GitFailed` for a git call that failed: `what` says which call, and the
 * message ends with git's exit code and stderr. `cause` keeps typed-git's
 * classified failure when there is one.
 */
export function gitFailed(
  op: string,
  what: string,
  res: Pick<CommandResult, 'stderr' | 'error'> & { exitCode: number | null },
  cause?: GitFailure,
): GitFailed {
  const stderr = stderrOrError(res)
  return new GitFailed({
    op,
    exitCode: res.exitCode,
    stderr,
    message: `${what}: exit=${res.exitCode} stderr=${JSON.stringify(stderr)}`,
    ...(cause === undefined ? {} : { cause }),
  })
}

/**
 * `gitFailed` for a typed-git failure. The exit code is the failure's, which is
 * `null` when git never exited (it did not start, or was killed); the raw result
 * holds a stand-in `1` there.
 */
export function gitFailedFrom(op: string, what: string, failure: GitFailure): GitFailed {
  const { stderr, error } = failureResult(failure)
  return gitFailed(op, what, { exitCode: failure.exitCode, stderr, error }, failure)
}

/** Block the thread for `ms` milliseconds, for a sync retry backoff. */
export function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}
