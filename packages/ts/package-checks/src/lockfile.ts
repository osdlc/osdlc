/**
 * Which workspace projects a pnpm-lock.yaml change reaches.
 *
 * A lockfile records each project under `importers`, with the version every
 * dependency resolved to, and each resolved package under `packages` (what it
 * is) and `snapshots` (what it depends on in turn). A project is affected when
 * its own entry changed, or when a package it reaches, however deep, did.
 *
 * Anything this cannot account for throws, and `affected` then checks every
 * package: another lockfile version, a changed setting or override, a
 * reference to an entry that is not there, an entry nothing refers to.
 */

import { posix } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { Git } from '@osdlc/typed-git'
import { parse } from 'yaml'

/** The lockfile, at the repository root. */
export const LOCKFILE = 'pnpm-lock.yaml'

/** The root project's key in `importers`. */
export const ROOT_IMPORTER = '.'

type Table = Record<string, unknown>

interface Lockfile {
  importers: Table
  packages: Table
  snapshots: Table
  catalogs: Table
  /** Every other top-level key: the version, the settings, overrides and so on. */
  rest: Table
}

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies']

/** `value` as a mapping; an absent one is empty. Throws on any other value. */
function table(value: unknown, what: string): Table {
  if (value === undefined) return {}
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(`${LOCKFILE}: ${what} is not a mapping`)
  return value as Table
}

/** The value of an own key, so a package named `constructor` finds nothing. */
const own = (t: Table, key: string): unknown => (Object.hasOwn(t, key) ? t[key] : undefined)

function readLockfile(text: string): Lockfile {
  const { importers, packages, snapshots, catalogs, ...rest } = table(parse(text), 'the file')
  if (typeof rest['lockfileVersion'] !== 'string' || !rest['lockfileVersion'].startsWith('9.'))
    throw new Error(`${LOCKFILE}: lockfileVersion is not 9`)
  if (importers === undefined) throw new Error(`${LOCKFILE}: no importers`)
  return {
    importers: table(importers, 'importers'),
    packages: table(packages, 'packages'),
    snapshots: table(snapshots, 'snapshots'),
    catalogs: table(catalogs, 'catalogs'),
    rest,
  }
}

/** The `snapshots` key a dependency resolved to. An aliased one names the package itself. */
function snapshotKey(lock: Lockfile, name: string, version: string): string {
  const key = [`${name}@${version}`, version].find((k) => Object.hasOwn(lock.snapshots, k))
  if (key === undefined) throw new Error(`${LOCKFILE}: no snapshot for ${name}@${version}`)
  return key
}

/** The `packages` entry of a snapshot, whose key adds the peers it resolved with. */
function packageEntry(lock: Lockfile, key: string): unknown {
  return own(lock.packages, key.replace(/\(.*$/, ''))
}

/** The snapshots a snapshot depends on. */
function snapshotEdges(lock: Lockfile, key: string): string[] {
  const snapshot = table(own(lock.snapshots, key), key)
  return DEPENDENCY_FIELDS.flatMap((field) =>
    Object.entries(table(own(snapshot, field), `${key} ${field}`)).map(([name, version]) => {
      if (typeof version !== 'string')
        throw new Error(`${LOCKFILE}: ${key}: ${name} has no version`)
      return snapshotKey(lock, name, version)
    }),
  )
}

/** One dependency of an importer. */
interface Dependency {
  name: string
  specifier: string
  version: string
}

function importerDependencies(lock: Lockfile, importer: string): Dependency[] {
  const entry = table(own(lock.importers, importer), importer)
  return DEPENDENCY_FIELDS.flatMap((field) =>
    Object.entries(table(own(entry, field), `${importer} ${field}`)).map(([name, value]) => {
      const { specifier, version } = table(value, `${importer} ${name}`)
      if (typeof specifier !== 'string' || typeof version !== 'string')
        throw new Error(`${LOCKFILE}: ${importer}: ${name} has no specifier or version`)
      return { name, specifier, version }
    }),
  )
}

/** The catalog entry behind a `catalog:` specifier: its range is what a published package names. */
function catalogEntry(lock: Lockfile, { name, specifier }: Dependency): unknown {
  if (!specifier.startsWith('catalog:')) return undefined
  const catalog = specifier.slice('catalog:'.length) || 'default'
  return own(table(own(lock.catalogs, catalog), `catalog ${catalog}`), name)
}

/**
 * The importers whose dependencies differ between `base` and `head`, sorted:
 * their folders from the repository root, or `.` for the root project. An
 * importer that links another reaches what that one reaches. One that only
 * `base` has counts, since its package may still be there. Throws when either text is
 * not a lockfile this can account for in full.
 */
export function changedImporters(base: string, head: string): string[] {
  const before = readLockfile(base)
  const after = readLockfile(head)
  if (!isDeepStrictEqual(before.rest, after.rest))
    throw new Error(`${LOCKFILE}: a setting for the whole workspace changed`)

  // Each node is an importer or a snapshot, with the nodes it leads to. The
  // two are kept in separate maps because their keys could be equal.
  const changed = new Set<string>()
  const edges = new Map<string, string[]>()
  for (const key of Object.keys(after.snapshots)) {
    const pkg = packageEntry(after, key)
    if (pkg === undefined) throw new Error(`${LOCKFILE}: no package for ${key}`)
    edges.set(key, snapshotEdges(after, key))
    if (
      !isDeepStrictEqual(own(before.snapshots, key), own(after.snapshots, key)) ||
      !isDeepStrictEqual(packageEntry(before, key), pkg)
    )
      changed.add(key)
  }

  const changedDirs = new Set<string>()
  const links = new Map<string, string[]>()
  const direct = new Map<string, string[]>()
  for (const importer of Object.keys(after.importers)) {
    const deps = importerDependencies(after, importer)
    const isLink = (d: Dependency) => d.version.startsWith('link:')
    links.set(
      importer,
      deps.filter(isLink).map((d) => {
        const dir = posix.join(importer, d.version.slice('link:'.length))
        if (!Object.hasOwn(after.importers, dir))
          throw new Error(`${LOCKFILE}: ${importer} links ${dir}, which is not an importer`)
        return dir
      }),
    )
    direct.set(
      importer,
      deps.filter((d) => !isLink(d)).map((d) => snapshotKey(after, d.name, d.version)),
    )
    if (
      !isDeepStrictEqual(own(before.importers, importer), own(after.importers, importer)) ||
      deps.some((d) => !isDeepStrictEqual(catalogEntry(before, d), catalogEntry(after, d)))
    )
      changedDirs.add(importer)
  }

  const reached = new Set<string>()
  const out: string[] = []
  for (const importer of links.keys()) {
    const dirs = reach([importer], links)
    const keys = reach(
      [...dirs].flatMap((d) => direct.get(d)!),
      edges,
    )
    for (const key of keys) reached.add(key)
    if ([...dirs].some((d) => changedDirs.has(d)) || [...keys].some((k) => changed.has(k)))
      out.push(importer)
  }
  // pnpm prunes what nothing uses, so an entry no importer reaches means a
  // reference was missed.
  const orphan = [...edges.keys()].find((key) => !reached.has(key))
  if (orphan !== undefined) throw new Error(`${LOCKFILE}: nothing refers to ${orphan}`)
  const removed = Object.keys(before.importers).filter((dir) => !links.has(dir))
  return [...out, ...removed].sort()
}

/** `from` and everything it leads to. A Set visits what is added while it is iterated. */
function reach(from: string[], edges: Map<string, string[]>): Set<string> {
  const out = new Set(from)
  for (const key of out) for (const next of edges.get(key)!) out.add(next)
  return out
}

/**
 * {@link changedImporters} between two revisions of the repository at `root`,
 * or the reason it cannot tell.
 */
export function lockfileChange(
  root: string,
  base: string,
  head: string,
): { importers: string[] } | { problem: string } {
  try {
    const git = new Git(root)
    return {
      importers: changedImporters(
        git.showAtRevChecked(base, LOCKFILE),
        git.showAtRevChecked(head, LOCKFILE),
      ),
    }
  } catch (e) {
    return { problem: (e as Error).message }
  }
}
