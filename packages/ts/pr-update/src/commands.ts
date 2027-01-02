/**
 * `survey` and `update` declared on `@osdlc/cli-tool`'s command model; the app
 * is `createApp` in cli.ts.
 *
 * Each command loads the config layers, checks the run's tools before any PR
 * is listed (`preflight.ts`), and runs the engine. Classified failures are
 * thrown. README.md lists the exit codes; each command's `exits` says what a
 * code means for it, which `help --full` shows.
 */

import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { atomicWrite } from '@osdlc/etag-write'
import {
  EXIT,
  askChoice,
  askText,
  canPrompt,
  failWith,
  failureOf,
  type CliContext,
} from '@osdlc/cli-tool'
import {
  CommandError,
  UsageError,
  defineCommand,
  outcome,
  type CommandContext,
} from '@osdlc/cli-tool/command'
import {
  forwardedExitCode,
  spawnRunner,
  spawnRunnerAsync,
  type CommandRunner,
} from '@osdlc/command-seam'
import { describe, type Failure } from '@osdlc/result'
import { Git, sshAliasResolver, type SshAliasResolver } from '@osdlc/typed-git'
import { CONFIG_INVALID_EXIT, ConfigInvalidError, type ConfigFileSpec } from '@osdlc/config-layers'
import { homeDir } from '@osdlc/tiered-dirs'

import { selectedCodeHostFor } from './code-host.ts'
import { loadConfigLayers } from './config-file.ts'
import { standalonePorts } from './defaults.ts'
import {
  MirrorDirError,
  managedClones,
  mirrorDirFrom,
  type MirrorAsker,
  type StandaloneClones,
} from './mirror.ts'
import { formatBytes, pruneMirror } from './prune.ts'
import { gitMissingFailure, preflight, repositoryVarsRefusal, type WhichSeam } from './preflight.ts'
import {
  HANDOFF_AGENTS,
  REPAIR_AGENTS,
  REPAIR_AGENT_SUMMARIES,
  REPAIR_MODES,
  type RepairAgent,
  type RepairMode,
} from './repair/names.ts'
import {
  SurveyUsageError,
  output as surveyOutputSchema,
  parsePrKey,
  renderSurveyText,
  repoFailuresOf,
  runSurvey,
  type PrSelector,
  type SurveyEnv,
} from './survey.ts'
import { EXIT_UNTRUSTED, targetTrustGate, untrustedMessage, withoutRepairChoice } from './trust.ts'
import {
  output as updateOutputSchema,
  renderUpdateText,
  runUpdate,
  type UpdateEnv,
  type UpdateOutput,
} from './update.ts'

/** The config file the binary reads, and the variable that relocates it. */
export const PR_UPDATE_CONFIG_FILE: ConfigFileSpec = {
  name: 'pr-update.yaml',
  envVar: 'PR_UPDATE_CONFIG',
}

/** Replacements for the real tools and config file, for a test or a host. A normal run passes none. */
export interface CliSeams {
  gh?: CommandRunner
  git?: CommandRunner
  /** Runs `curl` for a Forgejo code host. */
  curl?: CommandRunner
  /** Runs `ssh -G`, to read the host behind an SSH config alias in a remote. */
  ssh?: CommandRunner
  /** Finds a binary on PATH, for the check that the run's tools are installed. */
  which?: WhichSeam
  /** The config file to read instead of {@link PR_UPDATE_CONFIG_FILE}. */
  configFile?: ConfigFileSpec
  /**
   * Where the questions about cloning and about trusting a `--repo` target are asked: whether
   * someone can answer, and the descriptor answers are read from and where the question is
   * written. Default the terminal.
   */
  terminal?: { canPrompt: () => boolean; fd?: number; write?: (text: string) => void }
  /**
   * How long `update --apply` waits for a managed clone another run holds, in ms. Default
   * `MIRROR_LOCK_WAIT_MS` (`mirror.ts`).
   */
  mirrorWaitMs?: number
  /**
   * Takes a managed clone's lock, in place of `claimCloneLock` (`mirror.ts`): a test stands in
   * for another run that takes a lock at a given moment.
   */
  mirrorClaim?: (path: string, waitMs: number) => string | null
}

/** The schema version of the `survey` and `update` documents. */
const SCHEMA_VERSION = 1

/** The injected git runner, else one that runs git only from an absolute PATH entry. Git and gh run in the project, so a bare name could be planted there. */
export function gitRunner(seams: CliSeams): CommandRunner {
  return seams.git ?? spawnRunner('git', { absolutePathOnly: true })
}

const BRANCH_HELP =
  'Only the PR whose head is this branch. A bare --branch (no name) means the branch checked out in the current directory. No such PR is a usage error.'

/** The flags `survey` and `update` both take. `verb` and `remoteHelp` fill in the help of `--repo` and `--remote`. */
function scopeFlags(verb: 'survey' | 'update', remoteHelp: string) {
  return {
    author: {
      kind: 'string',
      valueName: 'login',
      help: 'Only PRs by this author (`@me` for yourself).',
    },
    repo: {
      kind: 'list',
      valueName: 'owner/name',
      default: [],
      help: `Repository to ${verb}, as owner/name or host/owner/name; repeatable. Its checkout is looked for under the roots in repositories.yaml, or beside this one.`,
    },
    fetch: {
      kind: 'boolean',
      negatable: true,
      help: 'Fetch before measuring. --no-fetch measures the refs as they stand.',
    },
    drafts: {
      kind: 'boolean',
      negatable: true,
      help: 'Include draft PRs. --no-drafts excludes them.',
    },
    limit: {
      kind: 'string',
      valueName: 'n',
      default: '100',
      help: 'Maximum open PRs per repository.',
    },
    remote: {
      kind: 'string',
      valueName: 'name',
      default: 'origin',
      help: remoteHelp,
    },
    branch: { kind: 'string', valueName: 'name', help: BRANCH_HELP },
    mirrorDir: {
      kind: 'string',
      valueName: 'dir',
      help:
        verb === 'survey'
          ? 'Where the managed clones are, an absolute path or one starting ~/; beats PR_UPDATE_MIRROR_DIR and mirror_dir. survey uses a clone that exists and never makes one.'
          : 'Where managed clones go, an absolute path or one starting ~/; beats PR_UPDATE_MIRROR_DIR and mirror_dir. With --apply, consent to clone a --repo target that has no checkout on this machine, for this run.',
    },
    currentBranch: {
      kind: 'boolean',
      hidden: true,
      help: 'Only the PR whose head is the branch checked out in the current directory: what a bare --branch means.',
    },
  } as const
}

function parseIntFlag(name: string, raw: string): number {
  const n = Number(raw)
  if (!Number.isInteger(n)) throw new UsageError(`--${name} must be an integer, got '${raw}'`)
  return n
}

/**
 * How many repositories `update` works on at once: `--jobs`, else the configured count, but 1,
 * with a note, when something in `terminal` is on, since each prompt needs the terminal to itself.
 *
 * @throws UsageError when `--jobs` is not a whole number from 1.
 */
function jobsOf(
  flag: string | undefined,
  configured: number,
  terminal: Readonly<Record<string, boolean>>,
): { count: number; note?: string } {
  const count = flag === undefined ? configured : parseIntFlag('jobs', flag)
  if (count < 1) throw new UsageError(`--jobs must be 1 or more, got '${flag}'`)
  const why = Object.keys(terminal).find((name) => terminal[name])
  return count === 1 || why === undefined
    ? { count }
    : { count: 1, note: `jobs: 1, not ${count}: ${why} needs the terminal` }
}

/** `--pr` values: a PR number (every repository) or `owner/name#N` (one repository). */
function parsePrFlags(raw: readonly string[]): PrSelector[] {
  return raw.map((text) => {
    if (parsePrKey(text) !== null) return text
    const n = Number(text)
    if (!Number.isInteger(n) || n < 1) {
      throw new UsageError(`--pr must be a PR number or owner/name#N, got '${text}'`)
    }
    return n
  })
}

/**
 * The branch the run is scoped to: `--branch <name>`, or with
 * `--current-branch` (a bare `--branch`) the branch checked out in `cwd`.
 * A bare `--branch` asks git, so a missing git is reported before the
 * detached HEAD it would otherwise look like.
 */
function branchOf(
  flags: { branch?: string | undefined; currentBranch: boolean },
  cwd: string,
  seams: CliSeams,
): string | undefined {
  if (!flags.currentBranch) return flags.branch
  if (flags.branch !== undefined) throw new UsageError('--branch names one branch; give it once')
  const noGit = gitMissingFailure(cwd, seams.which)
  if (noGit !== null) throw noGit
  const current = new Git(cwd, { runner: gitRunner(seams) }).soft.currentBranch()
  if (current === null || current === '') {
    throw new UsageError('--branch needs a branch name: this directory is not on a branch')
  }
  return current
}

/** The config layers, with an invalid or unreadable file as the command's failure: exit 14. */
export function loadLayers(ctx: CliContext, seams: CliSeams): ReturnType<typeof loadConfigLayers> {
  try {
    return loadConfigLayers(seams.configFile ?? PR_UPDATE_CONFIG_FILE, ctx.cwd, {
      env: ctx.env,
      cwd: ctx.cwd,
    })
  } catch (err) {
    if (err instanceof ConfigInvalidError) {
      throw new CommandError(err.message, { exit: CONFIG_INVALID_EXIT, code: 'config-invalid' })
    }
    throw err
  }
}

/**
 * The run's one SSH alias resolver, for the project root's remotes and the
 * checkout search alike, so each alias is asked once. When ssh cannot answer
 * for an alias, a note says so, and the alias is read as written.
 */
export function aliasResolver(seams: CliSeams, notice: (line: string) => void): SshAliasResolver {
  const ssh = seams.ssh ?? spawnRunner('ssh', { absolutePathOnly: true })
  return sshAliasResolver({
    ...ssh,
    run: (argv, opts) => {
      const out = ssh.run(argv, opts)
      if (out.exitCode !== 0) {
        const alias = argv[argv.length - 1]
        notice(`ssh -G ${alias} failed, so the host ${alias} is read as written`)
      }
      return out
    },
  })
}

/**
 * The terminal questions of `update` (whether to clone, whether to trust a `--repo` target), on
 * the terminal or where `seams.terminal` says.
 */
function terminalAsker(seams: CliSeams): MirrorAsker {
  const at = seams.terminal
  const where = {
    ...(at?.fd === undefined ? {} : { fd: at.fd }),
    ...(at?.write === undefined ? {} : { write: at.write }),
  }
  return {
    canPrompt: at?.canPrompt ?? canPrompt,
    choose: (question, choices) =>
      choices.indexOf(
        askChoice(question, choices, {
          ...where,
          ...(choices[0] === undefined ? {} : { default: choices[0] }),
        }),
      ),
    text: (question) => askText(question, where),
  }
}

/** `--mirror-dir`, made absolute; a relative one is a usage error. */
function mirrorDirFlag(ctx: CliContext, raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  try {
    return mirrorDirFrom(raw, homeDir({ env: ctx.env }), '--mirror-dir')
  } catch (e) {
    if (e instanceof MirrorDirError) throw new UsageError(e.message)
    throw e
  }
}

/** How a run reaches its managed clones: where they are, and whether this run may make one. */
interface MirrorRun {
  /** `--mirror-dir`, absolute. */
  dir?: string | undefined
  /** `update --apply`: the run may clone, and waits for a clone another run holds. */
  apply: boolean
  /** Where the question about cloning is asked; default {@link terminalAsker}. */
  ask?: MirrorAsker | undefined
}

function runEnv(
  ctx: CliContext,
  layers: ReturnType<typeof loadConfigLayers>,
  seams: CliSeams,
  repairFlags: {
    agent: RepairAgent | null
    command: string | null
    mode: RepairMode | null
  } = { agent: null, command: null, mode: null },
  remote = 'origin',
  notice: (line: string) => void = () => {},
  mirror: MirrorRun = { apply: false },
): UpdateEnv & SurveyEnv & { clones: StandaloneClones } {
  const git = gitRunner(seams)
  const gh = seams.gh ?? spawnRunner('gh', { absolutePathOnly: true })
  const projectRoot = ctx.cwd
  const resolveAlias = aliasResolver(seams, notice)
  const clones = managedClones({
    env: ctx.env,
    flag: mirror.dir,
    cwd: ctx.cwd,
    apply: mirror.apply,
    gh,
    git,
    notice,
    ask: mirror.ask ?? terminalAsker(seams),
    waitMs: seams.mirrorWaitMs,
    claim: seams.mirrorClaim,
  })
  const loaded = layers.merged.pr_update
  const cfg = {
    ...loaded,
    repair: {
      ...loaded.repair,
      ...(repairFlags.agent === null && repairFlags.command === null
        ? {}
        : { agent: repairFlags.agent, command: repairFlags.command }),
      ...(repairFlags.mode === null ? {} : { mode: repairFlags.mode }),
    },
  }
  return {
    projectRoot,
    dryRun: false,
    git,
    // A replaced git runner serves the updates too.
    ...(seams.git === undefined
      ? { gitAsync: spawnRunnerAsync('git', { absolutePathOnly: true }) }
      : {}),
    gh,
    codeHost: selectedCodeHostFor({
      projectRoot,
      git,
      gh,
      curl: seams.curl,
      override: layers.merged.code_host.override,
      resolveAlias,
    }),
    codeHostOverride: layers.merged.code_host.override,
    resolveAlias,
    cfg,
    clones,
    ports: standalonePorts(cfg, projectRoot, remote, notice, {
      git,
      env: ctx.env,
      locator: { resolveAlias },
      clones,
    }),
  }
}

/**
 * Whether an `update` touched pr-update's cache: it served a target from a managed clone, or made
 * a run worktree, which `Ports.targetHome` puts in the cache (`madeTargetWorktree`). The run's
 * results are not enough: a target whose every lease was refused made its worktree but has none.
 */
export function touchedCache(out: UpdateOutput): boolean {
  return out.repos.some((r) => r.checkout?.source === 'clone') || out.madeTargetWorktree === true
}

/**
 * The pruning at the end of an `update --apply` that served a target from a clone or made a run
 * worktree under the cache (D-0005, "Automatic"): as `mirror prune` with no flags, after the run
 * has let go of its locks. A run that never touched the cache, or that a signal stopped, removes
 * nothing. Each thing removed, each thing left for a folder someone else could write to or one
 * pr-update did not make, and the space freed are noted; a failure is noted and does not change
 * the run's exit. Returns the whole of it for the output's `pruned`, or undefined when nothing was
 * walked.
 */
function pruneAfterRun(
  ctx: CommandContext,
  seams: CliSeams,
  out: UpdateOutput,
  dir: string | undefined,
): UpdateOutput['pruned'] {
  if (!touchedCache(out)) return undefined
  try {
    const report = pruneMirror({
      env: ctx.env,
      dir,
      git: gitRunner(seams),
      claim: seams.mirrorClaim,
    })
    const what = {
      clone: 'the clone',
      worktree: 'the run worktree',
      kept: 'the kept worktree',
      leftover: 'the leftover',
    }
    for (const e of report.removed) {
      ctx.note(`pruned ${what[e.kind]} ${e.path} (${formatBytes(e.bytes)})`)
    }
    for (const e of report.skipped) {
      // A lock another run holds, a worktree in use or a kept one is the cache working as meant.
      if (e.skip === 'folder' || e.skip === 'foreign') {
        ctx.note(`did not prune ${what[e.kind]} ${e.path}: ${e.reason ?? ''}`)
      }
    }
    for (const e of report.failed) ctx.note(`could not prune ${e.path}: ${e.reason ?? ''}`)
    if (report.removed.length > 0) ctx.note(`pruning freed ${formatBytes(report.freedBytes)}`)
    const { removed, skipped, failed, freedBytes } = report
    return { removed, skipped, failed, freedBytes }
  } catch (e) {
    const error = (e as Error).message.split('\n')[0] ?? ''
    ctx.note(`pruning after the run failed: ${error}`)
    return { removed: [], skipped: [], failed: [], freedBytes: 0, error }
  }
}

/**
 * One note when the project root holds the `.pr-update/` folder older versions kept their run
 * worktrees, kept trees and attempt records in. Nothing reads or writes it now: everything
 * pr-update makes lives in its own directories. It is neither moved nor deleted.
 */
function noteOldPlace(ctx: CommandContext): void {
  const old = join(ctx.cwd, '.pr-update')
  if (!existsSync(old)) return
  ctx.note(
    `${old} is no longer used: pr-update keeps its worktrees and records in its own directories ` +
      'now. It can be deleted (run `git worktree prune` after, if it held worktrees).',
  )
}

/**
 * Check the run's tools, remote and code host before any PR is listed. A
 * problem is thrown, so the app prints it and exits with its kind's code.
 */
function checkStart(
  ctx: CliContext,
  layers: ReturnType<typeof loadConfigLayers>,
  seams: CliSeams,
  scope: { remote: string; repo: readonly string[] },
): void {
  const unready = preflight({
    cwd: ctx.cwd,
    git: gitRunner(seams),
    remote: scope.remote,
    repoGiven: scope.repo.length > 0,
    override: layers.merged.code_host.override,
    which: seams.which,
  })
  if (unready !== null) throw unready
}

/**
 * Refuse, as a usage error, a run whose `GIT_DIR` or another repository variable names another
 * repository than the checkout it runs in (`repositoryVarsRefusal`). It runs first, before git is
 * asked anything. The variables are read from `process.env`, which the git runner inherits.
 */
export function checkCheckout(ctx: CliContext, seams: CliSeams): void {
  const refusal = repositoryVarsRefusal(ctx.cwd, gitRunner(seams))
  if (refusal !== null) throw new UsageError(refusal)
}

/**
 * Print each repository of a several-repository run that could not be listed,
 * and return the exit code of the first, or null when none failed. The other
 * repositories were surveyed, and their rows do not hide the failure.
 */
function reportRepoFailures(
  ctx: CommandContext,
  report: Parameters<typeof repoFailuresOf>[0],
): number | null {
  let code: number | null = null
  for (const failure of repoFailuresOf(report)) {
    const exit = failWith(ctx, failure, { name: ctx.app.name })
    code ??= exit
  }
  return code
}

/**
 * Rethrows a {@link SurveyUsageError} as a {@link UsageError}, and a {@link ConfigInvalidError}
 * (a machine file a clone answer cannot be saved into) as exit 14, as a config file that does
 * not load is; anything else, a classified failure included, is rethrown for the app to print.
 */
function asUsage(e: unknown): never {
  if (e instanceof SurveyUsageError) throw new UsageError(e.message)
  if (e instanceof ConfigInvalidError) {
    throw new CommandError(e.message, { exit: CONFIG_INVALID_EXIT, code: 'config-invalid' })
  }
  throw e
}

/** The `survey` command over `seams`. */
export function surveyCommand(seams: CliSeams) {
  return defineCommand({
    summary: "Report every open PR's drift from its base, in stack order.",
    description:
      'Lists the open PRs of the repository (or each --repo), measures how far each is behind ' +
      'its base with the local refs, and predicts with git merge-tree whether bringing it up to ' +
      'date would conflict. Stacked PRs are listed parent first. Nothing is checked out, and ' +
      "nothing is written but the fetch and, for a managed clone, the clone's last-used stamp, " +
      'its lock file, and what the `git maintenance run --auto` after its fetch writes.',
    flags: {
      ...scopeFlags(
        'survey',
        'Remote of this checkout to fetch from and measure against. A checkout found for --repo uses its origin.',
      ),
      pr: {
        kind: 'list',
        valueName: 'n|owner/name#n',
        default: [],
        help: 'Only this PR and its stack parents; repeatable. A number selects that PR in every repository of the run; owner/name#n one PR of one repository.',
      },
    },
    exits: { 14: 'the config file is invalid or unreadable' },
    examples: ['survey', 'survey --branch --no-fetch', 'survey --repo acme/widgets --json'],
    output: surveyOutputSchema,
    kind: 'survey',
    schemaVersion: SCHEMA_VERSION,
    readOnly: true,
    run({ flags }, ctx) {
      checkCheckout(ctx, seams)
      const branch = branchOf(flags, ctx.cwd, seams)
      const limit = parseIntFlag('limit', flags.limit)
      const pr = parsePrFlags(flags.pr)
      const layers = loadLayers(ctx, seams)
      checkStart(ctx, layers, seams, flags)
      const env = runEnv(ctx, layers, seams, undefined, flags.remote, (line) => ctx.note(line), {
        dir: mirrorDirFlag(ctx, flags.mirrorDir),
        apply: false,
      })
      let report
      try {
        report = runSurvey(
          {
            ...(flags.author !== undefined ? { author: flags.author } : {}),
            pr,
            ...(branch !== undefined ? { branch } : {}),
            repo: flags.repo,
            noFetch: !flags.fetch,
            noDrafts: !flags.drafts,
            limit,
            remote: flags.remote,
          },
          env,
        )
      } catch (e) {
        asUsage(e)
      }
      const failed = reportRepoFailures(ctx, report)
      return failed === null ? report : outcome(report, failed)
    },
    text: (report) => renderSurveyText(report),
  })
}

/**
 * The document `update --json` prints, and `--report` writes: the output
 * with `schemaVersion` and `kind` in front.
 */
function updateDocument(out: UpdateOutput): Record<string, unknown> {
  return { schemaVersion: SCHEMA_VERSION, kind: 'update', ...updateOutputSchema.parse(out) }
}

/**
 * Write `out` atomically, so a host reading the report never sees half of one.
 */
function writeReport(file: string, out: UpdateOutput): void {
  mkdirSync(dirname(file), { recursive: true })
  atomicWrite(file, `${JSON.stringify(updateDocument(out), null, 2)}\n`)
}

/**
 * What `--report` holds when the run threw before producing a result:
 * `{ error }`, and for a classified failure also `{ failure: { kind, message,
 * hint } }`, so a script can branch on the kind without parsing the sentence.
 */
export function writeErrorReport(file: string, e: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  const failure: Failure | null = failureOf(e)
  const report =
    failure === null
      ? { error: e instanceof Error ? e.message : String(e) }
      : {
          error: describe(failure),
          failure: {
            kind: failure.kind,
            message: failure.message,
            ...(failure.hint === undefined ? {} : { hint: failure.hint }),
          },
        }
  atomicWrite(file, `${JSON.stringify(report, null, 2)}\n`)
}

/** The agents `--repair-agent` takes, one line each, for the long help. */
const REPAIR_AGENT_LINES = REPAIR_AGENTS.map(
  (a) => `  ${a.padEnd(8)}${REPAIR_AGENT_SUMMARIES[a]}`,
).join('\n')

/** The `update` command over `seams`. */
export function updateCommand(seams: CliSeams) {
  return defineCommand({
    summary: 'Bring out-of-date PRs up to date, in stack order.',
    description:
      'Surveys as `survey` does, then rebases or merges each PR that is behind onto its base, ' +
      'parent first, in a worktree of its own. A conflict goes to the resolvers, then to the ' +
      'repair command or agent, and a PR that still conflicts is left as it was. Without ' +
      '--apply the run rehearses everything and pushes nothing.\n\n' +
      'The agents --repair-agent runs:\n' +
      REPAIR_AGENT_LINES,
    flags: {
      ...scopeFlags(
        'update',
        'Remote of this checkout to fetch from, measure against and push to. A checkout found for --repo uses its origin.',
      ),
      apply: {
        kind: 'boolean',
        help:
          'Push the updates. Without it the run is a rehearsal: it pushes, keeps and records nothing, ' +
          'but it still fetches, takes clone locks, makes worktrees, scratch branches and commits, ' +
          'and runs resolvers and verify.',
      },
      confirmPush: {
        kind: 'boolean',
        help: 'Show the commits and diffstat and ask y/N before each force-push. Needs --apply and a terminal.',
      },
      pr: {
        kind: 'list',
        valueName: 'n|owner/name#n',
        default: [],
        help: 'Update only this PR; repeatable. A number selects that PR in every repository of the run; owner/name#n one PR of one repository.',
      },
      trust: {
        kind: 'tristate',
        help: "Treat every repository of this run as trusted for this run, saving nothing (satisfies the trust gate on commands and agents the project file names, and on commands run in a --repo target's checkout). With --apply in a terminal, an untrusted --repo target is otherwise asked about before it is cloned or fetched; this answers yes for the run.",
        offHelp:
          'Ask nothing about trust: an untrusted --repo target is skipped, before it is cloned or fetched. Answers no ahead of the question --apply asks in a terminal.',
      },
      restack: {
        kind: 'tristate',
        offHelp: 'Do not restack this run: a PR blocked on its parent waits for a later run.',
        help: "Update a whole stack in one run: a PR blocked on its parent is updated right after it, onto the parent's new head. On by default, except with --pr or --branch: there, passing it updates the named PRs' stack ancestors too.",
      },
      retryFailed: {
        kind: 'boolean',
        help: 'Attempt PRs whose update already failed at their current head and base. Discards a kept worktree of such a PR first, whatever is in it.',
      },
      keepFailed: {
        kind: 'tristate',
        offHelp:
          'Do not keep failed worktrees this run, overriding a configured pr_update.keep_failed: true.',
        help: "Keep the worktree of a PR that ended conflict or failed, as evidence, where it ran in pr-update's cache directory, on a branch named for the PR, with a failed verify's log in it. The run goes on in a fresh worktree. Needs --apply.",
      },
      discardKept: {
        kind: 'boolean',
        help: 'Remove every kept worktree before the run. Needs --apply.',
      },
      repairAgent: {
        kind: 'enum',
        choices: REPAIR_AGENTS,
        valueName: 'agent',
        help: 'Repair a conflict no resolver claims, with a headless agent that only edits files (each is listed under --help --all). Beats repair.agent and repair.command in config. Needs --apply; the CLI must be installed and signed in.',
      },
      repairCommand: {
        kind: 'string',
        valueName: 'cmd',
        help: 'Repair a conflict no resolver claims by running this shell command in the update worktree (request as JSON on stdin). Beats repair.agent and repair.command in config; not with --repair-agent.',
      },
      repairMode: {
        kind: 'enum',
        choices: REPAIR_MODES,
        valueName: 'mode',
        help: "How the repair agent runs. headless (default) is unattended; interactive runs the agent's own CLI in this terminal (needs a terminal); terminal opens it in a detached tmux session and waits. Beats repair.mode in config. Needs a repair agent.",
      },
      jobs: {
        kind: 'string',
        valueName: 'n',
        help: "Update up to this many repositories at once; default pr_update.jobs, else 1. One repository's PRs are still updated one after another. --confirm-push and an interactive repair need the terminal, so a run with either uses 1.",
      },
      strategy: {
        kind: 'enum',
        choices: ['rebase', 'merge'] as const,
        valueName: 'name',
        help: "Override this run's default strategy; does not beat a per-PR override or the unpushed-local guard.",
      },
      report: {
        kind: 'string',
        valueName: 'file',
        help: 'Also write the result as JSON to this file, atomically, whatever the exit code. A run that throws writes {"error": message} instead, with a `failure` object when the failure is a classified one; any report from an earlier run is removed first.',
      },
    },
    exits: {
      1: 'a PR ended conflict or failed, git would not remove a kept worktree a discard named, or any other failure',
      2: 'the command cannot run as typed, for example: a malformed flag, --repo or --pr, a --branch with no open PR, flags that do not go together or need --apply, a terminal the run needs and does not have, or a GIT_DIR that names another repository',
      14: 'the config file is invalid or unreadable, or the machine file cannot take the answer about cloning (not YAML, or not a map)',
      [EXIT_UNTRUSTED]: "refused: the repository's config names commands it is not trusted to run",
    },
    examples: [
      'update',
      'update --apply --strategy rebase',
      'update --branch --apply',
      'update --pr 12 --apply --report out.json',
      'update --apply --keep-failed',
    ],
    output: updateOutputSchema,
    kind: 'update',
    schemaVersion: SCHEMA_VERSION,
    destructive: true,
    // Consent given on the command line (trust for one run, a repair the
    // person names, a file to clear and write the report to) is the person's
    // own. An agent or a web page calling through an adapter must not give it
    // for them.
    exposureOf: ({ flags }) =>
      flags.trust === true ||
      flags.repairAgent !== undefined ||
      flags.repairCommand !== undefined ||
      flags.repairMode !== undefined ||
      flags.report !== undefined
        ? 'cli-only'
        : 'all',
    async run({ flags }, ctx) {
      // A report left by an earlier run must not be mistaken for this run's.
      const reportFile = flags.report === undefined ? undefined : resolve(ctx.cwd, flags.report)
      if (reportFile !== undefined) {
        try {
          rmSync(reportFile, { force: true })
        } catch (e) {
          throw new CommandError(`cannot clear the report ${flags.report}: ${(e as Error).message}`)
        }
      }
      checkCheckout(ctx, seams)
      const branch = branchOf(flags, ctx.cwd, seams)
      const limit = parseIntFlag('limit', flags.limit)
      const pr = parsePrFlags(flags.pr)
      const layers = loadLayers(ctx, seams)
      if (flags.repairAgent !== undefined && flags.repairCommand !== undefined) {
        throw new UsageError('--repair-agent and --repair-command are mutually exclusive')
      }
      // A repair chosen on the command line is the person's own consent. Either of
      // --repair-agent and --repair-command replaces both of the project file's choices,
      // which then never run; --repair-mode consents to the mode alone.
      const consented: ('command' | 'agent' | 'mode')[] = [
        ...(flags.repairAgent !== undefined || flags.repairCommand !== undefined
          ? (['command', 'agent'] as const)
          : []),
        ...(flags.repairMode !== undefined ? (['mode'] as const) : []),
      ]
      const refusal = await untrustedMessage({
        root: ctx.cwd,
        project:
          consented.length > 0 ? withoutRepairChoice(layers.project, consented) : layers.project,
        local: layers.local,
        trust: flags.trust === true,
        env: ctx.env,
      })
      if (refusal !== null) {
        throw new CommandError(refusal, { exit: EXIT_UNTRUSTED, code: 'untrusted' })
      }
      checkStart(ctx, layers, seams, flags)
      const repairCfg = layers.merged.pr_update.repair
      // A repair command is headless; the configured mode applies to the agent it replaced.
      const mode =
        flags.repairMode ?? (flags.repairCommand === undefined ? repairCfg.mode : 'headless')
      const agent =
        flags.repairAgent ?? (flags.repairCommand === undefined ? repairCfg.agent : null)
      const command =
        flags.repairCommand ?? (flags.repairAgent === undefined ? repairCfg.command : null)
      if (command !== null && mode !== 'headless') {
        throw new UsageError(
          `repair mode ${mode} runs an agent; it cannot be used with a repair command`,
        )
      }
      const onConflict = layers.merged.pr_update.on_rebase_conflict
      if (
        flags.apply &&
        onConflict === 'handoff' &&
        agent !== null &&
        mode === 'headless' &&
        !HANDOFF_AGENTS.includes(agent)
      ) {
        throw new UsageError(
          `on_rebase_conflict: handoff cannot use ${agent} headless, which cannot run git in the update worktree; use ${HANDOFF_AGENTS.join(', ')}, a repair command, or an attended repair mode`,
        )
      }
      // The agent shares stdout, which `--json` and a pipe own.
      if (
        flags.apply &&
        agent !== null &&
        mode === 'interactive' &&
        (!canPrompt() || process.stdout.isTTY !== true)
      ) {
        throw new UsageError('repair mode interactive needs a terminal on stdin, stdout and stderr')
      }
      const jobs = jobsOf(flags.jobs, layers.merged.pr_update.jobs, {
        '--confirm-push': flags.confirmPush && flags.apply,
        'repair mode interactive': flags.apply && agent !== null && mode === 'interactive',
      })
      if (jobs.note !== undefined) ctx.note(jobs.note)
      const ask = terminalAsker(seams)
      const base = runEnv(
        ctx,
        layers,
        seams,
        {
          agent: flags.repairAgent ?? null,
          command: flags.repairCommand ?? null,
          mode: flags.repairMode ?? (flags.repairCommand === undefined ? null : 'headless'),
        },
        flags.remote,
        (line) => ctx.note(line),
        { dir: mirrorDirFlag(ctx, flags.mirrorDir), apply: flags.apply, ask },
      )
      // A --repo target is gated by its own trust, whatever chose the command: the commands run
      // in its files. --trust covers it too. The gate runs before the target is cloned or
      // fetched, so before the question about cloning: an untrusted target is never the subject
      // of that question. Only a run that writes asks about trust, and not under --no-trust.
      const gate = targetTrustGate({
        cfg: base.cfg,
        trust: flags.trust === true,
        env: ctx.env,
        ...(flags.apply && flags.trust === undefined ? { ask } : {}),
      })
      const env: UpdateEnv = {
        ...base,
        // Under `checkout: local` a target with no checkout is never cloned, so it is not asked
        // about: `provide` skips it with its own reason, and no grant is saved for nothing.
        targetTrust: (target) =>
          target.path === null && base.clones.consent().consent === 'local'
            ? Promise.resolve(null)
            : gate(target),
      }
      noteOldPlace(ctx)
      let out: UpdateOutput
      try {
        out = await runUpdate(
          {
            ...(flags.author !== undefined ? { author: flags.author } : {}),
            repo: flags.repo,
            noFetch: !flags.fetch,
            noDrafts: !flags.drafts,
            limit,
            remote: flags.remote,
            apply: flags.apply,
            confirmPush: flags.confirmPush,
            pr,
            ...(branch !== undefined ? { branch } : {}),
            trust: flags.trust === true,
            retryFailed: flags.retryFailed,
            jobs: jobs.count,
            ...(flags.restack !== undefined ? { restack: flags.restack } : {}),
            ...(flags.keepFailed !== undefined ? { keepFailed: flags.keepFailed } : {}),
            ...(flags.discardKept ? { discardKept: true } : {}),
            ...(flags.strategy !== undefined ? { strategy: flags.strategy } : {}),
          },
          env,
        )
      } catch (e) {
        if (reportFile !== undefined) {
          try {
            writeErrorReport(reportFile, e)
          } catch {
            // Report the original error, not this one.
          }
        }
        asUsage(e)
      }
      // A forwarded signal stopped the run: exit 128 + its number, as forwarding itself would.
      const interrupted = forwardedExitCode()
      // A stopped run cleans up nothing more: the host wants it gone.
      if (out.applied && interrupted === undefined) {
        const pruned = pruneAfterRun(ctx, seams, out, mirrorDirFlag(ctx, flags.mirrorDir))
        if (pruned !== undefined) out = { ...out, pruned }
      }
      if (reportFile !== undefined) {
        try {
          writeReport(reportFile, out)
        } catch (e) {
          throw new CommandError(`cannot write the report ${flags.report}: ${(e as Error).message}`)
        }
      }
      const listingFailure = reportRepoFailures(ctx, out)
      // A conflict, a failed push or a kept tree git would not remove exits 1 though the run
      // completed, so a script need not read `counts` or `keptLeft`.
      const exit =
        interrupted ??
        listingFailure ??
        (out.counts.conflict > 0 || out.counts.failed > 0 || (out.keptLeft?.length ?? 0) > 0
          ? EXIT.error
          : EXIT.ok)
      return exit === EXIT.ok ? out : outcome(out, exit)
    },
    text: (out) => renderUpdateText(out),
  })
}
