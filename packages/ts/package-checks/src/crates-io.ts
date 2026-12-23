/**
 * Reads the crates.io sparse index, which needs no token, and the parts of
 * `cargo metadata` the Rust release checks read.
 */

/** crates.io refuses a request without a User-Agent that names the client. */
export const USER_AGENT = '@osdlc/package-checks (https://github.com/osdlc/osdlc)'

/** One published version of a crate. */
export interface IndexEntry {
  vers: string
  yanked: boolean
}

/** The fields of a `cargo metadata` package these scripts read. */
export interface CargoPackage {
  id: string
  name: string
  version: string
  manifest_path: string
  /** null when unset, [] for `publish = false`, or a registry list. */
  publish: string[] | null
  repository?: string | null
  dependencies?: CargoDependency[]
}

/** The fields of a `cargo metadata` dependency these scripts read. */
export interface CargoDependency {
  name: string
  /** The version requirement, `*` when none is written. */
  req?: string
  /** null for a normal dependency, else "dev" or "build". */
  kind: string | null
  /** The dependency's directory, set only for a path dependency. */
  path?: string
}

/** The fields of `cargo metadata --no-deps` these scripts read. */
export interface CargoMetadata {
  workspace_root: string
  workspace_members: string[]
  packages: CargoPackage[]
}

/**
 * The name with every `-` turned into `_` and every `_` into `-`. crates.io
 * treats the two as one name.
 */
export const swappedName = (name: string): string =>
  name.replace(/[-_]/g, (c) => (c === '-' ? '_' : '-'))

/** The sparse-index path of a crate name, per the cargo registry index format. */
export function indexPath(name: string): string {
  const n = name.toLowerCase()
  if (n.length <= 2) return `${n.length}/${n}`
  if (n.length === 3) return `3/${n[0]}/${n}`
  return `${n.slice(0, 2)}/${n.slice(2, 4)}/${n}`
}

/**
 * Every published version of `name` as `{ vers, yanked }`, or null when the
 * crate is not on crates.io.
 */
export async function indexEntries(name: string): Promise<IndexEntry[] | null> {
  const res = await fetch(`https://index.crates.io/${indexPath(name)}`, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(30_000),
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`crates.io index returned ${res.status} for ${name}`)
  return (await res.text())
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => {
      const { vers, yanked } = JSON.parse(l) as { vers: string; yanked?: boolean }
      return { vers, yanked: yanked === true }
    })
}

/**
 * True when `pkg` (a `cargo metadata` package) may be published to crates.io.
 * `publish` is null when unset, [] for `publish = false`, or a registry list.
 */
export const publishesToCratesIo = (pkg: CargoPackage): boolean =>
  pkg.publish === null || pkg.publish.includes('crates-io')
