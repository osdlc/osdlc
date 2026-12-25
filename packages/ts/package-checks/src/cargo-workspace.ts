/**
 * Which crates a change to a Cargo workspace's two shared files touches:
 * `Cargo.lock` and the workspace `Cargo.toml`. Every crate builds from both,
 * but most changes to them reach a few crates: a new dependency of one
 * crate, a version one crate moves to. `affected-crates` reads these so such
 * a change checks those crates and not every crate.
 *
 * Both functions give null when the two texts cannot be compared crate by
 * crate; the caller then checks every crate.
 */

import { canonical } from './canonical.ts'
import { parseToml, type Table } from './shape-rs.ts'

/** One `[[package]]` of a Cargo.lock. */
interface Locked {
  name: string
  version: string
  source?: string
  dependencies?: string[]
}

/** A Cargo.lock's packages, and its other top-level keys in a canonical form. */
interface CargoLock {
  packages: Locked[]
  byName: Map<string, Locked[]>
  rest: string
}

function readLock(text: string): CargoLock | null {
  let doc: Table
  try {
    doc = parseToml(text)
  } catch {
    return null
  }
  const { package: packages, ...rest } = doc
  if (!Array.isArray(packages)) return null
  const byName = new Map<string, Locked[]>()
  for (const p of packages as Locked[]) {
    if (typeof p?.name !== 'string' || typeof p.version !== 'string') return null
    byName.set(p.name, [...(byName.get(p.name) ?? []), p])
  }
  return { packages: packages as Locked[], byName, rest: canonical(rest) }
}

/**
 * The package a `dependencies` line names: `name`, `name version` or
 * `name version (source)`, as much as tells it apart. Undefined when the
 * lockfile has no one such package.
 */
function locked(lock: CargoLock, line: string): Locked | undefined {
  const [name, version, source] = line.split(' ')
  const found = (lock.byName.get(name!) ?? []).filter(
    (p) =>
      (version === undefined || p.version === version) &&
      (source === undefined || `(${p.source})` === source),
  )
  return found.length === 1 ? found[0] : undefined
}

const id = (p: Locked): string => `${p.name} ${p.version} ${p.source ?? ''}`

/**
 * The workspace crates, of the names in `members`, whose locked dependencies
 * differ between the Cargo.lock texts `base` and `head`, sorted: a crate
 * whose own entry differs, or that reaches a package whose entry does. A
 * crate that depends on such a crate reaches the same package, so it is one
 * too. Null when either text is not a Cargo.lock or they differ outside
 * their packages (the lockfile version).
 */
export function changedLockedCrates(
  base: string,
  head: string,
  members: string[],
): string[] | null {
  const before = readLock(base)
  const after = readLock(head)
  if (before === null || after === null || before.rest !== after.rest) return null
  const was = new Map(before.packages.map((p) => [id(p), canonical(p)]))
  const out: string[] = []
  for (const name of members) {
    // A workspace crate has no source.
    const root = (after.byName.get(name) ?? []).find((p) => p.source === undefined)
    if (root === undefined) {
      out.push(name)
      continue
    }
    const seen = new Set([root])
    let same = true
    for (const p of seen) {
      same &&= was.get(id(p)) === canonical(p)
      for (const line of p.dependencies ?? []) {
        const dep = locked(after, line)
        if (dep === undefined) same = false
        else seen.add(dep)
      }
      if (!same) break
    }
    if (!same) out.push(name)
  }
  return out.sort()
}

/**
 * The `[workspace.dependencies]` keys whose entry differs between the
 * workspace Cargo.toml texts `base` and `head`, sorted: a crate that takes
 * one with `workspace = true` is changed by it. Null when the texts differ
 * anywhere else but in new `members`: a member taken out, the shared package
 * fields, the lints, a profile.
 */
export function changedWorkspaceDependencies(base: string, head: string): string[] | null {
  let before: Table
  let after: Table
  try {
    before = parseToml(base)
    after = parseToml(head)
  } catch {
    return null
  }
  const split = (doc: Table) => {
    const { workspace = {}, ...top } = doc
    const { members = [], dependencies = {}, ...rest } = workspace as Table
    return {
      members: members as unknown,
      dependencies: dependencies as Table,
      rest: canonical([top, rest]),
    }
  }
  const a = split(before)
  const b = split(after)
  if (a.rest !== b.rest || !Array.isArray(a.members) || !Array.isArray(b.members)) return null
  // A new member is a new folder, which the diff lists.
  if (!a.members.every((m) => (b.members as unknown[]).includes(m))) return null
  return [...new Set([...Object.keys(a.dependencies), ...Object.keys(b.dependencies)])]
    .filter((key) => canonical(a.dependencies[key]) !== canonical(b.dependencies[key]))
    .sort()
}
