/**
 * Which workspace folders a change to `pnpm-lock.yaml` touches.
 *
 * A pnpm lockfile lists each workspace folder as an importer, with the
 * versions its dependencies resolved to, and each installed package as a
 * snapshot, with the versions of its own dependencies. A folder installs the
 * same files from two lockfiles when its importer entry is the same in both
 * and so is every snapshot its dependencies reach. {@link changedImporters}
 * names the folders where that does not hold, so `affected` checks those
 * packages and not every package.
 *
 * Only lockfile version 9 is read. Anything else, a lockfile that does not
 * parse, or a change outside the importers, the snapshots and the catalogs
 * (the settings, the overrides, a patched dependency) gives null: the caller
 * then treats the lockfile as a file every package reads.
 */

import { parse } from 'yaml'

import { canonical } from './canonical.ts'

type Table = Record<string, unknown>

/** The parts of a lockfile the comparison reads. */
interface Lockfile {
  importers: Record<string, Table>
  packages: Table
  snapshots: Record<string, Table>
  /** Every other top-level key but the catalogs, in a canonical form. */
  rest: string
}

const isTable = (v: unknown): v is Table => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The lockfile in `text`, or null when it is not a version 9 workspace lockfile. */
function read(text: string): Lockfile | null {
  let doc: unknown
  try {
    doc = parse(text)
  } catch {
    return null
  }
  if (!isTable(doc)) return null
  if (Number.parseInt(String(doc['lockfileVersion']), 10) !== 9) return null
  const {
    importers,
    packages = {},
    snapshots = {},
    // The catalogs reach a folder only through its importer entry, which
    // holds the version each `catalog:` dependency resolved to.
    catalogs: _catalogs,
    ...rest
  } = doc
  if (!isTable(importers) || !isTable(packages) || !isTable(snapshots)) return null
  if (![...Object.values(importers), ...Object.values(snapshots)].every(isTable)) return null
  return {
    importers: importers as Record<string, Table>,
    packages,
    snapshots: snapshots as Record<string, Table>,
    rest: canonical(rest),
  }
}

/**
 * The snapshot a dependency `name` at `version` installs: its key, null for
 * a workspace link, which installs nothing of its own, or undefined when the
 * lockfile has no such snapshot.
 */
function snapshotKey(lock: Lockfile, name: string, version: string): string | null | undefined {
  if (version.startsWith('link:')) return null
  const key = `${name}@${version}`
  if (Object.hasOwn(lock.snapshots, key)) return key
  // An aliased dependency's version is the whole key, `real-name@1.2.3`.
  return Object.hasOwn(lock.snapshots, version) ? version : undefined
}

/** The `[name, version]` pairs under `keys` of an importer or a snapshot. */
function references(entry: Table, keys: string[]): [string, string][] {
  const out: [string, string][] = []
  for (const key of keys) {
    const deps = entry[key]
    if (!isTable(deps)) continue
    for (const [name, value] of Object.entries(deps)) {
      // An importer holds `{ specifier, version }`; a snapshot holds the version.
      const version = isTable(value) ? value['version'] : value
      out.push([name, String(version)])
    }
  }
  return out
}

/**
 * Every snapshot the importer `entry` installs, or null when one of its
 * dependencies names a snapshot the lockfile does not have.
 */
function closure(lock: Lockfile, entry: Table): Set<string> | null {
  const seen = new Set<string>()
  const queue: string[] = []
  const add = (refs: [string, string][]): boolean => {
    for (const [name, version] of refs) {
      const key = snapshotKey(lock, name, version)
      if (key === undefined) return false
      if (key !== null && !seen.has(key)) {
        seen.add(key)
        queue.push(key)
      }
    }
    return true
  }
  if (!add(references(entry, ['dependencies', 'devDependencies', 'optionalDependencies'])))
    return null
  for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
    if (!add(references(lock.snapshots[key]!, ['dependencies', 'optionalDependencies'])))
      return null
  }
  return seen
}

/** A snapshot with the `packages` entry it installs, as text to compare. */
function installed(lock: Lockfile, key: string): string {
  // The `packages` key is the snapshot's without its peers: `a@1.0.0(b@2.0.0)`.
  const paren = key.indexOf('(')
  const pkg = paren < 0 ? key : key.slice(0, paren)
  return `${canonical(lock.snapshots[key])}\n${canonical(lock.packages[pkg])}`
}

/**
 * The workspace folders whose installed dependencies differ between the
 * lockfiles `base` and `head` (their text), sorted: `.` is the root, and any
 * other is a path from it, such as `packages/ts/lib`. A folder only one of
 * them lists is one of these. Null when the two cannot be compared folder by
 * folder; see the file header.
 *
 * A folder's workspace dependencies are not followed: `pick` adds the
 * packages that depend on a changed one.
 */
export function changedImporters(base: string, head: string): string[] | null {
  const before = read(base)
  const after = read(head)
  if (before === null || after === null || before.rest !== after.rest) return null
  const same = new Map<string, boolean>()
  const unchanged = (key: string): boolean => {
    let is = same.get(key)
    if (is === undefined) {
      is = Object.hasOwn(before.snapshots, key) && installed(before, key) === installed(after, key)
      same.set(key, is)
    }
    return is
  }
  const out: string[] = []
  for (const id of new Set([...Object.keys(before.importers), ...Object.keys(after.importers)])) {
    const was = before.importers[id]
    const is = after.importers[id]
    if (was === undefined || is === undefined || canonical(was) !== canonical(is)) {
      out.push(id)
      continue
    }
    // The entries are equal, so both sides start from the same snapshots, and
    // their closures can differ only past a snapshot that changed.
    const reached = closure(after, is)
    if (reached === null || ![...reached].every(unchanged)) out.push(id)
  }
  return out.sort()
}
