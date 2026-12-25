/**
 * The `package-checks` command.
 *
 *   package-checks ts [<package dir> ...]    pack each TypeScript package and check it
 *   package-checks layer-smoke [<layer dir>]  build a Nuxt layer's tarball in a scratch Nuxt app
 *   package-checks rust                      check the shape of every crate in the Cargo workspace
 *   package-checks semver <Cargo.toml> <base-rev>
 *                                            a breaking change to a published crate sets its version
 *   package-checks ts-api [<package dir> ...] a breaking change to a package on npm has a breaking changeset
 *   package-checks affected [base] [head]    pick the packages a CI run checks
 *   package-checks affected-crates [base] [head]
 *                                            pick the crates a CI run checks
 *   package-checks stage [--dry-run] [--workflow <file>] [--environment <name>] <package dir> ...
 *                                            publish a new package's placeholder and add its trusted publisher
 *   package-checks first-release [--dry-run] [--yes] [--workflow <file>] [--environment <name>] <crate> ...
 *                                            publish a new crate's first version and add its trusted publisher
 *   package-checks publish [--dry-run] [--yes]
 *                                            find every library that needs a first release and publish it
 *   package-checks logins                    check the npm, crates.io and GitHub logins `stage` and `first-release` need
 *   package-checks unpublished               list the libraries that need a first release
 *   package-checks config <key>              print one setting, with the default filled in
 *
 * Every command but `layer-smoke` runs in the repository root, the working
 * directory, and reads its settings from `package-checks.json` there;
 * `first-release` reads the copy on `origin/main`. `layer-smoke` takes the
 * layer's folder, the working directory by default. It and `semver` read no
 * settings.
 */

import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { crateOutputs, pickCrates, readCrates } from './affected-crates.ts'
import {
  affectedOutputs,
  changedFiles,
  fileAt,
  LOCKFILE,
  pick,
  readFamilies,
  readLockfileImporters,
  readWorkspace,
} from './affected.ts'
import { changedLockedCrates, changedWorkspaceDependencies } from './cargo-workspace.ts'
import { checkTsPackages } from './check-ts.ts'
import { loadConfig } from './config.ts'
import { firstRelease } from './first-release.ts'
import { layerSmoke } from './layer-smoke.ts'
import { logins } from './logins.ts'
import { publish } from './publish.ts'
import { printSemverReport, semverCheck } from './semver.ts'
import { checkWorkspace } from './shape-rs.ts'
import { stage } from './stage.ts'
import { printTsApiReport, tsApiCheck } from './ts-api.ts'
import { findUnpublished, unpublishedText } from './unpublished.ts'

const USAGE = `usage: package-checks ts [<package dir> ...]
       package-checks layer-smoke [<layer dir>]
       package-checks rust
       package-checks semver <path/to/Cargo.toml> <base-rev>
       package-checks ts-api [<package dir> ...]
       package-checks affected [base] [head]
       package-checks affected-crates [base] [head]
       package-checks stage [--dry-run] [--workflow <file>] [--environment <name>] <package dir> ...
       package-checks first-release [--dry-run] [--yes] [--workflow <file>] [--environment <name>] <crate> ...
       package-checks publish [--dry-run] [--yes]
       package-checks logins
       package-checks unpublished
       package-checks config <key>`

/** The commands that take no options, only names, folders and revisions. */
const NO_OPTIONS = ['ts', 'layer-smoke', 'semver', 'affected', 'affected-crates']

/** Runs the command with `argv` (without the program name) and resolves to its exit code. */
export async function main(argv: string[], root: string = process.cwd()): Promise<number> {
  const [command, ...rest] = argv
  // A stray option is not read as a folder or a revision.
  const option = rest.find((a) => a.startsWith('-'))
  if (option !== undefined && NO_OPTIONS.includes(command!))
    return usage(`${command} takes no option ${option}`)
  try {
    switch (command) {
      case 'ts':
        return checkTsPackages(root, rest, loadConfig(root))
      case 'layer-smoke':
        if (rest.length > 1) return usage('layer-smoke takes at most one layer folder')
        return layerSmoke(resolve(root, rest[0] ?? '.'))
      case 'rust':
        return rust(root, rest)
      case 'semver': {
        const [manifest, base, ...extra] = rest
        if (manifest === undefined || base === undefined || extra.length > 0)
          return usage('semver takes a Cargo.toml and a base revision')
        return printSemverReport(await semverCheck(manifest, base, root))
      }
      case 'ts-api':
        return printTsApiReport(tsApiCheck(root, rest, { settings: loadConfig(root) }))
      case 'affected':
        return affected(root, rest)
      case 'affected-crates':
        return affectedCrates(root, rest)
      case 'stage':
        return stageCommand(root, rest)
      case 'first-release':
        return await firstReleaseCommand(root, rest)
      case 'publish': {
        const flags = new Set(rest)
        const known = ['--dry-run', '--yes']
        if (rest.some((a) => !known.includes(a)))
          return usage('publish takes only --dry-run and --yes')
        return await publish(root, { dryRun: flags.has('--dry-run'), yes: flags.has('--yes') })
      }
      case 'logins':
        if (rest.length > 0) return usage('logins takes no arguments')
        return await logins(root)
      case 'unpublished':
        if (rest.length > 0) return usage('unpublished takes no arguments')
        process.stdout.write(`${unpublishedText(await findUnpublished(root))}\n`)
        return 0
      case 'config':
        return config(root, rest)
      default:
        return usage(command === undefined ? 'no command' : `unknown command ${command}`)
    }
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`)
    return 1
  }
}

function usage(problem: string): number {
  process.stderr.write(`${problem}\n${USAGE}\n`)
  return 2
}

function rust(root: string, rest: string[]): number {
  if (rest.length > 0) return usage('rust takes no arguments')
  const settings = loadConfig(root)
  const results = checkWorkspace(root, settings)
  let failed = 0
  for (const { member, problems } of results) {
    if (problems.length === 0) continue
    failed++
    process.stderr.write(`FAILED: ${settings.rustWorkspace}/${member}\n`)
    for (const p of problems) process.stderr.write(`  ${p}\n`)
  }
  if (failed > 0) {
    process.stderr.write(`\n${failed} crate(s) failed\n`)
    return 1
  }
  process.stdout.write(`all ${results.length} crate(s) passed\n`)
  return 0
}

function affected(root: string, rest: string[]): number {
  if (rest.length > 2) return usage('affected takes at most a base and a head')
  const [base = 'HEAD^1', head = 'HEAD'] = rest
  const settings = loadConfig(root)
  const event = process.env['EVENT']
  const manifests = readWorkspace(root, settings)
  const files = event === 'pull_request' ? changedFiles(root, base, head) : null
  const lockfileImporters = lockfileChange(root, files, base, head)
  const packages = pick({
    event,
    files,
    manifests,
    families: readFamilies(root, settings),
    settings,
    lockfileImporters,
  })
  process.stdout.write(
    files === null ? 'checking every package\n' : `changed files: ${files.length}\n`,
  )
  writeOutputs(affectedOutputs(packages, manifests))
  return 0
}

function affectedCrates(root: string, rest: string[]): number {
  if (rest.length > 2) return usage('affected-crates takes at most a base and a head')
  const event = process.env['EVENT']
  // Only a pull request has a base without being given one.
  const [base = event === 'pull_request' ? 'HEAD^1' : undefined, head = 'HEAD'] = rest
  const settings = loadConfig(root)
  const files = base === undefined ? null : changedFiles(root, base, head)
  const crates = readCrates(root, settings)
  // A workspace file at both ends, when it changed and both can be read.
  const ends = (name: string): [string, string] | null => {
    const path = `${settings.rustWorkspace}/${name}`
    if (base === undefined || files === null || !files.includes(path)) return null
    const before = fileAt(root, base, path)
    const after = fileAt(root, head, path)
    return before === null || after === null ? null : [before, after]
  }
  const lock = ends('Cargo.lock')
  const manifest = ends('Cargo.toml')
  const names = [...crates.values()].map((c) => c.name)
  const picked = pickCrates({
    event,
    files,
    crates,
    manifests: readWorkspace(root, settings),
    families: readFamilies(root, settings),
    settings,
    lockfileImporters: base === undefined ? null : lockfileChange(root, files, base, head),
    cargoLockCrates: lock && changedLockedCrates(...lock, names),
    workspaceDependencies: manifest && changedWorkspaceDependencies(...manifest),
  })
  process.stdout.write(files === null ? 'no diff to read\n' : `changed files: ${files.length}\n`)
  writeOutputs(crateOutputs(picked))
  return 0
}

/**
 * The workspace folders a changed lockfile touches, printed too; null when
 * the lockfile did not change or the change cannot be narrowed.
 */
function lockfileChange(
  root: string,
  files: string[] | null,
  base: string,
  head: string,
): string[] | null {
  if (files === null || !files.includes(LOCKFILE)) return null
  const importers = readLockfileImporters(root, base, head)
  process.stdout.write(
    importers === null
      ? `${LOCKFILE} changed and cannot be narrowed\n`
      : `${LOCKFILE} changes what these install: ${importers.join(' ') || 'none'}\n`,
  )
  return importers
}

/** Prints the outputs, and appends them to `$GITHUB_OUTPUT` when it is set. */
function writeOutputs(outputs: Record<string, string>): void {
  const lines = Object.entries(outputs)
    .map(([k, v]) => `${k}=${v}\n`)
    .join('')
  process.stdout.write(lines)
  const output = process.env['GITHUB_OUTPUT']
  if (output) appendFileSync(output, lines)
}

/** Prints one setting: a string as it is, anything else as JSON. */
function config(root: string, rest: string[]): number {
  const [key, ...extra] = rest
  if (key === undefined || extra.length > 0) return usage('config takes one key')
  const settings = loadConfig(root)
  if (!Object.hasOwn(settings, key)) return usage(`unknown key ${key}`)
  const value = settings[key as keyof typeof settings]
  process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`)
  return 0
}

function stageCommand(root: string, rest: string[]): number {
  let parsed
  try {
    parsed = parseArgs({
      args: rest,
      options: {
        'dry-run': { type: 'boolean' },
        workflow: { type: 'string' },
        environment: { type: 'string' },
      },
      allowPositionals: true,
    })
  } catch (e) {
    return usage((e as Error).message)
  }
  if (parsed.positionals.length === 0) return usage('no package given')
  return stage(parsed.positionals, {
    dryRun: parsed.values['dry-run'],
    workflow: parsed.values.workflow,
    environment: parsed.values.environment,
    scope: loadConfig(root).scope,
    root,
  })
}

async function firstReleaseCommand(root: string, rest: string[]): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({
      args: rest,
      options: {
        'dry-run': { type: 'boolean' },
        yes: { type: 'boolean' },
        workflow: { type: 'string' },
        environment: { type: 'string' },
      },
      allowPositionals: true,
    })
  } catch (e) {
    return usage((e as Error).message)
  }
  if (parsed.positionals.length === 0) return usage('no crate given')
  return firstRelease(parsed.positionals, {
    dryRun: parsed.values['dry-run'],
    yes: parsed.values.yes,
    workflow: parsed.values.workflow,
    environment: parsed.values.environment,
    root,
  })
}
