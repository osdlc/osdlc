/**
 * Shared fakes for the CLI tests: every tool installed, a `gh` with no open
 * PRs or with the PRs a test lists, and an environment that keeps a run off
 * the person's real files.
 */

import { mkdirSync, realpathSync, utimesSync } from 'node:fs'
import { join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  spawnRunner,
  type CommandResult,
  type CommandRunner,
  type CommandRunOptions,
} from '@osdlc/command-seam'
import { fakeGitHub, prRow, repoRow, type GhPrJson } from '@osdlc/typed-gh/testing'
import { Git } from '@osdlc/typed-git'

import type { CliSeams } from '../src/cli.ts'
import type { Ports } from '../src/ports.ts'

/** A `PATH` lookup that finds every binary. */
export const allToolsInstalled = (binary: string): string => `/usr/bin/${binary}`

/** The repository a `gh api` call names in its `owner` and `name` fields, or `undefined`. */
export function namedRepo(argv: readonly string[]): string | undefined {
  const field = (key: string) => {
    for (let i = 0; i < argv.length - 1; i++) {
      if ((argv[i] === '-F' || argv[i] === '-f') && argv[i + 1]!.startsWith(`${key}=`)) {
        return argv[i + 1]!.slice(key.length + 1)
      }
    }
    return undefined
  }
  const owner = field('owner')
  const name = field('name')
  return owner === undefined || name === undefined ? undefined : `${owner}/${name}`
}

/**
 * A `gh` whose GitHub holds, for each repository, the open PRs `rows` gives
 * for it: gh's `--json` rows, with the fields a test leaves out filled in by
 * `prRow`. `@osdlc/code-host` lists them through `gh api`, which typed-gh's
 * `fakeGitHub` answers, on the host `GH_HOST` names. `clone` is the
 * repository a checkout is a clone of (`o/r` by default). `record` sees each
 * call first. Any other call gets the rows as JSON, as before.
 */
export function listingGh(
  rows: (repo: string) => readonly object[],
  opts: {
    clone?: string
    record?: (argv: string[], opts: CommandRunOptions | undefined) => void
  } = {},
): CommandRunner {
  return {
    run(argv, runOpts): CommandResult {
      opts.record?.(argv, runOpts)
      const repo = namedRepo(argv) ?? opts.clone ?? 'o/r'
      const host = runOpts?.env?.['GH_HOST'] ?? 'github.com'
      const prs = rows(repo)
      const github = fakeGitHub({
        repo: repoRow({ nameWithOwner: repo, url: `https://${host}/${repo}` }),
        prs: prs.map((pr) => prRow(pr as Partial<GhPrJson>)),
      })
      return github.answer(argv) ?? { exitCode: 0, stdout: JSON.stringify(prs), stderr: '' }
    },
  }
}

/** A `gh` that lists no PRs. */
export const emptyGh: CommandRunner = listingGh(() => [])

/** The default remote the CLI fixtures give a repo, so the survey has a repository to list. */
export const FIXTURE_REMOTE = 'https://github.com/o/r.git'

/**
 * A `Ports.targetHome` that puts every repository's places under `dir`, as the standalone run
 * does under pr-update's directories: `worktrees/<host>/<owner>/<name>` and
 * `kept/<host>/<owner>/<name>`. Each test gives its own `dir`, since every fixture is `o/r`.
 */
export function homeUnder(dir: string): Ports['targetHome'] {
  return (t) => ({
    worktrees: join(dir, 'worktrees', t.host, t.owner, t.name),
    kept: join(dir, 'kept', t.host, t.owner, t.name),
    worktreesRoot: join(dir, 'worktrees'),
  })
}

/** Seams for a run where all tools exist and `gh` finds nothing. */
export const fakeTools: CliSeams = { which: allToolsInstalled, gh: emptyGh }

/**
 * An empty git config. `vitest.config.ts` points `GIT_CONFIG_GLOBAL` at it for
 * the whole suite, since git started by an in-process run inherits
 * `process.env`, not the run's own environment.
 */
export const EMPTY_GITCONFIG = fileURLToPath(new URL('./empty.gitconfig', import.meta.url))

/**
 * The environment for a run of the CLI, under the isolation rule of the
 * machine-files standard. Every home a run reads is inside `root`:
 *
 * - `HOME` (`USERPROFILE` on Windows), made under `root`, so `~` and the
 *   default checkout roots never reach the real home;
 * - `OSDLC_ROOT`, which moves pr-update's machine file, its trust store, its
 *   cache and state directories, and the family's `repositories.yaml`;
 * - `PR_UPDATE_ROOT`, for devlink's files, which have not moved under it;
 * - `XDG_STATE_HOME`, where the trust store was before it moved under
 *   `OSDLC_ROOT`, so a test of that old place never reads the real one.
 *
 * Every other variable that moves a file the run reads is left out, which
 * clears it: `OSDLC_<HOME>_DIR`, `OSDLC_REPOSITORIES`,
 * `PR_UPDATE_MACHINE_CONFIG`, and devlink's `PR_UPDATE_HOME`, which picks the
 * code a run executes. `vitest.config.ts` blanks `OSDLC_REPOSITORIES` and
 * `PR_UPDATE_MACHINE_CONFIG` in `process.env` as well, since config-layers and
 * `@osdlc/ecosystem` read them there, and `PR_UPDATE_HOME`, since devlink falls
 * back to `process.env`; each reads an empty value as unset. git reads no global or system
 * config.
 */
export function isolatedEnv(
  root: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  // Made, and by its real path: the default checkout roots compare real paths, and a home
  // that does not resolve would let them climb to the shared temp directory.
  mkdirSync(root, { recursive: true })
  const home = join(realpathSync.native(root), 'home')
  mkdirSync(home, { recursive: true })
  return {
    PATH: process.env.PATH ?? '',
    HOME: home,
    // Where Windows looks for the home directory instead.
    USERPROFILE: home,
    OSDLC_ROOT: join(root, 'osdlc'),
    PR_UPDATE_ROOT: join(root, 'pr-update'),
    XDG_STATE_HOME: join(root, 'state'),
    GIT_CONFIG_GLOBAL: EMPTY_GITCONFIG,
    GIT_CONFIG_NOSYSTEM: '1',
    ...extra,
  }
}

/**
 * Whether a test can take away a folder's read or search bit and have it hold: not on Windows,
 * which has no mode bits for chmod to take away, and not as root, which reads and searches any
 * folder.
 */
export const canDenyAccess = process.platform !== 'win32' && process.getuid?.() !== 0

/**
 * Whether the git here can finish `on_rebase_conflict: handoff`: 2.41 is the first that replays a
 * commit with the merge attributes of a given one, which the check of the result needs. CI also
 * runs an older git, where a handoff is refused.
 */
export function canHandOver(): boolean {
  const { major, minor } = new Git('.', { runner: spawnRunner('git') }).version()
  return major > 2 || (major === 2 && minor >= 41)
}

/** The worktree paths in `git worktree list --porcelain` output, in Node's form: git prints `C:/x` on Windows. */
export function worktreePaths(porcelain: string): string[] {
  return porcelain
    .split('\n')
    .filter((l) => l.startsWith('worktree '))
    .map((l) => normalize(l.slice('worktree '.length)))
}

/** `text` escaped for a `RegExp`, so a Windows path's backslashes match themselves. */
export function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

let marks = 0

/**
 * An ownership check (`OwnedCheck`) that reads `path` as another user's and everything else as
 * yours. `path` is told by a modification time no other path has, which it is given here: not by
 * `ino`, which Windows fills from a 64-bit file id that two folders can share once read as a
 * number.
 */
export function ownedAllBut(path: string): (st: { mtimeMs: number }) => boolean {
  marks += 1
  const mark = new Date(Date.UTC(2001, 0, marks))
  utimesSync(path, mark, mark)
  return (st) => st.mtimeMs !== mark.getTime()
}
