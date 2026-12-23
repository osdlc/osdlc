/**
 * Reads a repository from disk and runs the checks in `checks.ts` on it, and
 * runs the suites' generators. The standard is S-conformance-suites in
 * osdlc/osdlc.
 */

import { existsSync, readFileSync, readdirSync, realpathSync, statSync, type Stats } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'

import { streamRunner } from '@osdlc/command-seam'
import { parse as parseToml } from 'smol-toml'

import {
  bumpVersion,
  configProblems,
  generatorBuildFilters,
  isObject,
  pendingBumps,
  readsAcross,
  registryProblems,
  suiteProblems,
  suiteReaders,
  unlistedPairs,
  versionProblems,
  type Family,
  type Implementation,
} from './checks.ts'
import { readConfig, type ConformanceConfig } from './config.ts'

/** Where the registry is, relative to the repository root, unless a caller names another. */
export const DEFAULT_FAMILIES = 'packages/conformance/families.json'

/** Where to look. */
export interface RepoOptions {
  /** The families file, relative to the root. Its directory holds the suites and config.json. */
  families?: string | undefined
}

/** The suites directory relative to the root, with `/`. */
function suitesDir(options: RepoOptions): string {
  return dirname(options.families ?? DEFAULT_FAMILIES).replaceAll('\\', '/')
}

/** The settings, or the problems with config.json. */
function loadConfig(
  root: string,
  options: RepoOptions,
): { config: ConformanceConfig } | { problems: string[] } {
  const file = join(root, suitesDir(options), 'config.json')
  if (!existsSync(file)) return readConfig(undefined)
  try {
    return readConfig(JSON.parse(readFileSync(file, 'utf8')))
  } catch (e) {
    return { problems: [`config.json: ${(e as Error).message}`] }
  }
}

/** The JSON in `file`, relative to the root. Throws an error that names the file. */
function readJson(root: string, file: string): unknown {
  try {
    return JSON.parse(readFileSync(join(root, file), 'utf8'))
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}`, { cause: e })
  }
}

/** The TOML in `file`, relative to the root. Throws an error that names the file. */
function readToml(root: string, file: string): Record<string, unknown> {
  try {
    return parseToml(readFileSync(join(root, file), 'utf8'))
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}`, { cause: e })
  }
}

/** What `path` is, following symlinks, or null for a symlink that leads nowhere or to itself. */
function statOf(path: string): Stats | null {
  try {
    return statSync(path)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') return null
    throw e
  }
}

/** The test sources under `dir`/tests: its TypeScript, JavaScript and Rust files. */
function testSources(root: string, dir: string): string[] {
  const out: string[] = []
  // The real paths of the directories read, so that each is read once however
  // many symlinks lead to it.
  const seen = new Set<string>()
  const walk = (d: string): void => {
    if (!existsSync(d)) return
    const real = realpathSync(d)
    if (seen.has(real)) return
    seen.add(real)
    for (const n of readdirSync(d)) {
      if (n === 'node_modules' || n === 'target' || n === 'dist') continue
      const p = join(d, n)
      const stat = statOf(p)
      if (stat?.isDirectory() === true) walk(p)
      else if (stat?.isFile() === true && /\.([cm]?[jt]s|[jt]sx|rs)$/.test(n))
        out.push(readFileSync(p, 'utf8'))
    }
  }
  walk(join(root, dir, 'tests'))
  return out
}

/**
 * The version in an implementation's manifest, or null when it states none.
 * Throws an error that names the manifest when it does not parse.
 */
function versionOf(root: string, impl: Implementation): string | null {
  const ts = impl.language === 'ts'
  const file = `${impl.dir}/${ts ? 'package.json' : 'Cargo.toml'}`
  if (!existsSync(join(root, file))) return null
  const pkg = ts ? readJson(root, file) : readToml(root, file)['package']
  return isObject(pkg) && typeof pkg['version'] === 'string' ? pkg['version'] : null
}

/** Files in .changeset/ that Changesets does not read as changesets. */
const NOT_CHANGESETS = /^(\..*|readme\.md)$/i
const AGENT_FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']

/** The pending changeset bumps, by package name. Throws on a changeset it cannot read. */
function changesetBumps(root: string): Map<string, string> {
  const dir = join(root, '.changeset')
  if (!existsSync(dir)) return new Map()
  return pendingBumps(
    readdirSync(dir)
      .filter((n) => n.endsWith('.md') && !NOT_CHANGESETS.test(n) && !AGENT_FILES.includes(n))
      .map((n): [string, string] => [`.changeset/${n}`, readFileSync(join(dir, n), 'utf8')]),
  )
}

/**
 * Every problem in the repository at `root`. A problem with the registry,
 * config.json or the .changeset files is returned without checking further.
 */
export function checkRepo(root: string, options: RepoOptions = {}): string[] {
  const suites = suitesDir(options)
  const registryFile = join(root, options.families ?? DEFAULT_FAMILIES)
  if (!existsSync(registryFile)) return [`${options.families ?? DEFAULT_FAMILIES} is missing`]
  const loaded = loadConfig(root, options)
  if ('problems' in loaded) return loaded.problems
  const { config } = loaded
  let raw: unknown
  let problems: string[]
  let bumps: Map<string, string>
  try {
    raw = readJson(root, options.families ?? DEFAULT_FAMILIES)
    problems = registryProblems(raw, config.libraries)
    if (problems.length > 0) return problems
    const configFile = '.changeset/config.json'
    const configProblem = configProblems(
      existsSync(join(root, configFile)) ? readJson(root, configFile) : null,
      existsSync(join(root, '.changeset/pre.json')),
    )
    if (configProblem.length > 0) return configProblem
    bumps = changesetBumps(root)
  } catch (e) {
    return [(e as Error).message]
  }
  const families = raw as Record<string, Family>

  for (const [name, f] of Object.entries(families)) {
    problems.push(...familyProblems(root, suites, name, f, bumps, config))
  }
  for (const family of Object.keys(config.catchingUp)) {
    if (!Object.hasOwn(families, family))
      problems.push(`config.json: catchingUp names ${family}, which families.json does not list`)
  }

  const listed = new Map<string, Set<string>>()
  for (const [name, f] of Object.entries(families)) {
    for (const i of [...f.implementations, ...(f.readers ?? [])]) {
      if (!listed.has(i.dir)) listed.set(i.dir, new Set())
      listed.get(i.dir)!.add(name)
    }
  }
  const registered = new Set(
    Object.values(families).flatMap((f) => f.implementations.map((i) => i.dir)),
  )
  const libraries = Object.values(config.libraries).flatMap((d) =>
    existsSync(join(root, d))
      ? readdirSync(join(root, d))
          .filter((n) => statOf(join(root, d, n))?.isDirectory() === true)
          .map((n) => `${d}/${n}`)
      : [],
  )
  for (const dir of Object.keys(config.skipScan)) {
    if (!libraries.includes(dir))
      problems.push(`config.json: skipScan names ${dir}, which is not a library`)
  }
  for (const dir of config.unmigrated) {
    if (!libraries.includes(dir))
      problems.push(`config.json: unmigrated names ${dir}, which is not a library`)
  }
  const librariesIn = (language: string): string[] =>
    libraries.filter((d) => d.startsWith(`${config.libraries[language]}/`))
  problems.push(
    ...unlistedPairs(
      { rust: librariesIn('rust'), ts: librariesIn('ts') },
      registered,
      new Set(config.unmigrated),
      config,
      { rust: config.libraries['rust']!, ts: config.libraries['ts']! },
    ),
  )
  const sources = new Map(
    libraries.filter((d) => config.skipScan[d] === undefined).map((d) => [d, testSources(root, d)]),
  )
  for (const [dir, named] of suiteReaders(sources, basename(suites))) {
    for (const family of named) {
      // Beside a registry at the root any `./<folder>/<file>.json` looks like a suite path.
      if (suites === '.' && !Object.hasOwn(families, family)) continue
      if (listed.get(dir)?.has(family) !== true) {
        problems.push(`${dir}: reads the ${family} suite but families.json does not list it`)
      }
    }
  }
  const unmigrated = new Set(config.unmigrated)
  for (const [dir, s] of sources) {
    const across = readsAcross(dir, s, config.libraries)
    if (across && !unmigrated.has(dir)) {
      problems.push(
        `${dir}: reads the other language's fixtures; move them to a suite in ${suites}/`,
      )
    }
    if (!across && unmigrated.has(dir)) {
      problems.push(
        `${dir}: listed in unmigrated but reads no other language's fixtures; remove it`,
      )
    }
  }
  return problems
}

/** The problems with one family: its files, its implementations and their versions. */
function familyProblems(
  root: string,
  suites: string,
  name: string,
  f: Family,
  bumps: Map<string, string>,
  config: ConformanceConfig,
): string[] {
  const problems: string[] = []
  const dir = join(root, suites, name)
  if (!existsSync(join(dir, 'README.md')))
    problems.push(`${name}: ${suites}/${name}/README.md is missing`)
  if (f.implementations.length === 1 && !existsSync(join(dir, 'SPEC.md'))) {
    problems.push(
      `${name}: a family with one implementation states its format in ${suites}/${name}/SPEC.md`,
    )
  }
  const files = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.json')) : []
  if (files.length === 0) problems.push(`${name}: no suite file in ${suites}/${name}/`)
  if (files.includes('suite.json') && files.length > 1)
    problems.push(`${name}: suite.json and section files are not mixed`)
  for (const s of files) {
    const file = `${suites}/${name}/${s}`
    let json: unknown
    try {
      json = JSON.parse(readFileSync(join(dir, s), 'utf8'))
    } catch (err) {
      problems.push(`${file}: ${(err as Error).message}`)
      continue
    }
    problems.push(...suiteProblems(file, json, name, f.reference))
  }
  for (const r of f.readers ?? []) {
    if (f.implementations.some((i) => i.dir === r.dir))
      problems.push(`${name}: ${r.dir} is both an implementation and a reader`)
    if (!existsSync(join(root, r.dir))) {
      problems.push(`${name}: ${r.dir} does not exist`)
      continue
    }
    problems.push(...readsSuite(root, suites, name, r.dir))
  }
  const versions: Record<string, string> = {}
  for (const impl of f.implementations) {
    if (!existsSync(join(root, impl.dir))) {
      problems.push(`${name}: ${impl.dir} does not exist`)
      continue
    }
    try {
      const v = versionOf(root, impl)
      if (v === null) problems.push(`${name}: cannot read the version of ${impl.dir}`)
      else versions[impl.dir] = v
    } catch (e) {
      problems.push(`${name}: ${(e as Error).message}`)
    }
    problems.push(...readsSuite(root, suites, name, impl.dir))
  }
  // With a version missing, whether the family is level is not known.
  if (Object.keys(versions).length < f.implementations.length) return problems
  try {
    const released = Object.fromEntries(
      f.implementations.flatMap((i) => {
        const bump = i.language === 'ts' ? bumps.get(i.name) : undefined
        return bump === undefined ? [] : [[i.dir, bumpVersion(versions[i.dir]!, bump)]]
      }),
    )
    problems.push(...versionProblems(name, versions, released, config.catchingUp))
  } catch (e) {
    problems.push(`${name}: ${(e as Error).message}`)
  }
  return problems
}

/** The problem when no test under `dir` names the family's suite. */
function readsSuite(root: string, suites: string, family: string, dir: string): string[] {
  const named = suiteReaders(new Map([[dir, testSources(root, dir)]]), basename(suites)).get(dir)
  return named?.has(family) === true
    ? []
    : [`${family}: no test under ${dir}/tests names a suite file in ${suites}/${family}/`]
}

/** The suite files of one family, by name, with their contents. */
function suiteFiles(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  if (!existsSync(dir)) return out
  for (const n of readdirSync(dir).filter((n) => n.endsWith('.json')))
    out.set(n, readFileSync(join(dir, n), 'utf8'))
  return out
}

/** Runs one command with the output shown as it runs, and returns its exit code. */
export type Run = (command: string, args: string[], cwd: string) => number

/** The default {@link Run}: inherits stdio, so a build's or generator's output shows live. */
export const streamRun: Run = (command, args, cwd) =>
  streamRunner(command).run(args, { cwd }).exitCode

/** A suite file a generator changed, added or removed, and the generator that did. */
export interface Regenerated {
  /** The file, relative to the root. */
  file: string
  generator: string
}

/** What {@link regenerate} needs besides the root. */
export interface RegenerateOptions extends RepoOptions {
  /** Only the families whose reference is this language. */
  reference?: string | undefined
  /** Runs the build and the generators; defaults to {@link streamRun}. */
  run?: Run | undefined
  /** Where progress lines go; defaults to stdout. */
  log?: ((line: string) => void) | undefined
}

/**
 * Builds what the generators import, runs each family's generator,
 * `reference` limiting them to one language, and returns each suite file a
 * generator changed, added or removed. The new files stay on disk. A build or
 * generator that fails throws.
 */
export function regenerate(root: string, options: RegenerateOptions = {}): Regenerated[] {
  const { reference } = options
  const run = options.run ?? streamRun
  const log = options.log ?? ((line: string) => process.stdout.write(`${line}\n`))
  const suites = suitesDir(options)
  const loaded = loadConfig(root, options)
  if ('problems' in loaded) throw new Error(loaded.problems.join('\n'))
  const families = readJson(root, options.families ?? DEFAULT_FAMILIES) as Record<string, Family>
  const must = (command: string, args: string[], cwd: string): void => {
    const code = run(command, args, cwd)
    if (code !== 0) throw new Error(`${[command, ...args].join(' ')} exited ${code}`)
  }
  const filters = generatorBuildFilters(families, reference)
  if (filters.length > 0) {
    const build = [...filters, '--if-present', 'run', 'build']
    log(`pnpm ${build.join(' ')}`)
    must('pnpm', build, root)
  }
  const changed: Regenerated[] = []
  for (const [name, f] of Object.entries(families)) {
    if (reference !== undefined && f.reference !== reference) continue
    const dir = join(root, suites, name)
    const before = suiteFiles(dir)
    const [cmd, ...args] = f.generator.split(' ')
    // A Rust generator runs in the Cargo workspace, the crates' parent directory.
    const cwd = f.reference === 'rust' ? join(root, loaded.config.libraries['rust']!) : root
    log(`${name}: ${f.generator}`)
    must(cmd!, args, cwd)
    const after = suiteFiles(dir)
    for (const file of new Set([...before.keys(), ...after.keys()])) {
      if (before.get(file) !== after.get(file)) {
        changed.push({
          file: relative(root, join(dir, file)).replaceAll('\\', '/'),
          generator: f.generator,
        })
      }
    }
  }
  return changed
}
