import {
  spawnRunner,
  spawnRunnerBytes,
  type BytesCommandRunner,
  type CommandRunner,
} from '@osdlc/command-seam'
import { Gh } from '@osdlc/typed-gh'
import { Git } from '@osdlc/typed-git'

import { CodeStatsError, guardCommand } from '../error.ts'

/** The commands code-stats runs; each defaults to the binary on PATH. */
export interface Runners {
  git?: CommandRunner
  /**
   * `git` with byte output, for reading blobs exactly. A separate seam from
   * `git`: when it is left out, blobs are read by a real `git` process even
   * if `git` is a fake or a recorder.
   */
  gitBytes?: BytesCommandRunner
  gh?: CommandRunner
}

/**
 * A repository to read, rooted at its top level, so paths match the ones git
 * prints. typed-gh turns `gh`'s colour off for every verb code-stats calls.
 */
export interface Repo {
  root: string
  git: Git
  gh: Gh
}

/** The repository's top level, or a `needs-git` error when git is not installed or `cwd` is in no repository. */
function topLevel(cwd: string, runner: CommandRunner): string {
  const root = guardCommand('could not find the git repository', () =>
    new Git(cwd, { runner }).topLevel(),
  )
  if (root === null) {
    const message = `not a git repository: ${cwd}`
    throw new CodeStatsError(message, {
      kind: 'needs-git',
      failure: { kind: 'not-a-repo', message },
    })
  }
  return root
}

/** Opens the repository holding `cwd`; a {@link CodeStatsError} of kind `needs-git` when there is none, or no git. */
export function openRepo(cwd: string, runners: Runners = {}): Repo {
  const gitRunner = runners.git ?? spawnRunner('git')
  const root = topLevel(cwd, gitRunner)
  return {
    root,
    git: new Git(root, {
      runner: gitRunner,
      bytesRunner: runners.gitBytes ?? spawnRunnerBytes('git'),
    }),
    gh: new Gh(root, { runner: runners.gh ?? spawnRunner('gh') }),
  }
}
