/**
 * Picks the Rust crates a CI run checks.
 *
 *   package-checks affected-crates [base] [head]
 *
 * On a pull_request (`EVENT=pull_request`) it checks each crate with a file
 * changed between `base` (default `HEAD^1`) and `head` (default `HEAD`), plus
 * every crate of the workspace that depends on one of them, through any
 * dependency table of its Cargo.toml. A crate is also changed by a file:
 *
 * - under the suites folder `<families dir>/<family>/` of a family the
 *   registry lists, for each crate that implements or reads that family;
 * - under a folder `rustReads` names, for the crates it names: a file
 *   outside the crate that its tests read.
 *
 * Every crate is checked when a file changed that every crate builds from or
 * is checked with:
 *
 * - under the Cargo workspace folder but in no crate (the toolchain file);
 * - the workspace's Cargo.lock or Cargo.toml, when the change cannot be
 *   narrowed. It is narrowed to the crates whose locked dependencies differ
 *   (`changedLockedCrates`) and to the crates that take a
 *   `[workspace.dependencies]` entry that differs
 *   (`changedWorkspaceDependencies`);
 * - under the suites folder but in no family (the registry);
 * - one that matches a `rustShared` pattern;
 * - under a `rustTooling` package, or a workspace package one of those
 *   depends on at run time: the TypeScript the crate checks run;
 * - the lockfile, when it changes what the root or one of those packages
 *   installs, or when the two lockfiles cannot be compared.
 *
 * On any other event nothing is narrowed: every crate is checked when a
 * `base` is given and the pick from the diff is not empty, or when no `base`
 * is given or the diff fails; and none when the diff picks none.
 *
 * Outputs, written to `$GITHUB_OUTPUT` when it is set:
 *
 *   any       true when a crate is picked
 *   all       true when every crate is picked
 *   crates    JSON array of the picked crates' names
 *   packages  cargo's package flags for them: `--workspace` when every crate
 *             is picked, else `-p <name>` for each, empty when none is
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'

import { LOCKFILE, type Families, type Manifests } from './affected.ts'
import { OSDLC, type PackageChecksConfig } from './config.ts'
import { parseToml, workspaceMembers, type Table } from './shape-rs.ts'

/** One crate of the Cargo workspace. */
export interface Crate {
  /** The package name, which `cargo -p` takes. */
  name: string
  /** The folders of the workspace crates it depends on. */
  dependsOn: string[]
  /** The `[workspace.dependencies]` keys it takes with `workspace = true`. */
  inherits: string[]
}

/** Each crate of the workspace, by its folder from the repository root. */
export type Crates = Map<string, Crate>

/** The settings the crate pick reads. */
export type AffectedCratesSettings = Pick<
  PackageChecksConfig,
  'tsDir' | 'rustWorkspace' | 'families' | 'rustShared' | 'rustTooling' | 'rustReads'
>

/** The picked crates. */
export interface CratePick {
  /** True when every crate of the workspace is picked. */
  all: boolean
  /** The picked crates' names, sorted. */
  crates: string[]
}

const DEPENDENCY_TABLES = ['dependencies', 'dev-dependencies', 'build-dependencies']

/** Every dependency table of a manifest, the `[target.*]` ones too. */
function dependencyTables(manifest: Table): Table[] {
  const targets = Object.values((manifest['target'] ?? {}) as Table) as Table[]
  return [manifest, ...targets].flatMap((t) =>
    DEPENDENCY_TABLES.map((k) => t[k] as Table | undefined).filter((d) => d !== undefined),
  )
}

/** The member folders of the workspace at `rustDir`, from its `members`. */
function memberFolders(rustDir: string, members: string[]): string[] {
  return members.flatMap((member) => {
    if (!/[*?[\]{}]/.test(member)) return [member]
    // `crates/*`, the one glob a workspace usually has.
    const parent = member.slice(0, -2)
    if (!member.endsWith('/*') || /[*?[\]{}]/.test(parent))
      throw new Error(`cannot read the workspace member pattern ${member}`)
    return readdirSync(join(rustDir, parent))
      .filter((name) => existsSync(join(rustDir, parent, name, 'Cargo.toml')))
      .sort()
      .map((name) => `${parent}/${name}`)
  })
}

/**
 * The crates of the Cargo workspace at `settings.rustWorkspace` under `root`,
 * each with the workspace crates it depends on: a dependency with a `path`,
 * or one with `workspace = true` whose `[workspace.dependencies]` entry has
 * a `path`. Throws when a manifest is missing or does not parse.
 */
export function readCrates(root: string, settings: AffectedCratesSettings = OSDLC): Crates {
  const ws = settings.rustWorkspace
  const text = readFileSync(join(root, ws, 'Cargo.toml'), 'utf8')
  const shared = (parseToml(text)['workspace']?.dependencies ?? {}) as Table
  const manifests = new Map<string, Table>()
  for (const member of memberFolders(join(root, ws), workspaceMembers(text))) {
    const dir = posix.join(ws, member)
    manifests.set(dir, parseToml(readFileSync(join(root, dir, 'Cargo.toml'), 'utf8')))
  }
  const crates: Crates = new Map()
  for (const [dir, manifest] of manifests) {
    const dependsOn = new Set<string>()
    const inherits = new Set<string>()
    for (const table of dependencyTables(manifest)) {
      for (const [key, value] of Object.entries(table)) {
        if (typeof value !== 'object' || value === null) continue
        const dep = value as Table
        if (dep['workspace'] === true) inherits.add(key)
        const on =
          typeof dep['path'] === 'string'
            ? posix.join(dir, dep['path'])
            : dep['workspace'] === true && typeof shared[key]?.path === 'string'
              ? posix.join(ws, shared[key].path)
              : null
        // A crate may name itself, to turn on a feature for its own tests.
        if (on !== null && on !== dir && manifests.has(on)) dependsOn.add(on)
      }
    }
    const name = manifest['package']?.name
    if (typeof name !== 'string') throw new Error(`${dir}/Cargo.toml has no package.name`)
    crates.set(dir, { name, dependsOn: [...dependsOn].sort(), inherits: [...inherits].sort() })
  }
  return crates
}

/** `dirs` and every workspace package one of them depends on at run time. */
function withRuntimeDependencies(dirs: string[], manifests: Manifests): string[] {
  const dirOf = new Map([...manifests].map(([dir, pkg]) => [pkg.name, dir]))
  const out = new Set(dirs)
  for (const dir of out) {
    const pkg = manifests.get(dir)
    const names = Object.keys({
      ...pkg?.dependencies,
      ...pkg?.peerDependencies,
      ...pkg?.optionalDependencies,
    })
    for (const name of names) if (dirOf.has(name)) out.add(dirOf.get(name)!)
  }
  return [...out]
}

/**
 * The crates to check. `files` is the changed files, or null when there is
 * no diff to read. `manifests` is the TypeScript workspace, for the packages
 * `rustTooling` names. `lockfileImporters` is the workspace folders a change
 * to the lockfile touches (`readLockfileImporters`); without it, or with
 * null, a changed lockfile checks every crate. `cargoLockCrates` is the
 * crates a change to the workspace's Cargo.lock touches
 * (`changedLockedCrates`), and `workspaceDependencies` the
 * `[workspace.dependencies]` keys a change to its Cargo.toml touches
 * (`changedWorkspaceDependencies`); without either, or with null, a change
 * to that file checks every crate. Throws when `rustReads` names a crate the
 * workspace does not have, or `rustTooling` a package `manifests` does not.
 */
export function pickCrates({
  event,
  files,
  crates,
  manifests = new Map(),
  families = new Map(),
  settings = OSDLC,
  lockfileImporters = null,
  cargoLockCrates = null,
  workspaceDependencies = null,
}: {
  event: string | undefined
  files: string[] | null
  crates: Crates
  manifests?: Manifests
  families?: Families
  settings?: AffectedCratesSettings
  lockfileImporters?: string[] | null
  cargoLockCrates?: string[] | null
  workspaceDependencies?: string[] | null
}): CratePick {
  const every: CratePick = { all: true, crates: [...crates.values()].map((c) => c.name).sort() }
  if (files === null) return every
  const dirOf = new Map([...crates].map(([dir, c]) => [c.name, dir]))
  const reads = Object.entries(settings.rustReads).map(([prefix, names]) => ({
    prefix,
    dirs: names.map((name) => {
      const dir = dirOf.get(name)
      if (dir === undefined) throw new Error(`rustReads: ${prefix} names an unknown crate ${name}`)
      return dir
    }),
  }))
  const shared = settings.rustShared.map((p) => new RegExp(p))
  const tooling = withRuntimeDependencies(
    settings.rustTooling.map((name) => {
      const dir = `${settings.tsDir}/${name}`
      if (!manifests.has(dir)) throw new Error(`rustTooling names an unknown package ${name}`)
      return dir
    }),
    manifests,
  )
  const ws = `${settings.rustWorkspace}/`
  const suites = `${posix.dirname(settings.families)}/`
  const under = (file: string, dir: string) => file.startsWith(`${dir}/`)

  const out = new Set<string>()
  let all = false
  for (const file of files) {
    if (file === LOCKFILE) {
      all ||=
        lockfileImporters === null ||
        lockfileImporters.some((dir) => dir === '.' || tooling.includes(dir))
      continue
    }
    if (shared.some((re) => re.test(file)) || tooling.some((dir) => under(file, dir))) all = true
    if (file === `${ws}Cargo.lock`) {
      if (cargoLockCrates === null) all = true
      else for (const name of cargoLockCrates) if (dirOf.has(name)) out.add(dirOf.get(name)!)
    } else if (file === `${ws}Cargo.toml`) {
      if (workspaceDependencies === null) all = true
      else
        for (const [dir, { inherits }] of crates)
          if (inherits.some((key) => workspaceDependencies.includes(key))) out.add(dir)
    } else if (file.startsWith(ws)) {
      const dir = [...crates.keys()].find((d) => under(file, d))
      if (dir === undefined) all = true
      else out.add(dir)
    }
    if (file.startsWith(suites)) {
      const family = families.get(file.slice(suites.length).split('/')[0]!)
      // A file of the suites folder itself, or of a folder the registry does
      // not list, may be read by any crate.
      if (family === undefined || !file.slice(suites.length).includes('/')) all = true
      else
        for (const d of [...family.implementations, ...family.readers])
          if (crates.has(d)) out.add(d)
    }
    for (const { prefix, dirs } of reads)
      if (file.startsWith(prefix)) for (const d of dirs) out.add(d)
  }
  // Add dependents until nothing changes.
  for (let grew = true; grew;) {
    grew = false
    for (const [dir, { dependsOn }] of crates) {
      if (!out.has(dir) && dependsOn.some((d) => out.has(d))) {
        out.add(dir)
        grew = true
      }
    }
  }
  if (all || out.size === crates.size) return every
  if (out.size === 0) return { all: false, crates: [] }
  // Only a pull request is narrowed.
  if (event !== 'pull_request') return every
  return { all: false, crates: [...out].map((dir) => crates.get(dir)!.name).sort() }
}

/** The outputs for the picked crates. */
export function crateOutputs({ all, crates }: CratePick): Record<string, string> {
  return {
    any: String(crates.length > 0),
    all: String(all),
    crates: JSON.stringify(crates),
    packages: all ? '--workspace' : crates.map((name) => `-p ${name}`).join(' '),
  }
}
