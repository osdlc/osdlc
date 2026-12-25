/**
 * {@link GhFailure}: a failed `gh` call, classified. The `gh.try.*` methods
 * return it as the error of a `Result`. Its `cause` is the `CommandFailed`
 * it was read from.
 *
 * The kinds beyond command-seam's come from `gh`'s stderr, matched in English,
 * and from exit code 4. Stdout is not read: it can hold what people wrote. A
 * message that matches none stays the subprocess layer's `exit` with `gh`'s
 * first stderr line, never a wrong kind. One `exit` has its own message and
 * hint: gh refusing a flag, command or field it does not have, which usually
 * means it is too old for the call.
 */

import { classifyFailed, type CommandFailed, type CommandFailureKind } from '@osdlc/command-seam'
import { type Failure } from '@osdlc/result'

/**
 * Why a `gh` call failed:
 *
 * - everything `@osdlc/command-seam` reports (`not-installed`, `not-executable`,
 *   `bad-cwd`, `timeout`, `output-cap`, `signal`, `aborted`, `spawn`, `exit`);
 * - `not-authenticated`: `gh` has no usable credentials, or GitHub refused
 *   them (exit code 4, "gh auth login", "HTTP 401", "HTTP 403", "Bad credentials"). A 403 that
 *   is a rate limit stays `rate-limited`;
 * - `network`: GitHub could not be reached ("error connecting to
 *   api.github.com", "Could not resolve host", "dial tcp", "i/o timeout");
 * - `not-found`: GitHub has no such thing, or hides it ("Could not resolve to a
 *   PullRequest", "HTTP 404", "no pull requests found for branch");
 * - `rate-limited`: "API rate limit exceeded", "API rate limit already exceeded",
 *   "secondary rate limit", "HTTP 429";
 * - `unreadable`: `gh` exited 0 but its output could not be read completely
 *   (malformed JSON, a partial GraphQL answer, a review-thread list cut short).
 */
export type GhFailureKind =
  CommandFailureKind | 'not-authenticated' | 'network' | 'not-found' | 'rate-limited' | 'unreadable'

/** A failed `gh` call. `message` is one line for a person. `detail` is `gh`'s own output. */
export interface GhFailure extends Failure<GhFailureKind> {
  /** The binary that ran (`gh`), when known. */
  binary?: string | undefined
  /** The arguments `gh` ran with, without the binary name. */
  argv: string[]
  /** `gh`'s exit code, or `null` when it never reported one. */
  exitCode: number | null
  /** The signal that ended `gh`, when the runner knows it. */
  signal?: NodeJS.Signals | null | undefined
  /** The `CommandFailed` this was classified from. Absent for `unreadable`, where `gh` succeeded. */
  cause?: CommandFailed | undefined
}

const INSTALL_HINT = 'Install it from https://cli.github.com, then run `gh auth login`.'

/**
 * gh's own refusal of a flag, command or `--json` field it does not have, at the
 * start of a line. Not `^` with the `m` flag, which also matches after a bare `\r`.
 */
const TOO_OLD = /(?:^|\n)(?:unknown (?:flag:|shorthand flag:|command )|Unknown JSON field:)/
const RATE_LIMITED = /rate limit (?:already )?exceeded|secondary rate limit|HTTP 429/i
const NOT_AUTHENTICATED =
  /gh auth login|HTTP 401|HTTP 403|Bad credentials|authentication required|not logged in/i
/** The exit code gh documents for a command that needs a sign-in (`gh help exit-codes`). */
const NEEDS_AUTH = 4
const NETWORK =
  /error connecting to|Could not resolve host|no such host|dial tcp|i\/o timeout|network is unreachable|connection refused/i
const NOT_FOUND = /Could not resolve to an? |HTTP 404|no pull requests found for branch/i
/** GitHub's own words, matched as written: a lowercase "not found" is as often a missing program or file. */
const NOT_FOUND_WORDS = /Not Found/

/** What a verb that reads one thing asks GitHub for. */
export type Thing = 'pr' | 'issue' | 'repo'

const ABSENT: Record<Thing, RegExp> = {
  pr: /Could not resolve to a PullRequest|no pull requests found for branch/,
  // `gh issue view` asks for an `issueOrPullRequest`, since both share one numbering.
  issue: /Could not resolve to an (?:Issue|issue or pull request)\b/,
  repo: /Could not resolve to a Repository/,
}

/**
 * Whether the text of a failed `gh` run (its stderr, as
 * {@link classifyGhFailure} reads it) means "there is no such `thing`", for a
 * verb that reads one thing. That is an answer, not a failure.
 *
 * Narrower than the `not-found` failure kind on purpose. A mistyped `--repo`
 * makes `gh pr view 7` say "Could not resolve to a Repository", which is a
 * wrong repository rather than a missing pull request, so it is a `not-found`
 * failure and not absence. Likewise a bare `HTTP 404` does not say which part
 * of the request was missing.
 */
export function isAbsent(thing: Thing, text: string): boolean {
  return ABSENT[thing].test(text)
}

/** The gh failure for a failed `gh` run. */
export function classifyGhFailure(failed: CommandFailed): GhFailure {
  // The client's runner may not name its binary. It is gh either way, so the
  // messages say `gh` rather than "The command".
  const base = classifyFailed(failed, { binary: 'gh', installHint: INSTALL_HINT })
  if (base.kind !== 'exit') return base

  // Only stderr: stdout can hold what people wrote, such as earlier pages.
  const text = failed.result.stderr
  // The kind stays `exit`.
  if (TOO_OLD.test(text)) {
    return {
      ...base,
      message: 'gh does not have a flag, command or field this call needs: it may be too old.',
      hint: 'Compare `gh --version` with the latest at https://cli.github.com, and upgrade gh.',
    }
  }

  if (RATE_LIMITED.test(text)) {
    return {
      ...base,
      kind: 'rate-limited',
      message: "GitHub's API rate limit was reached.",
      hint: 'Wait a few minutes and try again.',
    }
  }
  if (failed.result.exitCode === NEEDS_AUTH || NOT_AUTHENTICATED.test(text)) {
    return {
      ...base,
      kind: 'not-authenticated',
      message: 'gh is not signed in to GitHub.',
      hint: 'Run `gh auth login`.',
    }
  }
  if (NETWORK.test(text)) {
    return {
      ...base,
      kind: 'network',
      message: 'GitHub could not be reached.',
      hint: 'Check your network connection.',
    }
  }
  if (NOT_FOUND.test(text) || NOT_FOUND_WORDS.test(text)) {
    return {
      ...base,
      kind: 'not-found',
      message: 'GitHub has no such pull request, issue or repository, or you cannot see it.',
      hint: 'Check the number or name, and that your account can see the repository.',
    }
  }
  return base
}

/** The failure for a run that exited 0 but whose output the verb could not read. */
export function unreadableFailure(
  argv: readonly string[],
  stdout: string,
  binary: string | undefined,
): GhFailure {
  return {
    kind: 'unreadable',
    message: 'gh answered, but its output could not be read completely.',
    ...(stdout.trim() === '' ? {} : { detail: stdout.trim().slice(0, 2000) }),
    binary: binary ?? 'gh',
    argv: [...argv],
    exitCode: 0,
  }
}
