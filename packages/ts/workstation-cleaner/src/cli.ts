/**
 * `workstation-cleaner`: status, plan, clean, in repo-cleaner's phases and words.
 * Nothing runs until a phase is named; the bare command explains them and
 * exits 2. Exit codes are in README.md, directories in `config.ts`.
 */

import {
  chmodSync,
  closeSync,
  existsSync,
  fchmodSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import {
  EXIT,
  askChecklist,
  askYesNo,
  canPrompt,
  defineCli,
  renderError,
  TieredDirsError,
  type ChecklistItem,
  type Cli,
  type CliContext,
  type FlagSpec,
  type FlagValues,
} from '@osdlc/cli-tool'
import { ConfigUsageError, parseConfigValue } from '@osdlc/cli-tool/config-command'
import { getIn } from '@osdlc/config-layers'
import { WriteConflictError } from '@osdlc/etag-write'
import { mayContribute, type ArchiveOptions, type Kind } from '@osdlc/repo-cleaner'
import { stripControls } from '@osdlc/ux'
import { z } from 'zod'

import { DEFAULT_AGENT_FOLDERS } from './agent-folders.ts'
import { core, shellQuote, type Explanation } from './explain.ts'
import { errorText, homeFrom, isObject, realAbove, realOr } from './helpers.ts'
import { expandHome, ignorePaths } from './ignore.ts'
import {
  ConfigError,
  checkPlugins,
  configFile,
  descriptorsDir,
  hostConfigDir,
  hostDirs,
  holdsDescriptors,
  hostHome,
  readConfig,
  unreadConfigs,
  unreadDescriptorFolders,
  type Config,
  type HostDirs,
} from './config.ts'
import { openConfig, writeConfig, type ConfigChange, type ConfigFile } from './config-file.ts'
import { checkChange, removablePath, settingPath, type Install } from './config-set.ts'
import {
  DescriptorLoadError,
  sameDescriptor,
  type DescriptorSource,
  type DescriptorSources,
  type LoadedDescriptor,
} from './descriptor/load.ts'
import { DescriptorError } from './descriptor/schema.ts'
import type { VarValue, Vars } from './descriptor/vars.ts'
import { gitDefinition, gitDefinitionWith } from './git.ts'
import { pluginKit } from './kit.ts'
import { parseSaved, planFor, reportHtml } from './report.ts'
import { Refused, serve, type DataSource } from './serve/index.ts'
import {
  PackageError,
  PackageLoadError,
  isPackaged,
  loadPackages,
  packageEntries,
  packageRoots,
  type PackageEntry,
  type PackageFailure,
} from './load.ts'
import { oldVariables, oldVariablesRefusal, oldVariableWarnings } from './old-name.ts'
import {
  parsePlan,
  readPlan,
  STATE_DIR_MODE,
  STATE_FILE_MODE,
  writePlan,
  type DescriptorRecord,
  type Dropped,
  ReceiptSchema,
  type Plan,
  type Receipt,
} from './plan.ts'
import {
  BUILT_IN_PLUGINS,
  UnknownPlugin,
  findPlugins,
  selectPlugins,
  withPackages,
  type Loaded,
} from './registry.ts'
import {
  disabledByConfig,
  effectiveSettings,
  outsideHomeByConfig,
  resolveSettings,
  type SettingRow,
} from './settings.ts'
import {
  askFolders,
  BadAnswer,
  checkAnswers,
  QUESTION_KEYS,
  questionsDocument,
  savedLine,
  terminalPrompts,
  unanswered,
  type Answer,
  type Places,
  type Prompts,
  type QuestionKey,
} from './setup.ts'
import {
  SelectionError,
  StalePlan,
  clean,
  decidePlan,
  inspect,
  onlyGranted,
  plan as makePlan,
  recheck,
  survey,
  type Decision,
  type Survey,
  type SurveyEvent,
  type SurveyOptions,
} from './run.ts'
import {
  COST_DESCRIPTIONS,
  type Candidate,
  type Objection,
  type Plugin,
  type PluginDefinition,
  type RunCtx,
} from './types.ts'
import { summarize, summaryText } from './results.ts'
import { cleanView, planView, receiptView } from './view.ts'
import type {
  CleanProgressEvent,
  CleanStatus,
  CleanView,
  HistoryView,
  LogEntry,
  ProgressEvent,
  ReceiptEntry,
  SurveyStatus,
} from './web/model.ts'

const NAME = 'workstation-cleaner'
const EXIT_NOTHING_TO_SWEEP = 10
const EXIT_STEP_FAILED = 11

const HELP_FLAGS = {
  help: { kind: 'boolean', short: 'h', help: 'show this message' },
} as const

const SWEEP_FLAGS = {
  worktrees: { kind: 'boolean', help: 'only worktrees, of the git candidates' },
  branches: { kind: 'boolean', help: 'only local branches, of the git candidates' },
  plugin: {
    kind: 'list',
    valueName: 'names',
    help: 'run only these plugins',
  },
  skipPlugin: {
    kind: 'list',
    valueName: 'names',
    help: 'never run these plugins',
  },
  config: {
    kind: 'string',
    valueName: 'file',
    help: 'read this config file instead of the one in the config directory',
  },
  descriptor: {
    kind: 'list',
    valueName: 'file',
    default: [] as readonly string[],
    commaSeparated: false,
    help: 'also load this descriptor, in place of one of the same name, for this run; repeatable',
  },
  ignore: {
    kind: 'list',
    valueName: 'dir',
    default: [] as readonly string[],
    commaSeparated: false,
    help: 'never delete in or below this directory, as the config file’s ignore; repeatable',
  },
} as const

const idList = <V extends string>(valueName: V, help: string) =>
  ({
    kind: 'list',
    valueName,
    default: [] as readonly string[],
    commaSeparated: false,
    help,
  }) as const

const TARGETS = [
  {
    name: 'target',
    variadic: true,
    help: 'a checkout or a directory of checkouts (default: the config file’s targets, else the directory you are in)',
  },
] as const

const PHASES = `phases:
  ${NAME} status   look: every plugin's candidates, and what each objection would stop
  ${NAME} plan     save what status found, to clean later or hand over
  ${NAME} clean    check again, show the steps, ask, delete

  ${NAME} setup    choose the folders to sweep, and save them in the config
  ${NAME} config   print the effective settings of every plugin; config set changes one
  ${NAME} plugins  list every plugin: where it came from, detected or why not, its roots
  ${NAME} report   a saved plan or receipt as one HTML file
  ${NAME} serve    a local web view: plugins, the survey, the receipts; tick rows to clean`

/** What the bare command prints: the phases, and that nothing ran. */
const OVERVIEW = `${NAME} finds what on this machine can go (worktrees and branches whose
work has landed, and whatever else its plugins know) and deletes it safely.

It works in phases, as repo-cleaner does. Nothing is deleted until clean.

  1. status   Look: each candidate, and what each objection would stop.
                $ ${NAME} status
  2. plan     Optional: save what status found, to run later or hand on.
                $ ${NAME} plan -o plan.json
  3. clean    Delete what is safe: checks each candidate again, shows the steps, asks.
                $ ${NAME} clean             asks first
                $ ${NAME} clean -i          choose from a checklist
                $ ${NAME} clean --plan plan.json

\`${NAME} setup\` saves the folders to sweep in the config.
\`${NAME} config\` prints each plugin's settings and where each value came from.
\`${NAME} config set idleHours 48\` saves one setting, and \`config unset\` removes it.
\`${NAME} plugins\` lists each plugin, whether it applies here and why not, and its roots.
\`${NAME} report plan.json -o plan.html\` writes a plan or a receipt as a web page.
\`${NAME} serve\` opens a web view of all of it, where ticked rows can be cleaned.

Nothing ran. Name a phase; \`${NAME} <phase> --help\` shows its options.
`

/** `--format` of `status` and `plugins`. */
const REPORT_FORMAT = {
  kind: 'enum',
  choices: ['text', 'json'] as const,
  valueName: 'form',
  default: 'text',
  help: 'text (the report) or json (everything)',
} as const

const statusCli = () =>
  defineCli({
    name: `${NAME} status`,
    summary:
      'Say what on this machine can go: every plugin’s candidates, and what each objection ' +
      'would stop. Deletes nothing.',
    autoHelp: false,
    positionals: TARGETS,
    flags: {
      ...SWEEP_FLAGS,
      allRows: {
        kind: 'boolean',
        help: 'also show candidates a plugin refuses (with --format text)',
      },
      format: REPORT_FORMAT,
      ...HELP_FLAGS,
    },
    shortEpilogue: `${PHASES}

To try a descriptor you are writing: ${NAME} status --descriptor <file> --plugin <name>`,
  })

/** `--config` for a command that writes the file. */
const WRITTEN_CONFIG = {
  ...SWEEP_FLAGS.config,
  help: 'write this config file instead of the one in the config directory; made when there is none',
} as const

const configCli = () =>
  defineCli({
    name: `${NAME} config`,
    summary:
      'Print the config file read and the effective settings of every plugin: each value, its default and whether the config file set it. Deletes nothing.',
    autoHelp: false,
    flags: {
      config: SWEEP_FLAGS.config,
      descriptor: SWEEP_FLAGS.descriptor,
      format: {
        kind: 'enum',
        choices: ['text', 'json'] as const,
        valueName: 'form',
        default: 'text',
        help: 'text (the report) or json (the values)',
      },
      ...HELP_FLAGS,
    },
    epilogue: `To change the file:
  ${NAME} config set <key> <value>
  ${NAME} config unset <key>`,
  })

const CONFIG_KEY = {
  name: 'key',
  help: 'a setting, such as idleHours or plugins.cargo.idleHours',
} as const

const configSetCli = () =>
  defineCli({
    name: `${NAME} config set`,
    summary: 'Save one setting in the config file. Deletes nothing.',
    autoHelp: false,
    positionals: [
      CONFIG_KEY,
      {
        name: 'value',
        help: `JSON when it parses, else text: 48, false, ~/go, or a list, which replaces the one set`,
      },
    ] as const,
    flags: { config: WRITTEN_CONFIG, ...HELP_FLAGS },
    epilogue: `Several folders go in one quoted list:
  ${NAME} config set targets '["~/dev", "~/src"]'
A value that starts with - goes after --:
  ${NAME} config set -- <key> <value>

${NAME} config lists every setting. plugins.<name>.package is changed only in the file.`,
  })

const configUnsetCli = () =>
  defineCli({
    name: `${NAME} config unset`,
    summary:
      'Remove one setting from the config file, so its default applies again. Deletes nothing else.',
    autoHelp: false,
    positionals: [
      { ...CONFIG_KEY, help: `${CONFIG_KEY.help}, or plugins.<name> for its whole entry` },
    ] as const,
    flags: {
      config: {
        ...SWEEP_FLAGS.config,
        help: 'change this config file instead of the one in the config directory',
      },
      ...HELP_FLAGS,
    },
  })

const setupCli = () =>
  defineCli({
    name: `${NAME} setup`,
    summary:
      'Save the settings only you know, the folders to sweep first, in the config file. ' +
      'Deletes nothing.',
    autoHelp: false,
    flags: {
      config: WRITTEN_CONFIG,
      answers: {
        kind: 'string',
        valueName: 'file',
        help: 'save the answers in this JSON file (- reads stdin): an object with a value per key, such as {"targets": ["~/dev", "~/src"]}',
      },
      format: {
        kind: 'enum',
        choices: ['text', 'json'] as const,
        valueName: 'form',
        default: 'text',
        help: 'json prints the questions, or with --answers what was saved',
      },
      all: {
        kind: 'boolean',
        help: 'on a terminal, ask again what the config answers already, to add or remove folders',
      },
      ...HELP_FLAGS,
    },
    epilogue: `With no flag it asks on the terminal, and shows the change before it saves.
A key left out of the answers stays unanswered. Its default, such as
{"targets": []}, is an answer too: it keeps the default.`,
  })

const pluginsCli = () =>
  defineCli({
    name: `${NAME} plugins`,
    summary:
      'List every plugin: where it came from, whether it applies here and why not, and the ' +
      'folders it may delete in. Runs detect, scope and roots only; proposes and deletes nothing.',
    autoHelp: false,
    positionals: TARGETS,
    flags: {
      config: SWEEP_FLAGS.config,
      ignore: SWEEP_FLAGS.ignore,
      descriptor: SWEEP_FLAGS.descriptor,
      format: REPORT_FORMAT,
      ...HELP_FLAGS,
    },
    shortEpilogue: `To try one plugin's candidates: ${NAME} status --plugin <name>`,
  })

const planCli = () =>
  defineCli({
    name: `${NAME} plan`,
    summary:
      'Sweep, and save every candidate with the evidence behind it and every objection, ' +
      'so `clean --plan` can run it later and drop what moved since.',
    autoHelp: false,
    positionals: TARGETS,
    flags: {
      ...SWEEP_FLAGS,
      pick: idList(
        'id',
        'also run this candidate; one its plugin holds for review runs only when picked; repeatable',
      ),
      spare: idList(
        'id|name|glob',
        'leave these candidates alone: an id, a path, a branch name (its worktree too) or a glob; repeatable',
      ),
      allow: idList('code', 'accept a protest by its code; repeatable'),
      out: {
        kind: 'string',
        short: 'o',
        valueName: 'file',
        default: '-',
        help: 'write the plan here; - is stdout (the default)',
      },
      ...HELP_FLAGS,
    },
  })

const cleanCli = () =>
  defineCli({
    name: `${NAME} clean`,
    summary:
      'Delete what the sweep (or a saved plan) found: check each candidate again, show the steps, ' +
      'ask, then delete. By default every candidate nothing objects to and no plugin holds for review runs; ' +
      '--pick adds to it, --spare takes from it.',
    autoHelp: false,
    positionals: TARGETS,
    flags: {
      ...SWEEP_FLAGS,
      pick: idList(
        'id',
        'also run this candidate; one its plugin holds for review runs only when picked; repeatable',
      ),
      spare: idList(
        'id|name|glob',
        'leave these candidates alone: an id, a path, a branch name (its worktree too) or a glob; repeatable',
      ),
      allow: idList('code', 'accept a protest by its code; repeatable'),
      archive: {
        kind: 'boolean',
        help:
          'push unlanded work to an archive branch on the remote before deleting it; ' +
          'abandon-unmerged and discard-changes still need --allow by name',
      },
      archiveExclude: idList(
        'glob',
        'with --archive, leave files matching this glob out of a worktree snapshot; repeatable',
      ),
      plan: {
        kind: 'string',
        valueName: 'file',
        help: 'run this plan (- reads stdin) instead of sweeping',
      },
      interactive: {
        kind: 'boolean',
        short: 'i',
        help: 'choose the candidates from a checklist; needs a terminal',
      },
      yes: { kind: 'boolean', short: 'y', help: 'delete without asking' },
      dryRun: { kind: 'boolean', help: 'check and show the steps; delete nothing' },
      receipt: {
        kind: 'string',
        valueName: 'file',
        help: 'write the receipt here (default: the state directory)',
      },
      format: {
        kind: 'enum',
        choices: ['text', 'json'] as const,
        valueName: 'form',
        default: 'text',
        help: 'how the steps and the outcome are shown',
      },
      ...HELP_FLAGS,
    },
    shortEpilogue: `ids: worktree:<path>, branch:<repo>:<name>, or another plugin's <kind>:<path>;
~ for the home folder, as status shows them.
A candidate with a protest you did not --allow is skipped, never deleted.`,
  })

const reportCli = () =>
  defineCli({
    name: `${NAME} report`,
    summary:
      'Write a saved plan (from `plan -o`) or a receipt (from `clean`) as one HTML file: every ' +
      'candidate by plugin, what deleting it costs, what objects to it and what a plain clean ' +
      'would delete; or what a clean did. Deletes nothing.',
    autoHelp: false,
    positionals: [{ name: 'file', help: 'a plan or a receipt, as JSON' }] as const,
    flags: {
      out: {
        kind: 'string',
        short: 'o',
        valueName: 'file',
        default: '-',
        help: 'write the page here; - is stdout (the default)',
      },
      plan: {
        kind: 'string',
        valueName: 'file',
        help: 'for a receipt: the plan it ran, for sizes and reasons (default: the file the receipt names, when it is there)',
      },
      raw: {
        kind: 'boolean',
        help: "add the raw JSON: a fold with each row's data and the whole file's data at the end, re-formatted. It holds full paths and every plugin's evidence, nothing hidden; the page is about three times the size of the JSON",
      },
      ...HELP_FLAGS,
    },
  })

const serveCli = () =>
  defineCli({
    name: `${NAME} serve`,
    summary:
      'Open a local web view: each plugin and its settings, the survey status runs ' +
      '(on a button), and the receipts and run log. Serves 127.0.0.1 only, signed in by a link ' +
      'that works once. The survey deletes nothing. Rows ticked on the page are cleaned as ' +
      '`clean --plan` cleans a saved plan: checked again, shown, and deleted only once confirmed; ' +
      'a ticked held row is a yes for that row alone, as in `clean -i`.',
    autoHelp: false,
    positionals: TARGETS,
    flags: {
      ...SWEEP_FLAGS,
      port: { kind: 'string', valueName: 'N', help: 'a fixed port (default: an OS-assigned one)' },
      open: {
        kind: 'boolean',
        negatable: true,
        default: true,
        help: 'open a browser (--no-open prints the URL instead)',
      },
      ...HELP_FLAGS,
    },
    shortEpilogue: 'Ctrl-C stops it.',
  })

export type Confirm = (question: string) => boolean | null

const terminalConfirm: Confirm = (question) => (canPrompt() ? askYesNo(question) : null)

/**
 * Shows a checklist and returns the ticked indexes, or null when there is no
 * one to ask. `main` takes it as a parameter so a test can answer.
 */
export type Checklist = (question: string, items: readonly ChecklistItem[]) => number[] | null

const terminalChecklist: Checklist = (question, items) =>
  canPrompt() ? askChecklist(question, items) : null

export interface MainDeps {
  /**
   * The plugins that exist; default is the built-ins, the config's packages and
   * the descriptors, built from the config. `clean --archive` is refused with
   * these: its options reach only the shipped git plugin.
   */
  plugins?: readonly Plugin[]
  /** The folder of shipped descriptors. Defaults to `SHIPPED_DESCRIPTORS` in descriptor/load.ts. */
  shippedDescriptors?: string
  /** The `node_modules` folders a `plugins.<name>.package` is looked for in, in order. Defaults to `packageRoots`. */
  packageRoots?: readonly string[]
  confirm?: Confirm
  /** Answers `clean -i`. Defaults to a checklist on the terminal. */
  checklist?: Checklist
  /** Answers `setup`. Defaults to questions on the terminal. */
  prompts?: Prompts
  /** Reads `--plan -` and `setup --answers -`. Defaults to stdin. */
  readStdin?: () => string
  /** The user id the command runs as; 0, root, is refused. Defaults to this process's. */
  uid?: number | undefined
  /**
   * The account's own home folder, which the run's home is checked against
   * for the plugins that read state outside it (`RunCtx.accountHome`); null
   * when it is not known. Defaults to the password entry's.
   */
  accountHome?: string | null | undefined
  /** Ends the process, as `serve` does on a third Ctrl-C while a clean runs. Defaults to `process.exit`. */
  exit?: (code: number) => void
}

const PAUSE = new Int32Array(new SharedArrayBuffer(4))

function readAllStdin(): string {
  const chunks: Buffer[] = []
  const buf = Buffer.alloc(65536)
  for (;;) {
    let n: number
    try {
      n = readSync(0, buf, 0, buf.length, null)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'EOF') return Buffer.concat(chunks).toString('utf8')
      if (code !== 'EAGAIN') throw e
      Atomics.wait(PAUSE, 0, 0, 50)
      continue
    }
    if (n === 0) return Buffer.concat(chunks).toString('utf8')
    chunks.push(Buffer.from(buf.subarray(0, n)))
  }
}

const usageError = (ctx: CliContext, name: string, message: string): number => {
  ctx.io.stderr(renderError(message, name))
  return EXIT.usage
}

/** A refusal as its exit code: 2 for what was typed, 1 for the state found. */
function refusal(ctx: CliContext, name: string, err: unknown): number {
  if (
    err instanceof ConfigError ||
    err instanceof DescriptorError ||
    err instanceof DescriptorLoadError ||
    err instanceof PackageError ||
    err instanceof UnknownPlugin ||
    err instanceof BadInput ||
    err instanceof SelectionError ||
    err instanceof BadAnswer ||
    err instanceof ConfigUsageError ||
    err instanceof StalePlan
  ) {
    return usageError(ctx, name, err.message)
  }
  ctx.io.stderr(renderError(errorText(err), name))
  return EXIT.error
}

/** What was typed cannot be run. */
class BadInput extends Error {
  override name = 'BadInput'
}

type ValuesOf<C> = C extends Cli<infer F> ? FlagValues<F> : never

type Parsed<T> =
  { status: 'ok'; values: T; positionals: string[] } | { status: 'done'; code: number }

function parseWith<F extends FlagSpec & typeof HELP_FLAGS>(
  cli: Cli<F>,
  name: string,
  argv: readonly string[],
  ctx: CliContext,
): Parsed<FlagValues<F>> {
  const parsed = cli.parse(argv, ctx.io)
  if (parsed.status === 'help') return { status: 'done', code: EXIT.ok }
  if (parsed.status === 'error')
    return { status: 'done', code: usageError(ctx, name, parsed.message) }
  if ((parsed.values as { help?: boolean }).help) {
    ctx.io.stdout(cli.help({}))
    return { status: 'done', code: EXIT.ok }
  }
  return parsed
}

type SweepValues = FlagValues<typeof SWEEP_FLAGS>

/** `f()`, or `missing(err)` when it found no home directory (`MISSING_BASE_DIR`). */
function orNoHome<T>(f: () => T, missing: (err: TieredDirsError) => T): T {
  try {
    return f()
  } catch (err) {
    if (err instanceof TieredDirsError && err.code === 'MISSING_BASE_DIR') return missing(err)
    throw err
  }
}

/**
 * The folders; undefined when there is no home directory to place them in.
 * Every command resolves them, even with `--config`, so each refuses a bad
 * folder variable alike; a missing home only matters where they are used.
 */
const resolveDirs = (ctx: CliContext): HostDirs | undefined =>
  orNoHome(
    () => hostDirs(ctx.env),
    () => undefined,
  )

/**
 * The config folder, from `dirs` or, when those could not all be placed, on
 * its own ({@link hostConfigDir}); undefined when there is no home for it
 * either.
 */
const resolveConfigDir = (ctx: CliContext, dirs: HostDirs | undefined): string | undefined =>
  dirs?.config ??
  orNoHome(
    () => hostConfigDir(ctx.env),
    () => undefined,
  )

const NO_HOME = `no home directory to place the folders in: set ${process.platform === 'win32' ? 'USERPROFILE' : 'HOME, XDG_CONFIG_HOME with XDG_STATE_HOME'}, or WORKSTATION_CLEANER_ROOT`

/**
 * The config: `--config`, which must exist unless the command `creates` it,
 * else `config.json` in the config folder if present. Its warnings name each
 * config that goes unread (see {@link unreadConfigs}), such as one under the
 * old name, each descriptor folder of the old name that holds descriptors, and
 * each variable of the old name that is set. Its `plugins` are not checked here: {@link findRun} checks
 * them against the run's plugins.
 */
function loadConfig(
  v: { config?: string | undefined },
  ctx: CliContext,
  configDir: string | undefined,
  { creates = false }: { creates?: boolean } = {},
): ReturnType<typeof readConfig> & { file: string; warnings: string[] } {
  const old = oldVariableWarnings(oldVariables(ctx.env))
  // The user descriptors come from the config folder with --config too (see sourcesFor).
  if (configDir !== undefined) {
    const now = descriptorsDir({ config: configDir })
    for (const d of unreadDescriptorFolders(ctx.env, now)) {
      old.push(`${d} is not read; descriptors are now read from ${now}`)
    }
  }
  if (v.config !== undefined) {
    const file = resolve(ctx.cwd, v.config)
    return { file, ...readConfig(file, { required: !creates, plugins: [] }), warnings: old }
  }
  if (configDir === undefined) throw new Error(NO_HOME)
  const file = configFile({ config: configDir })
  const unread = unreadConfigs(ctx.env, file).map(
    (u) => `${u} is not read; the config is now ${file}`,
  )
  return { file, ...readConfig(file, { plugins: [] }), warnings: [...old, ...unread] }
}

/**
 * Whether `a` and `b`, which need not exist, name one file. Case is left out on
 * the systems whose filesystem ignores it by default: a name that is not on disk
 * has no spelling of its own to compare.
 */
function sameName(a: string, b: string): boolean {
  const ignoresCase = process.platform === 'darwin' || process.platform === 'win32'
  const name = (path: string): string =>
    ignoresCase ? realAbove(path).toLowerCase() : realAbove(path)
  return name(a) === name(b)
}

/**
 * What to do when the only config is one that is not read (see
 * {@link unreadConfigs}), such as one under the old name; undefined when there
 * is one to read, none at all, or `--config` names another file than the default.
 */
function onlyUnread(
  v: { config?: string | undefined },
  ctx: CliContext,
  dirs: Pick<HostDirs, 'config'>,
): string | undefined {
  const file = configFile(dirs)
  const other = v.config !== undefined && !sameName(resolve(ctx.cwd, v.config), file)
  const unread = other ? [] : unreadConfigs(ctx.env, file)
  if (unread.length === 0 || existsSync(file)) return undefined
  const one = unread.length === 1
  return `${unread.join(' and ')} ${one ? 'is' : 'are'} not read, and there is no config at ${file}: move ${one ? 'the file' : 'one of them'} there, or ${v.config === undefined ? 'pass --config' : 'name another file with --config'}`
}

/**
 * Refuses a clean that would run without what the person set up (see
 * {@link loadConfig}): while a variable of the old name is set, while the only
 * config is one that is not read, or while the only user descriptors are in a
 * folder of the old name. Its ignore list, or a descriptor that replaces a
 * shipped one, would not apply, and a delete on the defaults could take what
 * it kept.
 *
 * @throws ConfigError when that is so
 */
function refuseUnread(
  v: { config?: string | undefined },
  ctx: CliContext,
  dirs: HostDirs | undefined,
): void {
  const old = oldVariables(ctx.env)
  if (old.length > 0) throw new ConfigError(oldVariablesRefusal(old))
  if (dirs === undefined) return
  const unread = onlyUnread(v, ctx, dirs)
  if (unread !== undefined) {
    throw new ConfigError(`${unread}; clean deletes nothing until then`)
  }
  // With --config too: the user descriptors still come from the config folder.
  const now = descriptorsDir(dirs)
  const stale = unreadDescriptorFolders(ctx.env, now)
  if (stale.length > 0 && !holdsDescriptors(now)) {
    const one = stale.length === 1
    throw new ConfigError(
      `${stale.join(' and ')} ${one ? 'is' : 'are'} not read, and there are no descriptors in ${now}: move ${one ? 'its descriptors' : 'the descriptors of one of them'} there; clean deletes nothing until then`,
    )
  }
}

/** Which plugins a run names: `--plugin` and `--skip-plugin`. */
interface Naming {
  want?: readonly string[] | undefined
  skip?: readonly string[] | undefined
}

/** Whether a run leaves out the plugin `name`: by flag, or without `--plugin`, by the config. */
const leftOut = (name: string, naming: Naming, config: Config): boolean =>
  naming.skip?.includes(name) === true ||
  (naming.want !== undefined && naming.want.length > 0
    ? !naming.want.includes(name)
    : disabledByConfig(name, config.plugins))

/** The warning for a package that did not load, as `status`, `plan` and `config` write it. */
const notLoaded = (f: PackageFailure): string => `${f.reason}; going on without ${f.name}`

/**
 * Refuses a `clean` that would run without a plugin whose package failed to
 * load, since its objections would be missing too.
 *
 * @throws BadInput when any failed
 */
function refuseFailed(failed: readonly PackageFailure[]): void {
  if (failed.length === 0) return
  const names = failed.map((f) => f.name).join(',')
  throw new BadInput(
    `${failed.map((f) => f.reason).join('; ')}; clean runs only with every plugin it would use, so fix it or pass --skip-plugin ${shellQuote(names)}`,
  )
}

/** Each `--descriptor`, as an absolute path. */
const flagDescriptors = (v: { descriptor: readonly string[] }, ctx: CliContext): string[] =>
  v.descriptor.map((f) => resolve(ctx.cwd, f))

/**
 * Where this run's descriptors come from: the shipped folder, the user's, and
 * each `--descriptor`. With `--config`, which needs no config directory, no
 * home to place it in means no user descriptors, with a warning.
 */
function sourcesFor(
  v: { config?: string | undefined; descriptor: readonly string[] },
  ctx: CliContext,
  deps: MainDeps,
  configDir: string | undefined,
): { sources: DescriptorSources; warnings: string[] } {
  const sources = { shipped: deps.shippedDescriptors, flag: flagDescriptors(v, ctx) }
  if (configDir !== undefined)
    return { sources: { ...sources, user: descriptorsDir({ config: configDir }) }, warnings: [] }
  if (v.config === undefined) throw new Error(NO_HOME)
  return { sources, warnings: [`no user descriptors: ${NO_HOME}`] }
}

/** What every command finds before it loads a package. */
interface Found {
  config: Config
  /** The file the config came from, for its errors. */
  path: string
  /** Whether that file exists; the defaults apply when it does not. */
  fileExists: boolean
  /** The questions of `setup` that file does not answer. */
  unanswered: QuestionKey[]
  /** The built-ins and the descriptors. */
  found: Loaded
  /** The config's entries with a `package`. */
  entries: readonly PackageEntry[]
  /** The config's `plugins` entries that name no plugin this run has. */
  unknown: string[]
  /**
   * Every plugin name this install has, as `recheck` takes it, whether this
   * run uses it or not: `deps.plugins` or the definitions found, the config's
   * package entries (loaded or not), and the descriptors that can't be used.
   */
  known: string[]
  /** What went wrong reading the config or finding the descriptors that does not stop the run. */
  warnings: string[]
}

/** {@link Found}, with the packages loaded. */
interface Loading extends Found {
  loaded: Loaded
  /** The packages that did not load. */
  failed: PackageFailure[]
}

/**
 * The built-ins and the descriptors, and the config checked against them, or
 * with `deps.plugins` the built-ins alone and no descriptor loaded. Runs no
 * package's code, so what it refuses is refused before any is imported.
 *
 * @param dirs - The folders, as the command resolved them once ({@link resolveDirs}).
 * @param opts.creates - The command writes the config, so a `--config` file need not exist yet.
 */
function findRun(
  v: { config?: string | undefined; descriptor: readonly string[] },
  ctx: CliContext,
  deps: MainDeps,
  dirs: HostDirs | undefined,
  opts: { creates?: boolean } = {},
): Found {
  const configDir = resolveConfigDir(ctx, dirs)
  const read = loadConfig(v, ctx, configDir, opts)
  const { config, file: path } = read
  const entries = packageEntries(config.plugins)
  const from = deps.plugins === undefined ? sourcesFor(v, ctx, deps, configDir) : undefined
  const found: Loaded =
    from === undefined
      ? { definitions: BUILT_IN_PLUGINS, packages: [], descriptors: [], problems: [] }
      : findPlugins(from.sources, {}, { loaded: [], entries })
  checkPlugins(config, path, found.definitions)
  const known = new Set([
    ...(deps.plugins?.map((p) => p.name) ?? found.definitions.map((d) => d.name)),
    ...entries.map((e) => e.name),
    ...found.problems.map((p) => p.name),
  ])
  return {
    config,
    path,
    fileExists: read.fileExists,
    unanswered: unanswered(read.raw),
    found,
    entries,
    unknown: Object.keys(config.plugins).filter((n) => !known.has(n)),
    known: [...known],
    warnings: [...read.warnings, ...(from?.warnings ?? [])],
  }
}

/**
 * `run` with its packages loaded and their entries checked against their
 * settings. A package the run leaves out is not loaded, nor any with
 * `deps.plugins`.
 */
async function loadRun(
  run: Found,
  naming: Naming,
  ctx: CliContext,
  deps: MainDeps,
): Promise<Loading> {
  const used =
    deps.plugins === undefined
      ? run.entries.filter((e) => !leftOut(e.name, naming, run.config))
      : []
  const packages = await loadPackages(used, deps.packageRoots ?? packageRoots(ctx.env))
  checkPlugins(
    run.config,
    run.path,
    packages.loaded.map((p) => p.definition),
  )
  return { ...run, loaded: withPackages(run.found, packages.loaded), failed: packages.failed }
}

const unknownMessage = (unknown: readonly string[]): string =>
  `config names no plugin ${unknown.join(', ')}; a descriptor of that name is not loaded`

/** `s` with `warnings` ahead of its own. */
const withWarnings = <S extends { warnings: readonly string[] }>(s: S, warnings: string[]): S => ({
  ...s,
  warnings: [...warnings, ...s.warnings],
})

/**
 * The config and the plugins this run uses: {@link findRun}, then
 * {@link loadRun}, each built from its entry (or `deps.plugins`), then chosen
 * by flag, the descriptors behind those plugins, every descriptor loaded,
 * and what to warn of.
 * A descriptor that can't be used stops the run unless the run leaves its
 * name out. A config entry that names no plugin stops the run when
 * `opts.strict`. `failed` are the packages that did not load or build, which
 * the run goes without.
 *
 * @param opts.archive - `clean --archive`'s options, passed to the shipped git plugin.
 * @param opts.dirs - The folders, as the command resolved them once ({@link resolveDirs}).
 */
async function setUp(
  v: SweepValues,
  ctx: CliContext,
  deps: MainDeps,
  opts: { dirs: HostDirs | undefined; strict?: boolean; archive?: ArchiveOptions | undefined },
): Promise<{
  config: Config
  /** The questions of `setup` the config does not answer. */
  unanswered: QuestionKey[]
  plugins: Plugin[]
  /** The descriptor plugins this run uses, as a plan records them. */
  descriptors: DescriptorRecord[]
  /** Every descriptor this run loaded, used or not. */
  loaded: readonly LoadedDescriptor[]
  failed: PackageFailure[]
  warnings: string[]
  unknown: string[]
  known: string[]
}> {
  const naming = { want: v.plugin, skip: v.skipPlugin }
  const run = findRun(v, ctx, deps, opts.dirs)
  const { config, found, entries, unknown } = run
  const warnings = [...run.warnings]
  if (unknown.length > 0) {
    if (opts.strict === true) {
      const have = [...(deps.plugins ?? found.definitions), ...entries]
        .map((d) => d.name)
        .join(', ')
      throw new BadInput(
        `${unknownMessage(unknown)}; correct the name (have ${have}), give the descriptor of that name with --descriptor, or remove the entry from the config`,
      )
    }
    warnings.push(unknownMessage(unknown))
  }
  for (const p of found.problems) {
    if (!leftOut(p.name, naming, config)) throw p.error
    warnings.push(`${p.error.message}; this run leaves ${p.name} out`)
  }
  const loading = await loadRun(run, naming, ctx, deps)
  const plugins = pluginsFor(v, loading, deps, ctx, opts.archive)
  const names = new Set(plugins.map((p) => p.name))
  return {
    config,
    unanswered: run.unanswered,
    plugins,
    descriptors: loading.loaded.descriptors
      .filter((d) => names.has(d.name))
      .map(({ name, source, path, sha256 }) => ({ name, source, path, sha256 })),
    loaded: loading.loaded.descriptors,
    failed: loading.failed,
    warnings,
    unknown,
    known: run.known,
  }
}

/**
 * Every plugin, enabled or not: the definitions built from the config, or
 * `deps.plugins`. A package's plugin that fails to build is added to
 * `loading.failed` and left out.
 *
 * @param git Built in place of the shipped `git` definition, as `--worktrees`
 *   and `--branches` give it.
 */
function allPlugins(
  loading: Loading,
  deps: MainDeps,
  ctx: CliContext,
  git: PluginDefinition = gitDefinition,
): readonly Plugin[] {
  const { config, failed } = loading
  const { definitions } = loading.loaded
  const build = (d: PluginDefinition): Plugin[] => {
    try {
      return [
        d.create({
          ...resolveSettings(d.name, config.plugins[d.name] ?? {}, config, definitions),
          env: ctx.env,
          kit: pluginKit(d.name, { env: ctx.env }),
        }),
      ]
    } catch (err) {
      if (!(err instanceof PackageLoadError) || !isPackaged(d)) throw err
      failed.push(err.failure)
      return []
    }
  }
  return deps.plugins ?? definitions.map((d) => (d.name === git.name ? git : d)).flatMap(build)
}

/**
 * The plugins this run uses: {@link allPlugins}, then chosen by flag and the
 * config.
 *
 * @param archive - `clean --archive`'s options, passed to the shipped git plugin.
 * @throws BadInput when `--plugin` names a package that failed
 */
function pluginsFor(
  v: SweepValues,
  loading: Loading,
  deps: MainDeps,
  ctx: CliContext,
  archive?: ArchiveOptions,
): Plugin[] {
  const { config, entries, failed } = loading
  // As repo-cleaner's --worktrees and --branches; remote branches are repo-cleaner's alone.
  const only: Kind[] =
    v.worktrees === v.branches ? ['worktree', 'branch'] : v.worktrees ? ['worktree'] : ['branch']
  const git =
    deps.plugins === undefined ? gitDefinitionWith({ sweep: { only }, archive }) : undefined
  const all = allPlugins(loading, deps, ctx, git)
  const named = v.plugin ?? []
  const broken = failed.find((f) => named.includes(f.name))
  if (broken !== undefined) throw new BadInput(broken.reason)
  // Names `--skip-plugin` may give that have no plugin: packages not loaded, and descriptors that can't be used.
  const absent = [...entries, ...loading.loaded.problems].filter(
    (e) => !named.includes(e.name) && !all.some((p) => p.name === e.name),
  )
  // Only for its refusal of a name no plugin has; which run is {@link leftOut}'s to say.
  selectPlugins<Pick<Plugin, 'name'>>([...all, ...absent], v.plugin, v.skipPlugin)
  const naming = { want: v.plugin, skip: v.skipPlugin }
  return all.filter((p) => !leftOut(p.name, naming, config))
}

/** `enabled: false` in the config leaves a plugin out. */
const enabled = (name: string, config: Config): boolean => !disabledByConfig(name, config.plugins)

/**
 * The home folder `~` stands for in ids, `--pick` and `--spare`, and that no
 * root may be or hold: {@link tildeHome}'s, with no trailing slash; '' when
 * there is none, so ids are shown as they are.
 */
const homeOf = (ctx: CliContext): string =>
  orNoHome(
    () => homeFrom(hostHome(ctx.env)),
    () => '',
  )

/** `id` with the home folder after its `<kind>:`, as `home` spells it or by its real path, written `~`, as the text output shows it. */
export function tildeId(id: string, home: string): string {
  const colon = id.indexOf(':')
  const rest = id.slice(colon + 1)
  if (colon < 0 || home === '' || home === '/') return id
  const under = [home, realOr(home)].find(
    (h) => h !== '/' && (rest === h || rest.startsWith(`${h}/`) || rest.startsWith(`${h}:`)),
  )
  return under === undefined ? id : `${id.slice(0, colon + 1)}~${rest.slice(under.length)}`
}

/** `entry`, as typed to `--pick` or `--spare`, with a `~` at its start or right after `<kind>:` taken as the home folder. */
export function untildeId(entry: string, home: string): string {
  const colon = entry.indexOf(':')
  const at = entry === '~' || entry.startsWith('~/') ? 0 : colon + 1
  const rest = entry.slice(at)
  const tilde = rest === '~' || rest.startsWith('~/') || rest.startsWith('~:')
  return tilde && (at === 0 || colon > 0) ? `${entry.slice(0, at)}${home}${rest.slice(1)}` : entry
}

/**
 * `entry`, as typed to `--spare`, with `~` taken as the home folder both as
 * `home` spells it and by its real path, when the two differ: a candidate's
 * path may be either, and a spare that matches neither would let it be deleted.
 */
export function untildeSpare(entry: string, home: string): string[] {
  const given = untildeId(entry, home)
  const real = untildeId(entry, realOr(home))
  return given === real ? [given] : [given, real]
}

/**
 * `entry`, as typed to `--pick`, with `~` taken as the home folder in the
 * spelling (as {@link untildeSpare} gives them) that names one of `cs`: a
 * pick that names none is dropped, so only one is kept.
 */
export function untildePick(entry: string, home: string, cs: readonly Candidate[]): string {
  const forms = untildeSpare(entry, home)
  return forms.find((id) => cs.some((c) => c.id === id)) ?? forms[0]!
}

/**
 * Which plugins that read state outside the home folder run although the
 * run's home is not the account's own: those `--plugin` names (`want`) and
 * those the config sets `outsideHome: true` for; and the account's home, when
 * `deps` gives one.
 */
const homeGuard = (
  want: readonly string[] | undefined,
  config: Config,
  deps: MainDeps,
): Pick<RunCtx, 'outsideHome' | 'accountHome'> => ({
  outsideHome: [
    ...new Set([
      ...(want ?? []),
      ...Object.keys(config.plugins).filter((name) => outsideHomeByConfig(name, config.plugins)),
    ]),
  ],
  ...(deps.accountHome === undefined ? {} : { accountHome: deps.accountHome }),
})

function contextFor(
  targets: readonly string[],
  config: Config,
  ctx: CliContext,
  allow: readonly string[],
  ignore: readonly string[],
  guard: Pick<RunCtx, 'outsideHome' | 'accountHome'>,
): RunCtx {
  const chosen =
    targets.length > 0 ? targets : config.targets.length > 0 ? config.targets : [ctx.cwd]
  const home = homeOf(ctx)
  return {
    cwd: ctx.cwd,
    targets: chosen.map((t) => resolve(ctx.cwd, expandHome(t, targetHome(ctx)))),
    targetsGiven: targets.length > 0 || config.targets.length > 0,
    // With no home, the core falls back to the process's for the roots it refuses.
    ...(home === '' ? {} : { home }),
    ...guard,
    allow,
    ignore: ignoreFor(config, ignore, ctx),
    agentFolders: agentFoldersFor(config, ctx),
  }
}

/**
 * The home `~` stands for: the one the folders are built on, so an ignore entry
 * under `~` covers the folder it names. Looked up only for a path that starts
 * with `~`; with no home, that path is refused rather than read some other way.
 */
const tildeHome = (ctx: CliContext) => (): string =>
  orNoHome(
    () => hostHome(ctx.env),
    (err) => {
      throw new Error(`cannot expand \`~\`: ${err.message}`)
    },
  )

/**
 * The home `~` stands for in a target: {@link tildeHome}'s, except that a
 * `HOME` (`USERPROFILE` on Windows) set to an empty or relative value is
 * refused, where an ignore entry takes the OS account's home. A target is
 * swept, so `~/dev` there must not become the account's real `~/dev`.
 */
const targetHome = (ctx: CliContext) => (): string => {
  const home = tildeHome(ctx)()
  const name = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  const given = ctx.env[name]
  if (given !== undefined && given !== home) {
    throw new Error(
      `cannot expand \`~\` in a target: ${name} is ${JSON.stringify(given)}, not an absolute path; set it to one, or give the target in full`,
    )
  }
  return home
}

/** The config's ignore list with `extra` (`--ignore`) added, as absolute paths. */
const ignoreFor = (config: Config, extra: readonly string[], ctx: CliContext): string[] =>
  ignorePaths([...config.ignore, ...extra], ctx.cwd, tildeHome(ctx))

/** The config's agent folders, as absolute paths by the ignore list's rules; the core adds the built-in ones. */
const agentFoldersFor = (config: Config, ctx: CliContext): string[] =>
  ignorePaths(config.agentFolders, ctx.cwd, tildeHome(ctx))

/** The lines as one control-stripped block, or nothing for no lines. */
const block = (lines: readonly string[]): string =>
  lines.length === 0 ? '' : stripControls(lines.join('\n'), { newline: true }) + '\n'

const nothingFound = (s: { candidates: readonly Candidate[] }): boolean => s.candidates.length === 0

function writeWarnings(ctx: CliContext, name: string, warnings: readonly string[]): void {
  for (const w of warnings) ctx.io.stderr(renderError(w, name))
}

/** How a plugin left out for the home is run on `status`, `plan` and `clean`. */
const outsideHomeHint = (name: string): string =>
  `; set plugins.${oneLine(name)}.outsideHome: true in the config to run it, or name it in --plugin with every other plugin to run (--plugin runs only those)`

/** How a plugin left out for the home is run, for `plugins`, which takes no `--plugin`. */
const outsideHomeConfigHint = (name: string): string =>
  `; set plugins.${oneLine(name)}.outsideHome: true in the config to run it`

/** `s.notes`, each note of a plugin left out for the home followed by how to run it. */
const notesOf = (s: Pick<Survey, 'notes' | 'guarded'>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(s.notes).map(([name, note]) => [
      name,
      s.guarded.includes(name) ? note + outsideHomeHint(name) : note,
    ]),
  )

/** The survey's warnings, then each plugin's `detect` note as `<plugin>: <note>`. */
const surveyWarnings = (s: Pick<Survey, 'warnings' | 'notes' | 'guarded'>): string[] => [
  ...s.warnings,
  ...Object.entries(notesOf(s)).map(([plugin, note]) => `${plugin}: ${note}`),
]

/** What a candidate would do by default, with nothing allowed. */
function standing(c: Candidate, os: readonly Objection[]): 'delete' | 'review' | 'refused' {
  const mine = os.filter((o) => o.candidate === c.id)
  if (mine.some((o) => o.level === 'refuse')) return 'refused'
  if (mine.some((o) => o.level === 'protest') || c.held === true) return 'review'
  return 'delete'
}

const COST_WIDTH = Math.max(...COST_DESCRIPTIONS.map((c) => c.length))

function renderCandidates(
  cs: readonly Candidate[],
  os: readonly Objection[],
  all: boolean,
  home: string,
): string {
  const lines: string[] = []
  for (const c of cs) {
    const how = standing(c, os)
    if (how === 'refused' && !all) continue
    const cost = (c.costDescription ?? '-').padEnd(COST_WIDTH)
    lines.push(`  ${how.padEnd(7)} ${cost} ${tildeId(c.id, home)}`, `          ${c.why}`)
    for (const o of os.filter((x) => x.candidate === c.id)) {
      lines.push(`          ${o.level} ${o.code} (${o.by}): ${o.reason}`)
    }
  }
  return block(lines)
}

/** That a run with no targets, typed or set, looked in the folder it started in, and how to set them. */
const noTargetsLine = (ctx: CliContext, config: string | undefined): string =>
  `no targets are set, so this run used the folder you are in, ${pathLine(ctx.cwd)}; to choose them, run ${NAME} setup${configFlag(config)}`

async function runStatus(
  argv: readonly string[],
  ctx: CliContext,
  deps: MainDeps,
): Promise<number> {
  const name = `${NAME} status`
  const parsed = parseWith(statusCli(), name, argv, ctx)
  if (parsed.status === 'done') return parsed.code
  const v = parsed.values
  let s: Survey
  let warnings: string[]
  let open: QuestionKey[]
  let hint: string[] = []
  try {
    const dirs = resolveDirs(ctx)
    const run = await setUp(v, ctx, deps, { dirs })
    warnings = [...run.warnings, ...run.failed.map(notLoaded)]
    open = run.unanswered
    // With only a config that is not read, `setup` refuses too, and the warnings say what to do.
    const settable = dirs === undefined || onlyUnread(v, ctx, dirs) === undefined
    if (open.includes('targets') && parsed.positionals.length === 0 && settable) {
      hint = [noTargetsLine(ctx, v.config)]
    }
    s = await survey(
      run.plugins,
      contextFor(
        parsed.positionals,
        run.config,
        ctx,
        [],
        v.ignore,
        homeGuard(v.plugin, run.config, deps),
      ),
    )
  } catch (err) {
    return refusal(ctx, name, err)
  }
  const ignored = s.ctx.ignore ?? []
  if (v.format === 'json') {
    ctx.io.stdout(
      `${JSON.stringify({ plugins: s.plugins.map((p) => p.name), ignore: ignored, warnings: [...warnings, ...s.warnings], notes: notesOf(s), unanswered: open, candidates: s.candidates, objections: s.objections }, null, 2)}\n`,
    )
  } else {
    writeWarnings(ctx, name, [...warnings, ...surveyWarnings(s), ...hint])
    ctx.io.stdout(
      `plugins: ${s.plugins.map((p) => p.name).join(', ') || '(none)'}\n` +
        (ignored.length > 0 ? `ignoring: ${ignored.join(', ')}\n` : '') +
        renderCandidates(s.candidates, s.objections, v.allRows, homeOf(ctx)),
    )
  }
  return nothingFound(s) ? EXIT_NOTHING_TO_SWEEP : EXIT.ok
}

/** What `config` reads: the JSON document `--format json` prints, each plugin's setting rows, and what to warn of. */
export interface ConfigReport {
  document: {
    file: string
    fileExists: boolean
    targets: readonly string[]
    ignore: readonly string[]
    agentFolders: readonly string[]
    defaultAgentFolders: readonly string[]
    idleHours: number | null
    plugins: Record<string, Record<string, unknown>>
    partIdleHours: Record<string, unknown>
    packages: Array<{ name: string; package: string; version: string | null; path: string }>
  }
  /** Each plugin's settings: value, default, where it came from and what it means. */
  settings: Record<string, SettingRow[]>
  warnings: string[]
}

/**
 * The config and every plugin's effective settings, as `config` prints them.
 * Throws what `config` refuses with.
 */
export async function configReport(
  v: { config?: string | undefined; descriptor: readonly string[] },
  ctx: CliContext,
  deps: MainDeps = {},
): Promise<ConfigReport> {
  const found = findRun(v, ctx, deps, resolveDirs(ctx))
  // Every package the config names, disabled or not, so its settings are printed and checked.
  const every = { want: found.entries.map((e) => e.name) }
  const loading = await loadRun(found, every, ctx, deps)
  const { config, unknown, failed, warnings, path: file, fileExists } = loading
  const { definitions, packages, problems } = loading.loaded
  // Only the plugins a run would build: with `deps.plugins`, a built-in's section would contradict the warning.
  const known = new Set(loading.known)
  const settings = effectiveSettings(
    config.plugins,
    config,
    definitions.filter((d) => known.has(d.name)),
  )
  const values = Object.fromEntries(
    Object.entries(settings).map(([n, rows]) => [
      n,
      Object.fromEntries(rows.map((r) => [r.key, r.value])),
    ]),
  )
  // Each a list, since two parts may have one name.
  const parts = Object.fromEntries(
    Object.entries(settings).flatMap(([n, rows]) =>
      rows.flatMap((r) => (r.parts === undefined ? [] : [[n, r.parts]])),
    ),
  )
  return {
    document: {
      file,
      fileExists,
      targets: config.targets,
      ignore: config.ignore,
      agentFolders: config.agentFolders,
      defaultAgentFolders: DEFAULT_AGENT_FOLDERS,
      idleHours: config.idleHours ?? null,
      plugins: values,
      partIdleHours: parts,
      packages: packages.map((p) => ({
        name: p.name,
        package: p.package,
        version: p.version ?? null,
        path: p.path,
      })),
    },
    settings,
    warnings: [
      ...warnings,
      ...problems.map((p) => p.error.message),
      ...(unknown.length > 0 ? [unknownMessage(unknown)] : []),
      ...failed.map(notLoaded),
    ],
  }
}

async function runConfig(
  argv: readonly string[],
  ctx: CliContext,
  deps: MainDeps,
): Promise<number> {
  if (argv[0] === 'set') return runConfigSet(argv.slice(1), ctx, deps)
  if (argv[0] === 'unset') return runConfigUnset(argv.slice(1), ctx, deps)
  const name = `${NAME} config`
  const parsed = parseWith(configCli(), name, argv, ctx)
  if (parsed.status === 'done') return parsed.code
  const v = parsed.values
  try {
    const report = await configReport(v, ctx, deps)
    writeWarnings(ctx, name, report.warnings)
    const { settings } = report
    const { file, fileExists, packages } = report.document
    const config = report.document
    if (v.format === 'json') {
      ctx.io.stdout(JSON.stringify(report.document, null, 2) + '\n')
      return EXIT.ok
    }
    const list = (xs: readonly string[]): string => (xs.length > 0 ? xs.join(', ') : '(none)')
    const lines = [
      `file: ${stripControls(file)}${fileExists ? '' : '  (not found: defaults)'}`,
      `targets: ${list(config.targets)}`,
      `ignore: ${list(config.ignore)}`,
      `agentFolders: ${list(config.agentFolders)}  (always also ${DEFAULT_AGENT_FOLDERS.join(', ')})`,
      `idleHours: ${config.idleHours ?? '(not set)'}`,
    ]
    for (const [n, rows] of Object.entries(settings)) {
      const pkg = packages.find((p) => p.name === n)
      lines.push(
        '',
        pkg === undefined
          ? `plugins.${n}`
          : `plugins.${n}  from ${pkg.package}${pkg.version === null ? '' : ` ${pkg.version}`} at ${pkg.path}`,
      )
      for (const r of rows) {
        lines.push(
          `  ${r.key} = ${JSON.stringify(r.value)}  (${r.source === 'shared' ? 'idleHours' : r.source})  ${r.description}`,
        )
        for (const p of r.parts ?? []) lines.push(`    ${p.part}: ${r.key} = ${p.idleHours}`)
      }
    }
    ctx.io.stdout(block(lines))
  } catch (err) {
    return refusal(ctx, name, err)
  }
  return EXIT.ok
}

const ANSWERS_FLAG = '--answers <file>'

/** ` --config <file>` for a command the person is told to run next, when they named one. */
const configFlag = (config: string | undefined): string =>
  config === undefined ? '' : ` --config ${shellQuote(config)}`

const NO_TERMINAL_FOR_SETUP = `there is no terminal to ask on: --format json prints the questions, and ${ANSWERS_FLAG} saves the answers`

/** {@link writeConfig}'s conflict, told for the person who ran the command. */
function writeOrExplain(
  file: ConfigFile,
  changes: readonly ConfigChange[],
  plugins: readonly PluginDefinition[],
): boolean {
  try {
    return writeConfig(file, changes, plugins)
  } catch (err) {
    if (!(err instanceof WriteConflictError)) throw err
    throw new Error(`${file.path} changed while this ran, so nothing was saved; run it again`, {
      cause: err,
    })
  }
}

/**
 * The config file a command is about to change, with the config and plugins
 * found, and what to warn of.
 *
 * @throws ConfigError while the only config is one that is not read: once
 *   there is one here, `clean` no longer stops for the other
 */
function openForChange(
  v: { config?: string | undefined },
  ctx: CliContext,
  deps: MainDeps,
  opts: { command: string; creates: boolean },
): { run: Found; file: ConfigFile; warnings: string[] } {
  const dirs = resolveDirs(ctx)
  const unread = dirs === undefined ? undefined : onlyUnread(v, ctx, dirs)
  if (unread !== undefined) {
    throw new ConfigError(`${unread}; ${opts.command} saves nothing until then`)
  }
  const run = findRun({ ...v, descriptor: [] }, ctx, deps, dirs, opts)
  const warnings = [
    ...run.warnings,
    ...run.found.problems.map((p) => p.error.message),
    ...(run.unknown.length > 0 ? [unknownMessage(run.unknown)] : []),
  ]
  return { run, file: openConfig(run.path), warnings }
}

/**
 * The plugins `run` has, for a change of `key` to `value`, undefined to remove
 * it. A package is loaded only when the change needs its schema: for a setting
 * of its own, and to switch it on, since every run then checks its whole entry.
 * So one that breaks on loading can be switched off without running it. Why it
 * did not load is said.
 */
async function installFor(
  { key, value }: { key: string; value?: unknown },
  command: string,
  run: Found,
  ctx: CliContext,
  deps: MainDeps,
): Promise<Install> {
  const [first, name, ...rest] = key.split('.')
  const setting = rest.join('.')
  const ofPackage = first === 'plugins' && run.entries.some((e) => e.name === name)
  const switchesOn = value === true || value === undefined
  const needsNone = setting === 'enabled' ? !switchesOn : ['', 'package'].includes(setting)
  if (!ofPackage || needsNone) {
    return {
      definitions: run.found.definitions,
      unusable: [...run.found.problems, ...run.entries].map((p) => p.name),
    }
  }
  const { loaded, failed } = await loadRun(run, { want: [name!] }, ctx, deps)
  writeWarnings(
    ctx,
    command,
    failed.map((f) => f.reason),
  )
  return { definitions: loaded.definitions, unusable: failed.map((f) => f.name) }
}

/** The home `~` stands for in the folders of the setting `key`, as a run reads them. */
const settingHome = (key: string, ctx: CliContext) =>
  key === 'targets' ? targetHome(ctx) : tildeHome(ctx)

async function runConfigSet(
  argv: readonly string[],
  ctx: CliContext,
  deps: MainDeps,
): Promise<number> {
  const name = `${NAME} config set`
  const parsed = parseWith(configSetCli(), name, argv, ctx)
  if (parsed.status === 'done') return parsed.code
  const [key, typed] = parsed.positionals
  if (key === undefined || typed === undefined) {
    return usageError(ctx, name, 'name one setting and its value, such as idleHours 48')
  }
  try {
    const { run, file, warnings } = openForChange(parsed.values, ctx, deps, {
      command: 'config set',
      creates: true,
    })
    writeWarnings(ctx, name, warnings)
    const value = parseConfigValue(typed)
    const install = await installFor({ key, value }, name, run, ctx, deps)
    const change = { path: settingPath(key, install), value }
    checkChange(file, change, install, { expand: settingHome(key, ctx) })
    const wrote = writeOrExplain(file, [change], install.definitions)
    ctx.io.stdout(
      block([
        wrote
          ? savedLine({ key, value: change.value }, file.path)
          : `Nothing to save: ${file.path} has ${key} = ${JSON.stringify(change.value)} already`,
      ]),
    )
  } catch (err) {
    return refusal(ctx, name, err)
  }
  return EXIT.ok
}

async function runConfigUnset(
  argv: readonly string[],
  ctx: CliContext,
  deps: MainDeps,
): Promise<number> {
  const name = `${NAME} config unset`
  const parsed = parseWith(configUnsetCli(), name, argv, ctx)
  if (parsed.status === 'done') return parsed.code
  const [key] = parsed.positionals
  if (key === undefined) return usageError(ctx, name, 'name one setting, such as idleHours')
  try {
    const { run, file, warnings } = openForChange(parsed.values, ctx, deps, {
      command: 'config unset',
      creates: false,
    })
    writeWarnings(ctx, name, warnings)
    const install = await installFor({ key }, name, run, ctx, deps)
    const change = { path: removablePath(key, install, file.raw) }
    if (!getIn(file.raw, change.path).found) {
      throw new Error(`${key} is not set in ${file.path}`)
    }
    checkChange(file, change, install, { expand: settingHome(key, ctx) })
    writeOrExplain(file, [change], install.definitions)
    ctx.io.stdout(block([`Removed ${key} from ${file.path}`]))
  } catch (err) {
    return refusal(ctx, name, err)
  }
  return EXIT.ok
}

/** The JSON object `--answers` names, `-` for stdin. */
function readAnswers(named: string, ctx: CliContext, deps: MainDeps): Record<string, unknown> {
  const source = named === '-' ? 'stdin' : resolve(ctx.cwd, named)
  let answers: unknown
  try {
    answers = JSON.parse(
      named === '-' ? (deps.readStdin ?? readAllStdin)() : readFileSync(source, 'utf8'),
    )
  } catch (err) {
    throw new BadInput(`cannot read the answers in ${source}: ${errorText(err)}`)
  }
  if (!isObject(answers)) {
    throw new BadInput(`the answers in ${source} are not a JSON object with a value per key`)
  }
  return answers
}

/** The answers `--answers` gave, with what `setup` says when none of them is new. */
const givenAnswers = (
  answers: Answer[],
  file: ConfigFile,
): { answers: Answer[]; none: string } => ({
  answers,
  none:
    answers.length === 0
      ? 'No answers given, so nothing was saved'
      : `Nothing to save: ${file.path} has these answers already`,
})

/** The answers the person gives and says yes to saving; none when they do not, with what `setup` then says. */
function askAnswers(
  file: ConfigFile,
  config: Config,
  v: { all?: boolean | undefined; config?: string | undefined },
  places: Places,
  ctx: CliContext,
  prompts: Prompts,
): { answers: Answer[]; none: string } {
  const open = unanswered(file.raw)
  const keys = v.all ? QUESTION_KEYS : open
  if (keys.length === 0) {
    return {
      answers: [],
      none: `Nothing left to ask; ${NAME} setup --all${configFlag(v.config)} asks again`,
    }
  }
  const say = (line: string): void => ctx.io.stderr(block([line]))
  const answers = keys.flatMap((key) => {
    const current = open.includes(key) ? undefined : config[key]
    const value = askFolders(key, current, prompts, places, say)
    return value === undefined ? [] : [{ key, value }]
  })
  for (const { key, value } of answers) {
    say(`${key} will be:${value.length === 0 ? ' none' : ''}`)
    for (const folder of value) say(`  ${folder}`)
  }
  const names = answers.map((a) => a.key).join(' and ')
  const save = answers.length > 0 && prompts.yesNo(`Save ${names} to ${file.path}?`)
  return { answers: save ? answers : [], none: 'Nothing saved' }
}

async function runSetup(argv: readonly string[], ctx: CliContext, deps: MainDeps): Promise<number> {
  const name = `${NAME} setup`
  const parsed = parseWith(setupCli(), name, argv, ctx)
  if (parsed.status === 'done') return parsed.code
  const v = parsed.values
  const asks = v.answers === undefined && v.format !== 'json'
  if (v.all && !asks) {
    return usageError(ctx, name, '--all is for the terminal; drop it, or --format and --answers')
  }
  if (asks && deps.prompts === undefined && !canPrompt()) {
    return usageError(ctx, name, NO_TERMINAL_FOR_SETUP)
  }
  try {
    const { run, file, warnings } = openForChange(v, ctx, deps, { command: 'setup', creates: true })
    if (v.answers === undefined && !asks) {
      ctx.io.stdout(`${JSON.stringify(questionsDocument(file, warnings), null, 2)}\n`)
      return EXIT.ok
    }
    writeWarnings(ctx, name, warnings)
    const places: Places = { expand: targetHome(ctx), home: homeOf(ctx) }
    const { answers, none } =
      v.answers === undefined
        ? askAnswers(
            file,
            run.config,
            v,
            places,
            ctx,
            deps.prompts ?? terminalPrompts({ flag: ANSWERS_FLAG }),
          )
        : givenAnswers(checkAnswers(readAnswers(v.answers, ctx, deps), places), file)
    const changed = answers.filter((a) => !isDeepStrictEqual(file.raw[a.key], a.value))
    writeOrExplain(
      file,
      changed.map((a) => ({ path: [a.key], value: a.value })),
      run.found.definitions,
    )
    const saved = changed.map((a) => a.key)
    if (v.format === 'json') {
      const unchanged = answers.map((a) => a.key).filter((k) => !saved.includes(k))
      ctx.io.stdout(
        `${JSON.stringify({ version: 1, file: file.path, saved, unchanged }, null, 2)}\n`,
      )
      return EXIT.ok
    }
    ctx.io.stdout(
      block(
        changed.length === 0
          ? [none]
          : [
              ...changed.map((a) => savedLine(a, file.path)),
              ...(asks ? [`Next: ${NAME} status${configFlag(v.config)}`] : []),
            ],
      ),
    )
  } catch (err) {
    return refusal(ctx, name, err)
  }
  return EXIT.ok
}

/** One of a descriptor's variables, as `workstation-cleaner plugins` shows it. */
export type VarRow = Omit<VarValue, 'from'> & {
  name: string
  /** The source that gave it, such as `config`, `env GOPATH` or `value`; null when none did. */
  from: string | null
}

/** One row of `workstation-cleaner plugins`. */
export interface PluginRow {
  name: string
  /** Where the plugin came from: `built-in`, a `package` the config names, the folder a descriptor was read from (`flag` is `--descriptor`), or `given` by the program that calls `main`. */
  source: 'built-in' | 'package' | 'given' | DescriptorSource
  /** See `LoadedDescriptor.replaces` in `./descriptor/load.ts`. */
  replaces?: { source: DescriptorSource; path: string }
  enabled: boolean
  detected: boolean
  /** Why it does not run: `plugins.<name>.enabled is false`, the `reason` `inspect` gave, or why its descriptor can't be used. Null when it is detected, or `detect` answered no. */
  reason: string | null
  /** Where it may delete besides the targets; empty, the targets alone. */
  roots: readonly string[]
  /** Why `roots` is empty though the plugin has a `roots` hook: `rootsFailed` from `inspect`; null otherwise. */
  rootsFailed: string | null
  /** The roots among `roots` that may be deleted themselves (`{ path, self: true }`). */
  selfRoots: readonly string[]
  /** The note its `detect` gave, whether it is detected or not; null when it gave none. */
  note: string | null
  /** A descriptor's variables as its `detect` gave them; empty for a plugin that has none, or when `detect` did not finish. */
  vars: readonly VarRow[]
}

/** A {@link PluginRow}'s `reason` for a plugin the config switches off. */
const disabledReason = (name: string): string => `plugins.${name}.enabled is false`

/**
 * The row of a plugin that was not built, a descriptor that can't be used or a
 * package that did not load: not detected, with `why` as the reason, or
 * disabled as any plugin is.
 */
const absentRow = (
  name: string,
  source: PluginRow['source'],
  on: boolean,
  why: string,
): PluginRow => ({
  name,
  source,
  enabled: on,
  detected: false,
  reason: on ? why : disabledReason(name),
  roots: [],
  rootsFailed: null,
  selfRoots: [],
  note: null,
  vars: [],
})

const varRows = (vars: Vars | undefined): VarRow[] =>
  Object.entries(vars ?? {}).map(([name, x]) => ({ name, ...x, from: x.from ?? null }))

/**
 * `${NAME} = <folder>  from <source> (tried <source>: <why it gave none>; …)`,
 * without `from` when the plugin named no source, or `has no value (tried …)`
 * when no source gave one.
 */
function varLine(x: VarRow, width: number): string {
  const tried =
    x.tried.length === 0
      ? ''
      : ` (tried ${x.tried.map((t) => `${oneLine(t.source)}: ${oneLine(t.failed)}`).join('; ')})`
  const from = x.from === null ? '' : `  from ${oneLine(x.from)}`
  const said = x.value === null ? `has no value${tried}` : `= ${pathLine(x.value)}${from}${tried}`
  return `    ${`\${${oneLine(x.name)}}`.padEnd(width + 3)}  ${said}`
}

/** `roots: <root> (itself too), …`, or `none, the targets alone (<why>)` when it has none. */
function rootsText(r: PluginRow): string {
  const roots = r.roots.map(
    (root) => pathLine(root) + (r.selfRoots.includes(root) ? ' (itself too)' : ''),
  )
  if (roots.length > 0) return `roots: ${roots.join(', ')}`
  const why = r.rootsFailed === null ? '' : ` (${oneLine(r.rootsFailed)})`
  return `roots: none, the targets alone${why}`
}

/** `text` on one line, so a plugin's own words cannot split a row: each run of whitespace is one space. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** `path` on one line; it keeps its spaces, as only a line break would split a row. */
const pathLine = (path: string): string => path.replace(/[\r\n]+/g, ' ')

/** How to run a disabled plugin; `plugins` itself takes no `--plugin`. */
const runsAnyway = (name: string): string =>
  `; status, plan or clean with --plugin ${shellQuote(oneLine(name))} runs it anyway (--plugin runs only the plugins it names)`

/** What `--plugin` does when a descriptor that can't be used has the name: `setUp` throws its error. */
const stopsOnError = (name: string): string =>
  `; status, plan or clean with --plugin ${shellQuote(oneLine(name))} stops on its descriptor's error`

/** @param unusable The names of the descriptors that can't be used, a built-in's among them. */
function renderPlugins(
  rows: readonly PluginRow[],
  targets: readonly string[],
  ignored: readonly string[],
  unusable: ReadonlySet<string>,
): string {
  const names = rows.map((r) => oneLine(r.name))
  const width = Math.max(...names.map((n) => n.length))
  const sourceWidth = Math.max(...rows.map((r) => r.source.length))
  const lines = [`targets: ${targets.map(pathLine).join(', ') || '(none)'}`]
  if (ignored.length > 0) lines.push(`ignoring: ${ignored.map(pathLine).join(', ')}`)
  for (const [i, r] of rows.entries()) {
    const state = !r.enabled
      ? 'disabled'
      : r.detected
        ? `detected; ${rootsText(r)}`
        : 'not detected'
    const hint = r.enabled ? '' : unusable.has(r.name) ? stopsOnError(r.name) : runsAnyway(r.name)
    const reason = r.reason === null ? null : oneLine(r.reason) + hint
    const note = r.note === null ? null : oneLine(r.note)
    const replaces =
      r.replaces === undefined
        ? ''
        : `; replaces the ${r.replaces.source} ${pathLine(r.replaces.path)}`
    lines.push(
      `  ${names[i]!.padEnd(width)}  ${r.source.padEnd(sourceWidth)}  ${state}${reason === null ? '' : `: ${reason}`}${note === null ? '' : `; note: ${note}`}${replaces}`,
    )
    const varWidth = Math.max(...r.vars.map((x) => oneLine(x.name).length))
    for (const x of r.vars) lines.push(varLine(x, varWidth))
  }
  return block(lines)
}

/** What `plugins --format json` prints, and the names of the descriptors that can't be used. */
export interface PluginsReport {
  targets: readonly string[]
  ignore: readonly string[]
  warnings: readonly string[]
  plugins: PluginRow[]
  unusable: ReadonlySet<string>
}

/**
 * Every plugin: where it came from, detected or why not, its roots, as
 * `plugins` lists them. Runs `detect`, `scope` and `roots` only. Throws what
 * `plugins` refuses with.
 */
export async function pluginsReport(
  v: { config?: string | undefined; descriptor: readonly string[]; ignore: readonly string[] },
  positionals: readonly string[],
  ctx: CliContext,
  deps: MainDeps = {},
): Promise<PluginsReport> {
  // The packages the run would load: those the config does not disable.
  const loading = await loadRun(findRun(v, ctx, deps, resolveDirs(ctx)), {}, ctx, deps)
  const { config, entries, failed, unknown } = loading
  const { descriptors, packages, problems } = loading.loaded
  const all = allPlugins(loading, deps, ctx)
  const loaded = new Map(descriptors.map((d) => [d.name, d]))
  const packaged = new Set(packages.map((p) => p.name))
  const at = contextFor(positionals, config, ctx, [], v.ignore, homeGuard([], config, deps))
  const found = await inspect(all, at, { skip: (p) => !enabled(p.name, config) })
  const rows = found.plugins.map((s): PluginRow => {
    // Without `deps.plugins`, each plugin that is not built in is a package's or a descriptor's.
    const d = s.builtIn === true ? undefined : loaded.get(s.name)
    return {
      name: s.name,
      source:
        s.builtIn === true ? 'built-in' : packaged.has(s.name) ? 'package' : (d?.source ?? 'given'),
      ...(d?.replaces === undefined ? {} : { replaces: d.replaces }),
      enabled: s.skipped !== true,
      detected: s.detected,
      reason: s.skipped === true ? disabledReason(s.name) : (s.reason ?? null),
      roots: s.roots,
      rootsFailed: s.rootsFailed ?? null,
      selfRoots: s.selfRoots,
      note: s.note === undefined ? null : s.note + (s.guarded ? outsideHomeConfigHint(s.name) : ''),
      vars: varRows(s.vars),
    }
  })
  // A descriptor that can't be used has a row, its error the reason, unless
  // a plugin has its name; then, or when it is disabled, the error is a warning.
  const named = new Set(rows.map((r) => r.name))
  const rowed = problems.filter((p) => !named.has(p.name))
  rows.push(
    ...rowed.map((p) => absentRow(p.name, p.source, enabled(p.name, config), p.error.message)),
  )
  // So has a package the config disables, or that did not load, with why.
  for (const e of entries.filter((e) => !named.has(e.name))) {
    const why = failed.find((f) => f.name === e.name)?.reason ?? 'not loaded'
    rows.push(absentRow(e.name, 'package', enabled(e.name, config), why))
  }
  return {
    targets: found.ctx.targets,
    ignore: found.ctx.ignore ?? [],
    warnings: [
      ...loading.warnings,
      ...problems
        .filter((p) => !rowed.includes(p) || !enabled(p.name, config))
        .map((p) => p.error.message),
      ...(unknown.length > 0 ? [unknownMessage(unknown)] : []),
      // Less what a row's `rootsFailed` already says in full.
      ...found.warnings.filter(
        (w) => !rows.some((r) => r.rootsFailed !== null && w === `${r.name}: ${r.rootsFailed}`),
      ),
    ],
    plugins: rows,
    unusable: new Set(problems.map((p) => p.name)),
  }
}

async function runPlugins(
  argv: readonly string[],
  ctx: CliContext,
  deps: MainDeps,
): Promise<number> {
  const name = `${NAME} plugins`
  const parsed = parseWith(pluginsCli(), name, argv, ctx)
  if (parsed.status === 'done') return parsed.code
  const v = parsed.values
  let report: PluginsReport
  try {
    report = await pluginsReport(v, parsed.positionals, ctx, deps)
  } catch (err) {
    return refusal(ctx, name, err)
  }
  const { targets, ignore, warnings, plugins: rows, unusable } = report
  if (v.format === 'json') {
    ctx.io.stdout(`${JSON.stringify({ targets, ignore, warnings, plugins: rows }, null, 2)}\n`)
  } else {
    writeWarnings(ctx, name, warnings)
    ctx.io.stdout(renderPlugins(rows, targets, ignore, unusable))
  }
  return EXIT.ok
}

/** What `plan` sweeps: the plan, and the warnings it prints, the survey's and each plugin's note among them. */
export interface SweptPlan {
  plan: Plan
  warnings: string[]
  /** Each plugin's `detect` note, by plugin. */
  notes: Record<string, string>
  /** Each note told for a person, by plugin. */
  noteExplain: Record<string, Explanation>
  /** The plugins the survey found active, in run order. */
  plugins: string[]
}

/**
 * Sweep and make the plan, as `plan` does: survey only, so it deletes
 * nothing. The plan is made even when nothing was found. Throws what `plan`
 * refuses with.
 */
export async function sweepPlan(
  v: SweepValues & {
    pick: readonly string[]
    spare: readonly string[]
    allow: readonly string[]
  },
  positionals: readonly string[],
  ctx: CliContext,
  deps: MainDeps = {},
  options: SurveyOptions = {},
): Promise<SweptPlan> {
  const { config, plugins, descriptors, failed, warnings, unknown } = await setUp(v, ctx, deps, {
    dirs: resolveDirs(ctx),
  })
  const cctx = contextFor(
    positionals,
    config,
    ctx,
    v.allow,
    v.ignore,
    homeGuard(v.plugin, config, deps),
  )
  const s = await survey(plugins, cctx, options)
  const setup = [...warnings, ...failed.map(notLoaded)]
  // A receipt copies the plan's warnings: it keeps what was true of this sweep, not what clean will do.
  const swept = unknown.map(
    (n) => `config plugins.${n}: no plugin had this name when this plan was made`,
  )
  // The unknown names once, as `swept` words them.
  const said = unknown.length === 0 ? undefined : unknownMessage(unknown)
  const recorded = [...setup.filter((w) => w !== said), ...swept]
  const home = homeOf(ctx)
  const plan = makePlan(withWarnings(s, recorded), {
    targets: cctx.targets,
    targetsGiven: cctx.targetsGiven,
    ignore: cctx.ignore,
    descriptors,
    pick: v.pick.map((e) => untildePick(e, home, s.candidates)),
    spare: v.spare.flatMap((e) => untildeSpare(e, home)),
    allow: v.allow,
  })
  return {
    plan,
    warnings: [...setup, ...surveyWarnings(s)],
    notes: s.notes,
    noteExplain: s.noteExplain,
    plugins: s.plugins.map((p) => p.name),
  }
}

async function runPlan(argv: readonly string[], ctx: CliContext, deps: MainDeps): Promise<number> {
  const name = `${NAME} plan`
  const parsed = parseWith(planCli(), name, argv, ctx)
  if (parsed.status === 'done') return parsed.code
  const v = parsed.values
  let plan: Plan
  try {
    const swept = await sweepPlan(v, parsed.positionals, ctx, deps)
    writeWarnings(ctx, name, swept.warnings)
    if (nothingFound(swept.plan)) return EXIT_NOTHING_TO_SWEEP
    plan = swept.plan
  } catch (err) {
    return refusal(ctx, name, err)
  }
  if (v.out === '-') {
    ctx.io.stdout(`${JSON.stringify(plan, null, 2)}\n`)
  } else {
    const path = resolve(ctx.cwd, v.out)
    writePlan(path, plan)
    ctx.io.stderr(`plan: ${path}\n`)
  }
  return EXIT.ok
}

type CleanValues = ValuesOf<ReturnType<typeof cleanCli>>

/** The options that contradict each other, as a usage message, or null. */
function cleanConflict(v: CleanValues, targets: readonly string[]): string | null {
  if (v.plan !== undefined) {
    const fixed = [
      targets.length > 0 ? 'targets' : null,
      v.worktrees === true ? '--worktrees' : null,
      v.branches === true ? '--branches' : null,
      v.pick.length > 0 ? '--pick' : null,
      v.spare.length > 0 ? '--spare' : null,
      v.allow.length > 0 ? '--allow' : null,
    ].filter((f) => f !== null)
    if (fixed.length > 0) return `--plan already fixed what is swept; drop ${fixed.join(', ')}`
  }
  if (v.interactive && v.pick.length > 0) {
    return '-i chooses the candidates from a checklist; drop --pick, or drop -i'
  }
  if (v.interactive && v.plan === '-') {
    return '-i asks on the terminal, and --plan - reads the plan from stdin; save the plan to a file'
  }
  if (v.plan === '-' && !v.yes && !v.dryRun) {
    return '--plan - reads the plan from stdin, so nothing can ask; pass --yes or --dry-run'
  }
  if (!v.archive && v.archiveExclude.length > 0) {
    return '--archive-exclude has no effect without --archive'
  }
  if (v.archiveExclude.length > 0 && v.branches && !v.worktrees) {
    return '--archive-exclude leaves files out of a worktree snapshot, and --branches cleans no worktree'
  }
  if (v.yes && v.dryRun)
    return '--yes and --dry-run contradict: one deletes without asking, the other deletes nothing'
  if (v.receipt !== undefined && v.dryRun)
    return '--receipt has no effect with --dry-run: nothing runs to record'
  return null
}

const NO_TERMINAL_FOR_I =
  '-i needs a terminal to show the checklist; name the candidates with --pick and --spare instead'

/** What `-i` chose: the plan to run, and each ticked row it left out, with why. */
interface Chosen {
  plan: Plan
  /** Rows ticked and then left out: a no to a code that another row got a yes to. */
  dropped: Dropped[]
  /** Per code granted in the checklist, the rows it was granted for. */
  granted: Map<string, Set<string>>
}

/**
 * `-i`: the plan's candidates as a checklist, those the preview would run
 * ticked, refused ones shown but not selectable, spared ones left out, and
 * one the preview blocks with why (a candidate inside it that does not run); then
 * each ticked candidate's protests not yet allowed, asked for by code. The
 * objections are `objections`, as checked now: a saved plan's own may be
 * stale. The answer is the plan selecting the ticked candidates, or null
 * when there is no one to ask.
 */
function chooseCandidates(
  plan: Plan,
  preview: Decision,
  objections: readonly Objection[],
  deps: MainDeps,
  home: string,
): Chosen | null {
  const spared = new Set(preview.dropped.filter((d) => d.reason === 'spared').map((d) => d.id))
  const shown = plan.candidates.filter((c) => !spared.has(c.id))
  if (shown.length === 0) return { plan, dropped: [], granted: new Map() }
  const runs = new Set(preview.run.map((c) => c.id))
  const blocked = new Map(
    preview.dropped.filter((d) => d.reason === 'blocked').map((d) => [d.id, d.detail]),
  )
  const items: ChecklistItem[] = shown.map((c) => {
    const how = standing(c, objections)
    const why = how === 'refused' ? undefined : blocked.get(c.id)
    return {
      label: `${tildeId(c.id, home)}  ${how}: ${c.why}${why === undefined ? '' : ` (blocked: ${why})`}`,
      checked: runs.has(c.id),
      ...(how === 'refused' ? { disabled: how } : {}),
    }
  })
  const ticked = (deps.checklist ?? terminalChecklist)('Clean which candidates?', items)
  if (ticked === null) return null
  // Each ticked row is asked about its own protests. A plan's allow is one list
  // of codes, so a row that said no to a code another row said yes to is not
  // selected: a yes covers only the row it was asked about.
  const ask = deps.confirm ?? terminalConfirm
  const granted = new Map<string, Set<string>>()
  const declined = new Map<string, string[]>()
  for (const i of ticked) {
    const c = shown[i]!
    const asked = new Set<string>()
    for (const o of objections) {
      if (o.candidate !== c.id || o.level !== 'protest' || plan.allow.includes(o.code)) continue
      if (asked.has(o.code)) continue
      asked.add(o.code)
      if (ask(`${tildeId(c.id, home)} carries ${o.code} (${o.reason}): allow it?`) === true) {
        granted.set(o.code, (granted.get(o.code) ?? new Set()).add(c.id))
      } else declined.set(c.id, [...(declined.get(c.id) ?? []), o.code])
    }
  }
  const allow = [...plan.allow, ...[...granted.keys()].filter((code) => !plan.allow.includes(code))]
  const dropped: Dropped[] = []
  const select = ticked
    .map((i) => shown[i]!.id)
    .filter((id) => {
      const codes = (declined.get(id) ?? []).filter((code) => granted.has(code))
      if (codes.length > 0) dropped.push(answeredNo(id, codes))
      return codes.length === 0
    })
  return { plan: { ...plan, select, pick: [], allow }, dropped, granted }
}

/**
 * The dropped entry for a ticked row whose `codes` were answered no for it
 * and yes for another row: a plan's --allow is one list, so it is left out.
 */
function answeredNo(id: string, codes: readonly string[]): Dropped {
  const detail = `you said no to ${codes.join(', ')} for this row and yes for another; an --allow covers the whole plan, so it is left out`
  return {
    id,
    reason: 'not-allowed',
    detail,
    explain: core('drop:not-allowed', detail, [
      {
        text: 'Run clean -i again and answer yes for this row too, if you accept it',
        flag: 'workstation-cleaner clean -i',
      },
    ]),
  }
}

/** `onlyGranted` over `d`, then the rows the checklist itself left out. */
function onlyAsked(d: Decision, objections: readonly Objection[], chosen: Chosen): Decision {
  const kept = onlyGranted(d, objections, chosen.granted)
  const known = new Set(kept.dropped.map((x) => x.id))
  return { ...kept, dropped: [...kept.dropped, ...chosen.dropped.filter((x) => !known.has(x.id))] }
}

/**
 * The ids in `d.run` whose unlanded work `clean --archive` pushes first: the
 * git plugin's candidates that `mayContribute`, judged by the risks it protests.
 */
function archivedIds(d: Decision, objections: readonly Objection[]): string[] {
  const risksOf = (id: string): string[] =>
    objections
      .filter((o) => o.by === 'git' && o.level === 'protest' && o.candidate === id)
      .map((o) => o.code)
  return d.run
    .filter(
      (c) =>
        c.owner === 'git' &&
        mayContribute({ kind: c.kind, risks: risksOf(c.id), evidence: c.evidence }),
    )
    .map((c) => c.id)
}

/**
 * What a clean would do, as text: each candidate to run in order, then each one
 * dropped and why, and which of them have their unlanded work archived first.
 */
function renderPreview(d: Decision, home: string, archived: readonly string[]): string {
  const lines: string[] = []
  for (const c of d.run) lines.push(`  delete  ${tildeId(c.id, home)}`, `          ${c.why}`)
  for (const x of d.dropped) {
    lines.push(`  skip    ${tildeId(x.id, home)}`, `          ${x.reason}: ${x.detail}`)
  }
  const push =
    archived.length > 0
      ? `archive: unlanded work of ${archived.length} item(s) is pushed to its repository's remote before it is deleted\n`
      : ''
  return block(lines) + push + `would delete: ${d.run.length} item(s)\n`
}

/** What a clean did, as the results every view shows (see `results.ts`), then where its receipt is. */
function renderReceipt(r: Receipt, path: string, home: string, plan?: Plan): string {
  const summary = summarize(r, { plan, tilde: (id) => tildeId(id, home) })
  return (
    stripControls(summaryText(summary), { newline: true }) +
    `receipt: ${stripControls(path)} (${r.status})\n`
  )
}

const stamp = (d: Date): string => d.toISOString().replace(/[:.]/g, '-')

/**
 * Makes `dirs`, workstation-cleaner's own folders, {@link STATE_DIR_MODE}, and
 * takes away the group's and others' access from each that has it, as an
 * older version made them; your own access is left as it is.
 */
function ownFolders(...dirs: string[]): void {
  for (const dir of dirs) {
    mkdirSync(dir, { recursive: true, mode: STATE_DIR_MODE })
    const mode = statSync(dir).mode & 0o777
    if ((mode & 0o077) !== 0) chmodSync(dir, mode & 0o700)
  }
}

function logRun(logs: string, entry: Record<string, unknown>): void {
  try {
    ownFolders(logs)
    const fd = openSync(join(logs, `${NAME}.log`), 'a', STATE_FILE_MODE)
    try {
      // A log an older version made 0644 is narrowed too.
      fchmodSync(fd, STATE_FILE_MODE)
      writeSync(fd, `${JSON.stringify(entry)}\n`)
    } finally {
      closeSync(fd)
    }
  } catch {
    // A log that cannot be written must not fail a run that already happened.
  }
}

/**
 * The plan `--plan` names, read from stdin for `-`, and where it came from.
 *
 * @throws BadInput when it was made with a `--descriptor` this run is not given
 */
function savedPlan(
  named: string,
  v: CleanValues,
  ctx: CliContext,
  deps: MainDeps,
): { plan: Plan; source: string } {
  const source = named === '-' ? '(stdin)' : resolve(ctx.cwd, named)
  const plan =
    named === '-' ? parsePlan((deps.readStdin ?? readAllStdin)(), 'stdin') : readPlan(source)
  const given = flagDescriptors(v, ctx)
  const missing = plan.descriptors
    .filter((d) => d.source === 'flag')
    .map((d) => d.path)
    .filter((p) => !given.some((g) => sameDescriptor(p, g)))
  if (missing.length > 0) {
    throw new BadInput(
      `the plan was made with descriptors this run does not load; add ${[...new Set(missing)].map((p) => `--descriptor ${shellQuote(p)}`).join(' ')}`,
    )
  }
  return { plan, source }
}

/**
 * Refuses a plan whose descriptors are not the ones it ran: one it records
 * that is not loaded now, comes from another source or file, or whose file
 * changed; or a plugin its candidates belong to that is now a descriptor it
 * does not record (`loaded` is every descriptor this run loaded).
 *
 * @throws BadInput naming each change
 */
function refuseChangedDescriptors(plan: Plan, loaded: readonly LoadedDescriptor[]): void {
  const now = new Map(loaded.map((d) => [d.name, d]))
  const from = (d: { source: DescriptorSource; path: string }): string => `${d.source} ${d.path}`
  const changes: string[] = []
  for (const r of plan.descriptors) {
    const d = now.get(r.name)
    if (d === undefined) changes.push(`${r.name} (${from(r)}) is not loaded now`)
    else if (d.source !== r.source || realOr(d.path) !== realOr(r.path)) {
      changes.push(`${r.name} is now ${from(d)}, not ${from(r)}`)
    } else if (d.sha256 !== r.sha256) changes.push(`${r.name}: ${r.path} changed`)
  }
  const recorded = new Set(plan.descriptors.map((r) => r.name))
  for (const owner of new Set(plan.candidates.map((c) => c.owner))) {
    const d = now.get(owner)
    if (d !== undefined && !recorded.has(owner)) {
      changes.push(`${owner} is now the descriptor ${from(d)}, which the plan did not run`)
    }
  }
  if (changes.length > 0) {
    throw new BadInput(
      `the plan's descriptors changed since it was made: ${changes.map(oneLine).join('; ')}; sweep again`,
    )
  }
}

/** The context a saved plan runs in: its own targets, ignores and allows, and this run's settings. */
function planContext(
  plan: Plan,
  config: Config,
  v: SweepValues,
  ctx: CliContext,
  deps: MainDeps,
): RunCtx {
  const home = homeOf(ctx)
  return {
    cwd: ctx.cwd,
    targets: plan.targets,
    targetsGiven: plan.targetsGiven,
    ...(home === '' ? {} : { home }),
    ...homeGuard(v.plugin, config, deps),
    allow: plan.allow,
    ignore: ignoreFor(config, v.ignore, ctx),
    agentFolders: agentFoldersFor(config, ctx),
  }
}

/** Where a clean writes its receipt when not told: the state folder's `receipts/`. */
const receiptIn = (dirs: HostDirs, now: Date): string =>
  join(dirs.state, 'receipts', `receipt-${stamp(now)}.json`)

/** Where the web view saves the plan a clean runs, beside `receipts/`: the state folder's `plans/`. */
const planIn = (dirs: HostDirs, now: Date): string =>
  join(dirs.state, 'plans', `plan-${stamp(now)}.json`)

async function runClean(argv: readonly string[], ctx: CliContext, deps: MainDeps): Promise<number> {
  const name = `${NAME} clean`
  const parsed = parseWith(cleanCli(), name, argv, ctx)
  if (parsed.status === 'done') return parsed.code
  const v = parsed.values
  const conflict = cleanConflict(v, parsed.positionals)
  if (conflict !== null) return usageError(ctx, name, conflict)
  if (v.interactive && deps.checklist === undefined && !canPrompt()) {
    return usageError(ctx, name, NO_TERMINAL_FOR_I)
  }

  const now = new Date()
  let dirs: HostDirs | undefined
  let home: string
  let plan: Plan
  let source: string
  let plugins: Plugin[]
  let known: string[]
  let cctx: RunCtx
  let preview: Decision
  let objections: readonly Objection[]
  let fromSaved = false
  let granted: Chosen['granted'] | undefined
  let notes: Record<string, string>
  try {
    const archive = v.archive ? { exclude: v.archiveExclude } : undefined
    if (archive !== undefined && deps.plugins !== undefined) {
      throw new BadInput('--archive needs the shipped git plugin; the given plugins cannot archive')
    }
    dirs = resolveDirs(ctx)
    if (!v.dryRun) refuseUnread(v, ctx, dirs)
    const saved = v.plan === undefined ? undefined : savedPlan(v.plan, v, ctx, deps)
    fromSaved = saved !== undefined
    const run = await setUp(v, ctx, deps, { dirs, strict: true, archive })
    refuseFailed(run.failed)
    if (saved !== undefined) refuseChangedDescriptors(saved.plan, run.loaded)
    const config = run.config
    plugins = run.plugins
    known = run.known
    writeWarnings(ctx, name, run.warnings)
    if (archive !== undefined && !plugins.some((p) => p.name === 'git')) {
      throw new BadInput('--archive has no effect: this run does not use the git plugin')
    }
    home = homeOf(ctx)
    if (saved === undefined) {
      cctx = contextFor(
        parsed.positionals,
        config,
        ctx,
        v.allow,
        v.ignore,
        homeGuard(v.plugin, config, deps),
      )
      const s = await survey(plugins, cctx)
      writeWarnings(ctx, name, surveyWarnings(s))
      notes = notesOf(s)
      if (nothingFound(s)) return EXIT_NOTHING_TO_SWEEP
      // Its receipt records what the setup warned of, as a saved plan's does.
      plan = makePlan(withWarnings(s, run.warnings), {
        targets: cctx.targets,
        targetsGiven: cctx.targetsGiven,
        ignore: cctx.ignore,
        descriptors: run.descriptors,
        pick: v.pick.map((e) => untildePick(e, home, s.candidates)),
        spare: v.spare.flatMap((e) => untildeSpare(e, home)),
        allow: v.allow,
        now,
      })
      source = '(swept)'
      // Swept a moment ago: `clean` checks again before it deletes.
      preview = decidePlan(plan)
      objections = plan.objections
    } else {
      plan = saved.plan
      source = saved.source
      cctx = planContext(plan, config, v, ctx, deps)
      const checked = await recheck(plan, plugins, cctx, known)
      writeWarnings(ctx, name, surveyWarnings(checked.survey))
      notes = notesOf(checked.survey)
      preview = checked.decision
      objections = checked.survey.objections
    }
  } catch (err) {
    return refusal(ctx, name, err)
  }

  if (v.interactive) {
    // A run that deletes needs the folders for its receipt (below): refused before anyone chooses.
    if (!v.dryRun && dirs === undefined) return refusal(ctx, name, new Error(NO_HOME))
    const chosen = chooseCandidates(plan, preview, objections, deps, home)
    if (chosen === null) return usageError(ctx, name, NO_TERMINAL_FOR_I)
    plan = chosen.plan
    granted = chosen.granted
    if (!fromSaved) preview = decidePlan(plan)
    else {
      // A saved plan's own objections may be stale: what runs is decided against now.
      try {
        const checked = await recheck(plan, plugins, cctx, known)
        preview = checked.decision
        objections = checked.survey.objections
      } catch (err) {
        return refusal(ctx, name, err)
      }
    }
    preview = onlyAsked(preview, objections, chosen)
  }

  const count = preview.run.length
  const json = v.format === 'json'
  const archived = v.archive ? archivedIds(preview, objections) : []
  if (v.dryRun || count === 0) {
    const shown = {
      dryRun: v.dryRun,
      notes,
      run: preview.run.map((c) => c.id),
      ...(v.archive ? { archive: archived } : {}),
      dropped: preview.dropped,
    }
    ctx.io.stdout(
      json ? `${JSON.stringify(shown, null, 2)}\n` : renderPreview(preview, home, archived),
    )
    return EXIT.ok
  }
  // The receipt and the log need the folders; a dry run writes neither.
  if (dirs === undefined) return refusal(ctx, name, new Error(NO_HOME))
  if (!v.yes) {
    ;(json ? ctx.io.stderr : ctx.io.stdout)(renderPreview(preview, home, archived))
    const answer = (deps.confirm ?? terminalConfirm)(
      `Delete ${count} item${count === 1 ? '' : 's'}?`,
    )
    if (answer === null)
      return usageError(ctx, name, 'refusing to delete without a terminal to ask; pass --yes')
    if (!answer) {
      ctx.io.stderr('nothing deleted\n')
      return EXIT.ok
    }
  }

  const receiptPath = v.receipt === undefined ? receiptIn(dirs, now) : resolve(ctx.cwd, v.receipt)
  let receipt: Receipt
  try {
    // A `--receipt` folder is yours, and left as it is.
    if (v.receipt === undefined) ownFolders(dirs.state, dirname(receiptPath))
    else mkdirSync(dirname(receiptPath), { recursive: true, mode: STATE_DIR_MODE })
    // Only what the person saw as `delete`, as the exact selection: a block that clears while they decide must not add to it.
    const approved = { ...plan, select: preview.run.map((c) => c.id), pick: [] }
    receipt = await clean(approved, plugins, cctx, {
      source,
      receiptPath,
      dropped: preview.dropped,
      known,
      // A yes in the checklist covers only its row, at delete time too.
      ...(granted === undefined ? {} : { grantedFor: granted }),
    })
  } catch (err) {
    logRun(dirs.logs, { at: now.toISOString(), source, receipt: receiptPath, status: 'failed' })
    return refusal(ctx, name, err)
  }
  logRun(dirs.logs, { at: now.toISOString(), source, receipt: receiptPath, status: receipt.status })
  ctx.io.stdout(
    json
      ? `${JSON.stringify({ receiptPath, notes, receipt }, null, 2)}\n`
      : renderReceipt(receipt, receiptPath, home, plan),
  )
  return receipt.status === 'failed' ? EXIT_STEP_FAILED : EXIT.ok
}

async function runReport(argv: readonly string[], ctx: CliContext): Promise<number> {
  const name = `${NAME} report`
  const parsed = parseWith(reportCli(), name, argv, ctx)
  if (parsed.status === 'done') return parsed.code
  const v = parsed.values
  const [file, extra] = parsed.positionals
  if (file === undefined || extra !== undefined) {
    return usageError(ctx, name, 'name one plan or receipt file')
  }
  let html: string
  try {
    const source = resolve(ctx.cwd, file)
    const saved = parseSaved(readFileSync(source, 'utf8'), source)
    if (saved.kind === 'plan' && v.plan !== undefined) {
      throw new BadInput('--plan is for a receipt; this file is a plan')
    }
    const plan =
      saved.kind === 'receipt'
        ? planFor(saved.receipt, v.plan === undefined ? undefined : resolve(ctx.cwd, v.plan))
        : undefined
    const home = homeOf(ctx)
    html = reportHtml(saved, { plan, tilde: (id) => tildeId(id, home), raw: v.raw })
  } catch (err) {
    // A file that is missing, not JSON, or not a plan or receipt this version reads: as typed.
    return usageError(ctx, name, errorText(err))
  }
  if (v.out === '-') ctx.io.stdout(html)
  else {
    const path = resolve(ctx.cwd, v.out)
    writeFileSync(path, html)
    ctx.io.stderr(`report: ${path}\n`)
  }
  return EXIT.ok
}

/** A port number from 1 to 65535, typed as digits; else BadInput. */
function parsePort(raw: string): number {
  const port = /^\d+$/.test(raw.trim()) ? Number.parseInt(raw.trim(), 10) : Number.NaN
  if (!(port >= 1 && port <= 65535))
    throw new BadInput('--port needs a port number from 1 to 65535')
  return port
}

/** The receipts in `dir`, newest first, each read for its summary. */
function receiptEntries(dir: string): ReceiptEntry[] {
  let names: string[]
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.json'))
  } catch {
    return []
  }
  return names
    .sort()
    .reverse()
    .map((n): ReceiptEntry => {
      try {
        const r = ReceiptSchema.parse(JSON.parse(readFileSync(join(dir, n), 'utf8')))
        // With its plan, as the receipt view reads it, so both say the same sizes.
        const summary = summarize(r, { plan: planFor(r) })
        return {
          name: n,
          startedAt: r.startedAt,
          status: r.status,
          outcome: summary.outcome,
          headline: summary.headline,
          source: r.plan,
          steps: r.steps.length,
          deleted: summary.counts.deleted,
          notDone: r.steps.filter((s) => s.result !== 'ok').length,
          failed: r.steps.filter((s) => s.result === 'failed').length,
          error: null,
        }
      } catch (err) {
        const error = `cannot be read: ${errorText(err).split('\n')[0]}`
        return {
          name: n,
          startedAt: null,
          status: null,
          outcome: null,
          headline: null,
          source: null,
          steps: 0,
          deleted: 0,
          notDone: 0,
          failed: 0,
          error,
        }
      }
    })
}

/** The run log's lines, newest first. */
function logEntries(file: string): LogEntry[] {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const str = (x: unknown): string | null => (typeof x === 'string' ? x : null)
  return text
    .split('\n')
    .filter((l) => l.trim() !== '')
    .flatMap((l): LogEntry[] => {
      try {
        const e = JSON.parse(l) as Record<string, unknown>
        return [
          {
            at: str(e['at']),
            source: str(e['source']),
            receipt: str(e['receipt']),
            status: str(e['status']),
          },
        ]
      } catch {
        return []
      }
    })
    .reverse()
}

/**
 * The receipt `name` in `dir`, or null: a plain file name only, ending in
 * `.json`, that resolves inside `dir` by its real path, so the page cannot
 * read any other file.
 */
function receiptFile(dir: string, name: string): string | null {
  if (!/^[\w.-]+\.json$/.test(name) || name.startsWith('.')) return null
  try {
    const root = realpathSync(dir)
    const file = realpathSync(join(dir, name))
    return file.startsWith(root + sep) ? file : null
  } catch {
    return null
  }
}

/** The body of `POST /api/clean`: `CleanRequest` in `web/model.ts`. */
const CleanRequestSchema = z
  .object({
    run: z.number().int().nonnegative(),
    ids: z.array(z.string()),
    allow: z.record(z.string(), z.array(z.string())),
    dryRun: z.boolean(),
    leftOut: z.array(z.string()).optional(),
  })
  .strict()

/** {@link webData}'s answer: the routes' data, and the clean running, for a server that stops. */
export interface WebData extends DataSource {
  /**
   * The clean running now: whether it is a dry run, and its rows done of
   * rows to run, `total` null while it re-checks; null when none runs.
   */
  cleanRunning(): { dryRun: boolean; done: number; total: number | null } | null
  /** Settles once no clean runs. */
  settled(): Promise<void>
}

/**
 * What the web view reads, from the same functions as `plugins`, `config` and
 * `plan`, and the receipts and log in the state folder. The survey is
 * `plan`'s, which stops before `clean`. Only `clean` deletes: it runs the
 * ticked rows of the last survey's plan as `clean --plan` runs a saved one,
 * with `clean -i`'s yes per row for each held row ticked.
 */
export function webData(
  v: SweepValues,
  positionals: readonly string[],
  ctx: CliContext,
  deps: MainDeps = {},
  dirs: HostDirs | undefined = resolveDirs(ctx),
  /** `signal` stops a clean between rows, as Ctrl-C does. */
  options: { signal?: AbortSignal | undefined } = {},
): WebData {
  const home = homeOf(ctx)
  const tilde = (id: string): string => tildeId(id, home)
  const receipts = dirs === undefined ? null : join(dirs.state, 'receipts')
  const logFile = dirs === undefined ? null : join(dirs.logs, `${NAME}.log`)
  // One survey at a time: a second press, or a second viewer, joins the one
  // running. The last run's events stay for `progress` until the next starts.
  let runs = 0
  let current:
    | {
        run: number
        began: number
        startedAt: string
        events: ProgressEvent[]
        state: 'running' | 'done' | 'failed'
        tookMs?: number
        error?: string
        answer: Promise<unknown>
      }
    | undefined
  const since = (began: number): number => Math.round(performance.now() - began)
  // The plan of the last survey to end, for its raw JSON and for a clean.
  // `cleaned` once a clean has run from it: its rows are no longer what it says.
  // `dry` is its last dry run's rows that would run and their grants: a real
  // clean takes no row, and no yes, that a dry run did not show.
  let ended:
    | {
        run: number
        plan: Plan
        cleaned: boolean
        /** The last dry run: the rows it would run, each yes it showed, and the ticked rows it left out. */
        dry?: { ids: Set<string>; granted: Map<string, Set<string>>; dropped: Dropped[] }
      }
    | undefined
  // One clean at a time, and never beside a survey: a dry run checks again
  // as a real one does. The last clean's events stay until the next starts.
  let cleans = 0
  let cleaning:
    | {
        run: number
        survey: number
        dryRun: boolean
        began: number
        startedAt: string
        events: CleanProgressEvent[]
        state: 'running' | 'done' | 'failed'
        tookMs?: number
        error?: string
        answer: Promise<unknown>
      }
    | undefined
  const readReceipt = (file: string): unknown => {
    const path = receipts === null ? null : receiptFile(receipts, file)
    return path === null ? null : (JSON.parse(readFileSync(path, 'utf8')) as unknown)
  }
  return {
    async plugins() {
      const r = await pluginsReport(v, positionals, ctx, deps)
      // Paths with ~ for home, as the survey shows them.
      const at = (path: string): string => tilde(`x:${path}`).slice(2)
      return {
        targets: r.targets.map(at),
        ignore: r.ignore.map(at),
        warnings: r.warnings,
        plugins: r.plugins.map((p) => ({
          ...p,
          roots: p.roots.map(at),
          selfRoots: p.selfRoots.map(at),
          vars: p.vars.map((x) => ({ ...x, value: x.value === null ? null : at(x.value) })),
        })),
      }
    },
    async config() {
      const r = await configReport(v, ctx, deps)
      return { document: r.document, settings: r.settings, warnings: r.warnings }
    },
    survey() {
      if (cleaning?.state === 'running') {
        throw new Refused('a clean is running; survey again when it ends', 409)
      }
      if (current?.state === 'running') return current.answer
      const began = performance.now()
      const number = ++runs
      const events: ProgressEvent[] = []
      const values = { ...v, pick: [], spare: [], allow: [] }
      const onProgress = (e: SurveyEvent): void => {
        events.push({ ...e, at: since(began) })
      }
      const answer = sweepPlan(values, positionals, ctx, deps, { onProgress }).then(
        (s) => {
          const view = planView(s.plan, {
            tilde,
            notes: s.notes,
            noteExplain: s.noteExplain,
            plugins: s.plugins,
          })
          Object.assign(run, { state: 'done', tookMs: since(began) })
          ended = { run: number, plan: s.plan, cleaned: false }
          return { ...view, run: number }
        },
        (err: unknown) => {
          Object.assign(run, { state: 'failed', tookMs: since(began), error: errorText(err) })
          // The last survey failed: no earlier one stands in for it.
          ended = undefined
          throw err
        },
      )
      const run = {
        run: number,
        began,
        startedAt: new Date().toISOString(),
        events,
        state: 'running' as 'running' | 'done' | 'failed',
        answer,
      }
      current = run
      return answer
    },
    async progress(from: number, run: number | undefined): Promise<SurveyStatus> {
      if (current === undefined) {
        return { run: 0, state: 'idle', startedAt: null, elapsedMs: 0, events: [], next: 0 }
      }
      // A viewer that asks about an earlier run starts this one from its first event.
      const start = run === current.run ? Math.max(0, from) : 0
      return {
        run: current.run,
        state: current.state,
        startedAt: current.startedAt,
        elapsedMs: current.tookMs ?? since(current.began),
        events: current.events.slice(start),
        next: current.events.length,
        ...(current.error === undefined ? {} : { error: current.error }),
      }
    },
    async history(): Promise<HistoryView> {
      return {
        receiptsDir: receipts,
        logFile,
        receipts: receipts === null ? [] : receiptEntries(receipts),
        log: logFile === null ? [] : logEntries(logFile),
      }
    },
    async receipt(file: string) {
      const json = readReceipt(file)
      if (json === null) return null
      const receipt = ReceiptSchema.parse(json)
      return receiptView(receipt, planFor(receipt), { tilde })
    },
    async surveyRaw(run: number | undefined) {
      return ended !== undefined && ended.run === run ? ended.plan : null
    },
    async receiptRaw(file: string) {
      return readReceipt(file)
    },
    async clean(body: unknown): Promise<CleanView> {
      const asked = CleanRequestSchema.safeParse(body)
      if (!asked.success) {
        throw new Refused(
          'send {"run": <survey>, "ids": [<id>...], "allow": {"<code>": [<id>...]}, "dryRun": <bool>}',
          400,
        )
      }
      const { run: surveyed, allow, dryRun } = asked.data
      if (current?.state === 'running') {
        throw new Refused('a survey is running; clean when it ends', 409)
      }
      if (cleaning?.state === 'running') {
        throw new Refused('another clean is running; wait for it to end', 409)
      }
      if (options.signal?.aborted === true) throw new Refused('the server is stopping', 409)
      const kept = ended
      if (kept === undefined || kept.run !== surveyed) {
        throw new Refused(`survey ${surveyed} is not the last to end; run the survey again`, 409)
      }
      if (kept.cleaned) {
        throw new Refused(`a clean has run since survey ${surveyed}; run the survey again`, 409)
      }
      const plan = kept.plan
      const byId = new Map(plan.candidates.map((c) => [c.id, c]))
      const ids = [...new Set(asked.data.ids)]
      if (ids.length === 0) throw new Refused('tick at least one row', 400)
      for (const id of ids) {
        const c = byId.get(id)
        if (c === undefined) throw new Refused(`${tilde(id)} is not in survey ${surveyed}`, 400)
        // As `clean -i` shows a refused row but does not let it be ticked.
        if (standing(c, plan.objections) === 'refused') {
          throw new Refused(`${tilde(id)} is refused; it cannot be ticked`, 400)
        }
      }
      // Each yes covers its own row only, as an answer in `clean -i` does.
      const granted = new Map<string, Set<string>>()
      for (const [code, rows] of Object.entries(allow)) {
        for (const id of rows) {
          if (!ids.includes(id)) {
            throw new Refused(`the allow for ${code} names ${tilde(id)}, which is not ticked`, 400)
          }
          const carries = plan.objections.some(
            (o) => o.candidate === id && o.level === 'protest' && o.code === code,
          )
          if (!carries) throw new Refused(`${tilde(id)} carries no protest ${code}`, 400)
          granted.set(code, (granted.get(code) ?? new Set()).add(id))
        }
      }
      if (!dryRun) {
        // Only what the confirmation showed: the last dry run's rows, each with its own yes.
        const shown = kept.dry
        const unseen = ids.find((id) => shown?.ids.has(id) !== true)
        if (unseen !== undefined) {
          throw new Refused(
            `${tilde(unseen)} was not in the last dry run of survey ${surveyed}; run a dry run of these rows first`,
            409,
          )
        }
        // A dry run runs a row only with a yes to each protest it carries, so this follows
        // from the ids today; it is kept so a yes can never widen what was shown.
        for (const [code, rows] of granted) {
          const unshown = [...rows].find((id) => shown?.granted.get(code)?.has(id) !== true)
          if (unshown !== undefined) {
            throw new Refused(
              `the yes to ${code} for ${tilde(unshown)} was not in the last dry run; run a dry run of these rows first`,
              409,
            )
          }
        }
      }
      // The receipt and the log need the folders; a dry run writes neither.
      if (!dryRun && dirs === undefined) throw new Error(NO_HOME)
      const number = ++cleans
      const began = performance.now()
      const run = {
        run: number,
        survey: surveyed,
        dryRun,
        began,
        startedAt: new Date().toISOString(),
        events: [] as CleanProgressEvent[],
        state: 'running' as 'running' | 'done' | 'failed',
        answer: Promise.resolve() as Promise<unknown>,
      }
      cleaning = run
      const answer = (async (): Promise<CleanView> => {
        const now = new Date()
        if (!dryRun) refuseUnread(v, ctx, dirs)
        const set = await setUp(v, ctx, deps, { dirs, strict: true })
        refuseFailed(set.failed)
        refuseChangedDescriptors(plan, set.loaded)
        // As `clean -i` makes it: the ticked rows selected, and each code a tick allowed.
        const codes = [...granted.keys()].filter((code) => !plan.allow.includes(code))
        const chosen: Plan = { ...plan, select: ids, pick: [], allow: [...plan.allow, ...codes] }
        const cctx = planContext(chosen, set.config, v, ctx, deps)
        const receiptPath = dryRun ? undefined : receiptIn(dirs!, now)
        // The plan of the ticked rows, saved so the receipt names a file as
        // `clean --plan`'s does, and History can size and explain its rows. It
        // keeps the survey's `allow`, not the ticks' yeses: run again with
        // `clean --plan`, a held or protested row needs its yes again.
        const planPath = dryRun ? undefined : planIn(dirs!, now)
        const source = planPath ?? `(web view: survey ${surveyed})`
        let planError: string | undefined
        let planSaved = false
        // Only once the receipt is there, so no plan is left without one.
        const savePlan = (): void => {
          if (planPath === undefined || planSaved) return
          planSaved = true
          try {
            ownFolders(dirs!.state, dirname(planPath))
            writePlan(planPath, { ...plan, select: ids, pick: [] })
          } catch (err) {
            planError = `the plan could not be saved to ${planPath}: ${errorText(err)}; History cannot size this clean's rows`
          }
        }
        let receipt: Receipt
        try {
          if (receiptPath !== undefined) {
            ownFolders(dirs!.state, dirname(receiptPath))
            // Whatever happens now, the survey no longer says what is on disk.
            kept.cleaned = true
          }
          // A row still ticked that the dry run left out is not run; the receipt still names it.
          const named = new Set(asked.data.leftOut ?? [])
          const leftOut = dryRun
            ? []
            : (kept.dry?.dropped ?? []).filter((d) => named.has(d.id) && !ids.includes(d.id))
          receipt = await clean(chosen, set.plugins, cctx, {
            source,
            dryRun,
            ...(leftOut.length === 0 ? {} : { dropped: leftOut }),
            ...(receiptPath === undefined ? {} : { receiptPath }),
            known: set.known,
            // A tick on a held row covers only that row, at delete time too.
            grantedFor: granted,
            onProgress: (e) => {
              // `checked` comes once the first receipt is saved.
              if (e.type === 'checked') savePlan()
              run.events.push({ ...e, at: since(began) })
            },
            signal: options.signal,
          })
        } catch (err) {
          if (receiptPath !== undefined) {
            // A receipt the run never wrote is not named.
            const written = existsSync(receiptPath)
            if (written) savePlan()
            logRun(dirs!.logs, {
              at: now.toISOString(),
              source,
              receipt: written ? receiptPath : null,
              status: 'failed',
            })
          }
          throw err
        }
        if (receiptPath !== undefined) {
          logRun(dirs!.logs, {
            at: now.toISOString(),
            source,
            receipt: receiptPath,
            status: receipt.status,
          })
        }
        const view = cleanView(receipt, plan, {
          clean: number,
          survey: surveyed,
          tilde,
          ...(receiptPath === undefined ? {} : { receiptName: basename(receiptPath) }),
        })
        if (planError !== undefined) view.warnings.push(planError)
        if (dryRun) {
          const shown = new Set(view.run.map((r) => r.id))
          kept.dry = {
            ids: shown,
            dropped: receipt.dropped,
            granted: new Map(
              [...granted].map(([code, rows]) => [
                code,
                new Set([...rows].filter((id) => shown.has(id))),
              ]),
            ),
          }
        }
        Object.assign(run, { state: 'done', tookMs: since(began) })
        return view
      })()
      run.answer = answer.catch((err: unknown) => {
        Object.assign(run, { state: 'failed', tookMs: since(began), error: errorText(err) })
      })
      return answer
    },
    cleanRunning() {
      if (cleaning?.state !== 'running') return null
      const checked = cleaning.events.find((e) => e.type === 'checked')
      const done = cleaning.events.filter((e) => e.type === 'step' && e.state !== 'running').length
      return {
        dryRun: cleaning.dryRun,
        done,
        total: checked?.type === 'checked' ? checked.run : null,
      }
    },
    async settled() {
      await cleaning?.answer
    },
    async cleanProgress(from: number, run: number | undefined): Promise<CleanStatus> {
      if (cleaning === undefined) {
        return {
          run: 0,
          survey: 0,
          dryRun: false,
          state: 'idle',
          startedAt: null,
          elapsedMs: 0,
          events: [],
          next: 0,
        }
      }
      const start = run === cleaning.run ? Math.max(0, from) : 0
      return {
        run: cleaning.run,
        survey: cleaning.survey,
        dryRun: cleaning.dryRun,
        state: cleaning.state,
        startedAt: cleaning.startedAt,
        elapsedMs: cleaning.tookMs ?? since(cleaning.began),
        events: cleaning.events.slice(start),
        next: cleaning.events.length,
        ...(cleaning.error === undefined ? {} : { error: cleaning.error }),
      }
    },
  }
}

async function runServe(argv: readonly string[], ctx: CliContext, deps: MainDeps): Promise<number> {
  const name = `${NAME} serve`
  const parsed = parseWith(serveCli(), name, argv, ctx)
  if (parsed.status === 'done') return parsed.code
  const v = parsed.values
  const positionals = parsed.positionals
  let port: number | undefined
  let dirs: HostDirs | undefined
  try {
    port = v.port === undefined ? undefined : parsePort(v.port)
    dirs = resolveDirs(ctx)
    // Refuse a config or flag that cannot run now, rather than on the first call from the page.
    findRun(v, ctx, deps, dirs)
  } catch (err) {
    return refusal(ctx, name, err)
  }
  const stopper = new AbortController()
  const signal =
    ctx.signal === undefined ? stopper.signal : AbortSignal.any([ctx.signal, stopper.signal])
  // Stopping stops a clean too, between rows: the row deleting finishes, the rest are skipped.
  const data = webData(v, positionals, ctx, deps, dirs, { signal })
  /** What the clean running is doing, or null when none runs. */
  const busy = (): { text: string; deleting: boolean } | null => {
    const c = data.cleanRunning()
    if (c === null) return null
    if (c.dryRun) return { text: 'a dry run is running; it deletes nothing', deleting: false }
    if (c.total === null) {
      return {
        text: 'a clean is re-checking its rows; it stops before it deletes any',
        deleting: true,
      }
    }
    return {
      text: `a clean is running (${c.done} of ${c.total} rows); it stops after the current row`,
      deleting: true,
    }
  }
  // Presses after the first: the second says so again, the third quits at once.
  let presses = 0
  const say = (left: number): void => {
    const b = busy()
    if (b === null) return
    const more = left === 1 ? 'once more' : 'twice more'
    ctx.io.stderr(`${NAME} serve: ${b.text}; press Ctrl-C ${more} to quit now\n`)
  }
  signal.addEventListener('abort', () => say(2), { once: true })
  // Kept until a clean has stopped, so one more Ctrl-C does not kill a delete halfway.
  const stop = (code: number) => (): void => {
    if (!signal.aborted) {
      stopper.abort()
      return
    }
    presses += 1
    if (presses < 2) {
      say(1)
      return
    }
    const b = busy()
    ctx.io.stderr(
      `${NAME} serve: quitting now` +
        (b?.deleting === true ? "; the clean's receipt may still say running" : '') +
        '\n',
    )
    ;(deps.exit ?? ((c: number) => process.exit(c)))(code)
  }
  const onInt = stop(130)
  const onTerm = stop(143)
  process.on('SIGINT', onInt)
  process.on('SIGTERM', onTerm)
  try {
    await serve({
      data,
      port,
      open: v.open,
      signal,
      cwd: ctx.cwd,
      stdout: (t) => ctx.io.stdout(t),
      stderr: (t) => ctx.io.stderr(t),
    })
  } catch (err) {
    return refusal(ctx, name, err)
  } finally {
    await data.settled()
    process.off('SIGINT', onInt)
    process.off('SIGTERM', onTerm)
  }
  return EXIT.ok
}

type PhaseRun = (
  argv: readonly string[],
  ctx: CliContext,
  deps: MainDeps,
) => number | Promise<number>

/** Each phase's runner, in the order the usage error names them. */
const RUNS = {
  status: runStatus,
  plan: runPlan,
  clean: runClean,
  setup: runSetup,
  config: runConfig,
  plugins: runPlugins,
  report: runReport,
  serve: runServe,
} satisfies Record<string, PhaseRun>
type Phase = keyof typeof RUNS
const PHASE_NAMES = Object.keys(RUNS) as Phase[]

/**
 * Resolves to an exit code; never exits the process. Only `process.env` itself
 * as `ctx.env` falls back to the OS account's home when `HOME` is unset, and
 * gets tiered-dirs' test-runner rules; any other env, a copy of it too, is the
 * only one read.
 */
export async function main(
  argv: readonly string[],
  ctx: CliContext,
  deps: MainDeps = {},
): Promise<number> {
  const [sub, ...rest] = argv
  const run: PhaseRun | undefined =
    sub !== undefined && Object.hasOwn(RUNS, sub) ? RUNS[sub as Phase] : undefined
  if (run !== undefined) {
    // It cleans one person's files; as root, a target or a root could reach everyone's.
    // `config` alone only reads the settings, and `report` one file, so they still answer.
    const changes = rest[0] === 'set' || rest[0] === 'unset'
    const reads = sub === 'report' || (sub === 'config' && !changes)
    if (!reads && (deps.uid ?? process.getuid?.()) === 0) {
      ctx.io.stderr(
        renderError('refusing to run as root; run it as the user whose files it cleans', NAME),
      )
      return EXIT.error
    }
    return run(rest, ctx, deps)
  }
  if (sub === '-h' || sub === '--help') {
    ctx.io.stdout(OVERVIEW)
    return EXIT.ok
  }
  // Nothing runs until a phase is named: the bare command explains them.
  if (sub === undefined) {
    ctx.io.stderr(OVERVIEW)
    return EXIT.usage
  }
  return usageError(
    ctx,
    NAME,
    `${JSON.stringify(sub)} is not a phase: name one of ${PHASE_NAMES.slice(0, -1).join(', ')} or ${PHASE_NAMES.at(-1)}, then the targets`,
  )
}
