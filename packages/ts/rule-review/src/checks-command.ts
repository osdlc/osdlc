/**
 * `rule-review checks <folder>`: run a folder of numbered check scripts.
 */
import { lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { defineCli, processIo } from '@osdlc/cli-tool'
import { Git } from '@osdlc/typed-git'

import {
  errorText,
  filesSince,
  forkPointOf,
  resolveBase,
  stagedFiles,
  trackedFiles,
  type Changeset,
} from './changeset.ts'
import {
  checksExitCode,
  formatPlan,
  formatReport,
  planChecks,
  runChecks,
  runToJson,
} from './checks.ts'
import {
  classify,
  EXIT_CODE,
  fail,
  flagAsValue,
  helpAsked,
  interrupted,
  usage,
  withInterrupt,
} from './exit.ts'
import { print, printJson } from './output.ts'
import { readCheckFolder } from './providers/check-folder.ts'

const CLI = defineCli({
  name: 'rule-review checks',
  summary: `Run a folder of check scripts.

Each executable file named <number>-<name> in <folder> is a check. Checks run one
at a time in number order, with the project root as cwd. A .md file is a prompt
check and is reported as skipped. Anything else is skipped with its reason.`,
  positionals: [{ name: 'folder', required: true, help: 'the folder of check scripts' }],
  flags: {
    base: {
      kind: 'string',
      valueName: 'rev',
      help: 'select by the files changed against <rev> and the working tree',
    },
    staged: { kind: 'boolean', help: 'select by the files staged in the index' },
    all: {
      kind: 'boolean',
      help: 'select by every tracked file on disk, so each check sees its whole scope',
    },
    dryRun: {
      kind: 'boolean',
      help: 'list what would run and what is skipped, without running anything',
    },
    json: { kind: 'boolean', help: 'print the results as one JSON document on stdout' },
    dir: {
      kind: 'string',
      short: 'C',
      valueName: 'dir',
      help: 'run from <dir>. The project root is its git top level, or <dir> itself outside git',
    },
  },
  epilogue: `--base, --staged and --all are mutually exclusive. With none, the changeset
is uncommitted work, as in bare rule-review. Outside git there is no changeset:
every script runs, with empty stdin and no CHECK_BASE.

Environment of each script
  CHECK_ROOT   absolute project root
  CHECK_NAME   the name after the number prefix, extension kept
  CHECK_ORDER  the number prefix
  CHECK_DIR    absolute path of <folder>
  CHECK_BASE   the commit the changeset was measured from: HEAD with no flag
               or --staged, the fork point of <rev> and HEAD with --base (so
               'git diff "$CHECK_BASE"' shows the same change), empty with --all.
               Before the first commit it is the empty tree

A script reads its in-scope changed files on stdin, one repo-relative path per
line. A script declares scope with '# applies_to: <glob>' lines in its leading
comments; several lines add up, and none means every file. A script whose scope
matches no changed file is skipped with 'no changed files in scope'.

A script may declare '# timeout: <seconds>' in its leading comments.
Default: 600.

Exit codes
  0    every check passed or was skipped
  1    a check failed or errored (non-zero exit, timeout, or signal)
  2    the command line cannot run as typed
  10   the run could not complete: the folder cannot be read, the changed
       files cannot be listed, a scope pattern cannot be read
  22   git is not installed, or cannot be run
  24   the directory does not exist, or a changeset flag was given outside git
  130  interrupted by SIGINT or SIGTERM; the running check is killed

Under --json a failure prints {"schemaVersion":1,"kind":"error",...} on stdout.`,
})

/** The `kind` of each `--json` document. */
const KIND = { run: 'checks', plan: 'checks-plan' } as const

interface ChecksOptions {
  dir: string
  base: string | undefined
  staged: boolean
  all: boolean
  dryRun: boolean
  json: boolean
  cwd: string
}

function parseChecks(argv: string[]): ChecksOptions | 'help' | { error: string } {
  if (helpAsked(argv)) {
    print(CLI.help())
    return 'help'
  }
  const parsed = CLI.parse(argv, processIo)
  if (parsed.status === 'help') return 'help'
  if (parsed.status === 'error') return { error: parsed.message }
  const v = parsed.values
  const dashed = flagAsValue(v, ['base', 'dir'])
  if (dashed !== undefined) return { error: dashed }
  const modes = [v.base !== undefined, v.staged, v.all].filter(Boolean).length
  if (modes > 1) return { error: '--base, --staged and --all are mutually exclusive' }
  return {
    dir: parsed.positionals[0]!,
    base: v.base,
    staged: v.staged,
    all: v.all,
    dryRun: v.dryRun,
    json: v.json,
    cwd: v.dir ?? process.cwd(),
  }
}

/** The changed files and `CHECK_BASE` label for the chosen mode. */
function changesetFor(git: Git, opts: ChecksOptions): Changeset {
  // HEAD, or the empty tree before the first commit, when HEAD names nothing yet.
  if (opts.staged) return { files: stagedFiles(git), base: forkPointOf(git, 'HEAD') }
  if (opts.all) return { files: trackedFiles(git).filter((f) => onDisk(git.cwd, f)), base: '' }
  // CHECK_BASE is the fork point the files were measured from, so a script
  // that diffs against it sees the same change its stdin lists.
  const ref = forkPointOf(git, resolveBase(git, opts.base ?? 'HEAD'))
  // Deleted paths are left out, as `--staged` leaves them out: a script cannot run on them.
  return { files: filesSince(git, ref, { existingOnly: true }), base: ref }
}

/** Whether a tracked path is in the working tree: the index keeps a file deleted but not staged. */
function onDisk(root: string, file: string): boolean {
  try {
    return lstatSync(join(root, file), { throwIfNoEntry: false }) !== undefined
  } catch {
    // Such as ENOTDIR, when a parent directory was replaced by a file.
    return false
  }
}

/** Print `body` as the command's one JSON document, of kind `kind`. */
function printDoc(kind: string, body: object): void {
  printJson({ schemaVersion: 1, kind, ...body }, 2)
}

/**
 * Run `rule-review checks` with `argv` (the arguments after `checks`) and
 * return the exit code.
 */
export async function checksMain(argv: string[]): Promise<number> {
  const json = argv.includes('--json')
  const opts = parseChecks(argv)
  if (opts === 'help') return EXIT_CODE.ok
  if ('error' in opts) return usage(opts.error, json, 'rule-review checks --help')

  const cwd = resolve(opts.cwd)
  const noRepository = { code: 'not-a-repository', exit: EXIT_CODE.noRepository }
  let topLevel: string | null
  try {
    topLevel = new Git(cwd).topLevel()
  } catch (err) {
    // A missing -C directory makes the spawn throw instead of returning null;
    // report it as no repository unless git itself is missing.
    const classified = classify(err)
    const known = classified.exit === EXIT_CODE.missingTool ? classified : noRepository
    return fail(`${cwd}: ${errorText(err)}`, opts.json, known)
  }
  const root = topLevel ?? cwd
  const dir = resolve(cwd, opts.dir)

  let folder
  try {
    folder = await readCheckFolder(dir)
  } catch (err) {
    return fail(`cannot read check folder ${dir}: ${errorText(err)}`, opts.json)
  }

  const explicit = opts.base !== undefined || opts.staged || opts.all
  if (topLevel === null && explicit) {
    return fail(`${cwd} is not inside a git repository`, opts.json, noRepository)
  }
  let changeset: Changeset | undefined
  try {
    changeset = topLevel === null ? undefined : changesetFor(new Git(root), opts)
  } catch (err) {
    return fail(`could not list changed files: ${errorText(err)}`, opts.json)
  }

  if (opts.dryRun) {
    let plan
    try {
      plan = planChecks(folder, changeset)
    } catch (err) {
      return fail(err, opts.json)
    }
    if (opts.json) printDoc(KIND.plan, plan)
    else print(formatPlan(plan))
    return EXIT_CODE.ok
  }

  let result
  try {
    result = await withInterrupt((signal) =>
      runChecks(folder, { projectRoot: root, changeset, signal }),
    )
  } catch (err) {
    return fail(err, opts.json)
  }
  const run = result.value
  // Interrupted, --json prints the error document instead of partial results,
  // as any other failure does; the text report still shows what ran.
  if (result.interrupted) {
    if (!opts.json) print(formatReport(run))
    return interrupted(opts.json, 'the running check was')
  }
  if (opts.json) printDoc(KIND.run, runToJson(run))
  else print(formatReport(run))
  return checksExitCode(run.results)
}
