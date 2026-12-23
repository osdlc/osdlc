/**
 * Picks the TypeScript packages a CI run checks.
 *
 *   package-checks affected [base] [head]
 *
 * On a pull_request (`EVENT=pull_request`) it checks each package with a file
 * changed between `base` (default `HEAD^1`, the base branch side of the merge
 * commit) and `head` (default `HEAD`), plus every package that depends on one
 * of them. A change under `<rustWorkspace>/<name>/` counts as a change to
 * `<tsDir>/<name>`, since a TypeScript twin reads its crate's fixtures; a
 * `-wasm` crate counts for the package without the suffix, or for the package
 * of the same name, and `rustTwinNames` maps a crate to a package with another
 * name. A change under the suites folder `<families dir>/<family>/`, or under
 * any implementation of a family the registry lists, counts for each
 * TypeScript implementation and reader of that family; a change under a reader
 * alone does not run the others. Every package is checked on any
 * other event, when a shared file changed (see {@link sharedPatterns}), or
 * when the diff fails.
 *
 * The lockfile is a shared file, but a change to it is narrowed when the two
 * lockfiles can be compared (see {@link readLockfileImporters}): it counts as a
 * change to each package whose installed dependencies differ, and checks
 * every package only when those of the root, or of a package a shared
 * pattern covers, differ.
 *
 * Outputs, written to `$GITHUB_OUTPUT` when it is set:
 *
 *   packages  JSON array of the package folders to check
 *   filter    pnpm --filter flags for them
 *   build     pnpm --filter flags for them and their workspace dependencies,
 *             which a build needs first
 *   dirs      the folders, space-separated, for `package-checks ts`
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { Git } from '@osdlc/typed-git'

import { DEFAULT_SHARED, OSDLC, type PackageChecksConfig } from './config.ts'
import { changedImporters } from './lockfile.ts'

/** The pnpm lockfile, at the repository root. */
export const LOCKFILE = 'pnpm-lock.yaml'

/** Each family's implementation and reader folders, by family. */
export type Families = Map<string, { implementations: string[]; readers: string[] }>

/** The parts of a package.json these rules read. */
export interface Manifest {
  name: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

/** Each TypeScript package's manifest, by its folder. */
export type Manifests = Map<string, Manifest>

/** The settings the pick reads. */
export type AffectedSettings = Pick<
  PackageChecksConfig,
  'tsDir' | 'rustWorkspace' | 'families' | 'shared' | 'rustTwinNames'
>

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Every pattern whose match checks every package: the defaults, the registry, and `shared`. */
export function sharedPatterns(settings: AffectedSettings = OSDLC): RegExp[] {
  return [...DEFAULT_SHARED, `^${escape(settings.families)}$`, ...settings.shared].map(
    (p) => new RegExp(p),
  )
}

/** The families in the registry at `root`, or none when it is absent. */
export function readFamilies(root: string, settings: AffectedSettings = OSDLC): Families {
  const file = join(root, settings.families)
  if (!existsSync(file)) return new Map()
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<
    string,
    { implementations: { dir: string }[]; readers?: { dir: string }[] }
  >
  return new Map(
    Object.entries(raw).map(([name, f]) => [
      name,
      {
        implementations: f.implementations.map((i) => i.dir),
        readers: (f.readers ?? []).map((r) => r.dir),
      },
    ]),
  )
}

/** Each TypeScript package's manifest under `root`, by its folder. */
export function readWorkspace(root: string, settings: AffectedSettings = OSDLC): Manifests {
  const manifests: Manifests = new Map()
  const dir = join(root, settings.tsDir)
  if (!existsSync(dir)) return manifests
  for (const name of readdirSync(dir).sort()) {
    const file = join(dir, name, 'package.json')
    if (existsSync(file))
      manifests.set(`${settings.tsDir}/${name}`, JSON.parse(readFileSync(file, 'utf8')))
  }
  return manifests
}

/** The workspace packages each package depends on, by folder. */
function dependencies(manifests: Manifests): Map<string, string[]> {
  const dirOf = new Map([...manifests].map(([dir, pkg]) => [pkg.name, dir]))
  const deps = new Map<string, string[]>()
  for (const [dir, pkg] of manifests) {
    const names = Object.keys({
      ...pkg.dependencies,
      ...pkg.devDependencies,
      ...pkg.peerDependencies,
      ...pkg.optionalDependencies,
    })
    deps.set(
      dir,
      names.filter((n) => dirOf.has(n)).map((n) => dirOf.get(n)!),
    )
  }
  return deps
}

/**
 * The package folders to check, sorted. `files` is the changed files, or null
 * when the diff failed. `lockfileImporters` is the workspace folders a change
 * to the lockfile touches (see {@link readLockfileImporters}); without it, or
 * with null, a changed lockfile checks every package.
 */
export function pick({
  event,
  files,
  manifests,
  families = new Map(),
  settings = OSDLC,
  lockfileImporters = null,
}: {
  event: string | undefined
  files: string[] | null
  manifests: Manifests
  families?: Families
  settings?: AffectedSettings
  lockfileImporters?: string[] | null
}): string[] {
  const shared = sharedPatterns(settings)
  const every = () => [...manifests.keys()].sort()
  if (event !== 'pull_request' || files === null) return every()
  // The folders the lockfile change touches, when it changed and is narrowed.
  const locked = files.includes(LOCKFILE) ? lockfileImporters : null
  if (
    files.some((f) => !(f === LOCKFILE && locked !== null) && shared.some((re) => re.test(f))) ||
    // The root's dependencies are the tools every package is checked with, and
    // a package `shared` covers brings its own, such as publint.
    locked?.some((dir) => dir === '.' || shared.some((re) => re.test(`${dir}/package.json`))) ===
      true
  ) {
    return every()
  }
  const suites = dirname(settings.families)
  const library = new RegExp(
    `^(${escape(settings.tsDir)}|${escape(settings.rustWorkspace)})/([^/]+)/`,
  )
  const out = new Set<string>((locked ?? []).filter((dir) => manifests.has(dir)))
  for (const file of files) {
    for (const [family, { implementations, readers }] of families) {
      if (
        file.startsWith(`${suites}/${family}/`) ||
        implementations.some((d) => file.startsWith(`${d}/`))
      ) {
        for (const d of [...implementations, ...readers]) if (manifests.has(d)) out.add(d)
      }
    }
    const m = library.exec(file)
    if (m === null) continue
    const name = m[2]!
    const names =
      m[1] === settings.rustWorkspace
        ? [name, name.replace(/-wasm$/, ''), settings.rustTwinNames[name] ?? name]
        : [name]
    for (const n of names)
      if (manifests.has(`${settings.tsDir}/${n}`)) out.add(`${settings.tsDir}/${n}`)
  }
  // Add dependents until nothing changes.
  const deps = dependencies(manifests)
  for (let grew = true; grew;) {
    grew = false
    for (const [dir, on] of deps) {
      if (!out.has(dir) && on.some((d) => out.has(d))) {
        out.add(dir)
        grew = true
      }
    }
  }
  return [...out].sort()
}

/** `dirs` and every workspace package they depend on, sorted. */
export function withDependencies(dirs: string[], manifests: Manifests): string[] {
  const deps = dependencies(manifests)
  const out = new Set(dirs)
  for (const dir of out) for (const d of deps.get(dir) ?? []) out.add(d)
  return [...out].sort()
}

/** The files changed between `base` and `head`, or null when the diff fails. */
export function changedFiles(root: string, base: string, head: string): string[] | null {
  try {
    // noRenames lists a moved file's old path too, so its old package counts.
    return new Git(root).diffNameOnly({ noRenames: true, rangeArgs: [base, head] })
  } catch {
    return null
  }
}

/**
 * The workspace folders whose installed dependencies differ between the
 * lockfiles at `base` and `head`, `.` for the root, or null when either is
 * missing or the two cannot be compared; see {@link changedImporters}.
 */
export function readLockfileImporters(root: string, base: string, head: string): string[] | null {
  const before = fileAt(root, base, LOCKFILE)
  const after = fileAt(root, head, LOCKFILE)
  return before === null || after === null ? null : changedImporters(before, after)
}

/** `path` at `rev`, or null when it is not there or git fails. */
export function fileAt(root: string, rev: string, path: string): string | null {
  try {
    return new Git(root).showAtRev(rev, path)
  } catch {
    return null
  }
}

/** The outputs for the picked packages. */
export function affectedOutputs(packages: string[], manifests: Manifests): Record<string, string> {
  const filter = (dirs: string[]) => dirs.map((d) => `--filter ./${d}`).join(' ')
  return {
    packages: JSON.stringify(packages),
    filter: filter(packages),
    build: filter(withDependencies(packages, manifests)),
    dirs: packages.join(' '),
  }
}
