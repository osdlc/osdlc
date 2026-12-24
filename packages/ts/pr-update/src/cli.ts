/**
 * `pr-update`: the standalone CLI, a `@osdlc/cli-tool` command tree.
 *
 * `survey` and `update` are declared in `commands.ts`; `config` and `trust`
 * are cli-tool's shared commands over pr-update's files (`config-cli.ts`);
 * `mirror` writes the machine file's answer on cloning (`mirror-cli.ts`);
 * `kept push` copies a failed PR's kept worktree out as a branch (`kept-cli.ts`).
 * `pr-update` alone prints the help and exits 0.
 *
 * Config layers and exit codes: see README.md (## Config, ## Exit codes). What
 * each code means for a command is declared with the command (`exits`, in
 * commands.ts and mirror-cli.ts).
 *
 * `--remote` is the remote fetched, measured against (`<remote>/<branch>`) and,
 * for `update`, pushed to. `selectedCodeHostFor` in `code-host.ts` says how the
 * code host is chosen.
 */

import type { CliContext } from '@osdlc/cli-tool'
import { defineApp, type App, type CommandContext } from '@osdlc/cli-tool/command'
import {
  trustCommand,
  type TrustEntry,
  type TrustRequest,
  type TrustService,
} from '@osdlc/cli-tool/trust-command'
import {
  WHOLE_REPO_SCOPE,
  parseTrustRepo,
  type TrustKey,
  type TrustRepoKey,
} from '@osdlc/trust-repo'

import { PR_UPDATE_CONFIG_FILE, surveyCommand, updateCommand, type CliSeams } from './commands.ts'
import { configCommand } from './config-cli.ts'
import { keptCommand } from './kept-cli.ts'
import { mirrorCommand } from './mirror-cli.ts'
import { prUpdateTrustStore } from './trust.ts'
import { VERSION } from './version.generated.ts'

export { PR_UPDATE_CONFIG_FILE, writeErrorReport, type CliSeams } from './commands.ts'

/**
 * The key a `trust` request acts on: the repository it names, as
 * `{ repo: 'host/owner/name' }`, else the working directory. A repository
 * stays an object all the way to the store, since a plain string is a path.
 */
function keyOf(ctx: CommandContext, req: TrustRequest): TrustKey {
  return req.repo === undefined ? ctx.cwd : { repo: req.repo }
}

/** A resolved key as the command prints it. */
function entryOf(key: string | TrustRepoKey): Pick<TrustEntry, 'root' | 'kind'> {
  return typeof key === 'string' ? { root: key, kind: 'path' } : { root: key.repo, kind: 'repo' }
}

/**
 * The whole-repository marker `pr-update trust` records, keyed on the
 * working directory, or on a repository named as `host/owner/name`.
 */
const trustService: TrustService = {
  parseRepo: parseTrustRepo,
  async trust(ctx, req) {
    const r = await prUpdateTrustStore(ctx.env).trust(keyOf(ctx, req))
    return { root: r.root, kind: r.kind, trusted: true, by: 'marker', changed: !r.alreadyTrusted }
  },
  async untrust(ctx, req) {
    const store = prUpdateTrustStore(ctx.env)
    const key = await store.resolveRoot(keyOf(ctx, req))
    const removed = await store.untrust(key)
    return { ...entryOf(key), trusted: false, by: null, changed: removed }
  },
  async show(ctx, req) {
    const store = prUpdateTrustStore(ctx.env)
    const key = await store.resolveRoot(keyOf(ctx, req))
    const trusted = await store.isTrusted(key)
    return { ...entryOf(key), trusted, by: trusted ? 'marker' : null }
  },
  async list(ctx) {
    const grants = await prUpdateTrustStore(ctx.env).listGrants()
    // `pr-update trust` records only whole-repository grants.
    return grants
      .filter((g) => g.scope === WHOLE_REPO_SCOPE)
      .map((g) => ({ root: g.root, kind: g.kind, trusted: true, by: 'marker' }))
  },
}

/** Options for {@link createApp}. */
export interface AppOptions {
  /** Check each document against its schema before printing it. For tests. */
  checkOutput?: boolean
}

/** The `pr-update` command tree over `seams`: `survey`, `update`, `config`, `mirror`, `kept` and `trust`. */
export function createApp(seams: CliSeams = {}, options: AppOptions = {}): App {
  return defineApp({
    name: 'pr-update',
    version: VERSION,
    summary: 'Survey and update out-of-date, stacked pull requests.',
    commands: {
      survey: surveyCommand(seams),
      update: updateCommand(seams),
      config: configCommand(seams.configFile ?? PR_UPDATE_CONFIG_FILE),
      mirror: mirrorCommand({ git: seams.git, claim: seams.mirrorClaim }),
      kept: keptCommand(seams),
      trust: trustCommand(trustService, {
        summary: "record consent to run the commands this repository's config names",
        description:
          'The project file can name commands pr-update runs (lockfile_install, resolvers, ' +
          'repair.command, repair.agent, test_command). A setting the repository writes cannot ' +
          'authorize running it, so update refuses them (exit 21) until the repository is ' +
          'trusted. Trust is kept outside the repository, keyed on its resolved path, or on ' +
          'host/owner/name when one is named (github.com/acme/api). A --repo target is ' +
          'trusted the same way, before update clones or fetches it, and is skipped until it ' +
          'is; update --apply in a terminal asks, and a yes records it as this command does. ' +
          '--trust on update allows one run without recording anything; --no-trust skips ' +
          'without asking.',
      }),
    },
    ...(options.checkOutput === true ? { checkOutput: true } : {}),
  })
}

/** The commands whose `--branch` may be bare. */
const BRANCH_COMMANDS: ReadonlySet<string> = new Set(['survey', 'update'])

/** The flags that may come before the command word and take a value. */
const LEADING_VALUE_FLAGS: ReadonlySet<string> = new Set(['--output'])

/** Where the command word is in `argv`, after any global flags, or -1 when there is none. */
function commandAt(argv: readonly string[]): number {
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]!
    if (word === '--') break
    if (!word.startsWith('-')) return i
    if (LEADING_VALUE_FLAGS.has(word)) i += 1
  }
  return -1
}

/** The command word of `argv` (`update` in `--output json update`), or undefined. */
export function commandWord(argv: readonly string[]): string | undefined {
  return argv[commandAt(argv)]
}

/**
 * Give a bare `--branch` its meaning. The flag parser has no flag with an
 * optional value, so a `--branch` of `survey` or `update` that ends the line
 * or is followed by another flag becomes `--current-branch`, which the
 * command resolves to the branch checked out in the working directory.
 * Nothing after a `--` is touched.
 */
export function expandBareBranch(argv: readonly string[]): string[] {
  const at = commandAt(argv)
  if (at === -1 || !BRANCH_COMMANDS.has(argv[at]!)) return [...argv]
  const out = argv.slice(0, at + 1)
  let ended = false
  for (let i = at + 1; i < argv.length; i++) {
    const word = argv[i]!
    if (word === '--') ended = true
    const next = argv[i + 1]
    const bare = word === '--branch' && (next === undefined || next.startsWith('-'))
    out.push(!ended && bare ? '--current-branch' : word)
  }
  return out
}

/**
 * Take write for group and others out of the process's umask, keeping the rest of it. Child
 * processes inherit the umask, so git and every command pr-update runs make no file or folder
 * others can write to: later fetches, run and kept worktrees, `FETCH_HEAD`. Read by setting a
 * strict mask for a moment, since `process.umask()` with no argument is deprecated.
 */
export function tightenUmask(): void {
  const old = process.umask(0o077)
  process.umask(old | 0o022)
}

/**
 * Returns an exit code and never exits. Reads nothing outside `ctx` and `seams`. It tightens the
 * process's umask ({@link tightenUmask}) for the rest of the process: the CLI's whole run.
 */
export async function main(
  argv: readonly string[],
  ctx: CliContext,
  seams: CliSeams = {},
): Promise<number> {
  tightenUmask()
  const app = createApp(seams)
  if (argv.length === 0) return app.run(['help'], ctx)
  return app.run(expandBareBranch(argv), ctx)
}
