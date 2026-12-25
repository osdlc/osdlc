/** The rust ecosystem: `Cargo.toml`, parsed once. */

import { parse as parseToml } from 'smol-toml'

import type { CargoFact, CargoWorkspaceDepFact, DepFact, DepFactKind } from '../../manifests.ts'
import type { EcosystemDef } from '../../tool.ts'
import { isTable, sortedEntries } from '../support/shared.ts'

export const CARGO_TOML = 'Cargo.toml'

/** The rust ecosystem. */
export const rustEcosystem: EcosystemDef = {
  id: 'rust',
  manifests: [{ files: CARGO_TOML, tool: 'cargo', slot: 'cargo', parse: parseCargo }],
  languages: [{ id: 'rust' }],
  tools: ['cargo'],
  // `exclude` entries become `!` negations, as in a node workspace glob list.
  // A root whose TOML did not parse has unknown members, not none.
  workspace: (pkg) => {
    const cargo = pkg.manifests.cargo
    if (!cargo?.workspace) return undefined
    if (cargo.error !== undefined) return null
    return [
      ...(cargo.workspaceMembers ?? []),
      ...(cargo.workspaceExclude ?? []).map((e) => `!${e}`),
    ]
  },
}

const CARGO_DEP_TABLES: ReadonlyArray<[string, DepFactKind]> = [
  ['dependencies', 'prod'],
  ['dev-dependencies', 'dev'],
  ['dev_dependencies', 'dev'], // deprecated, accepted before edition 2024
  ['build-dependencies', 'build'],
  ['build_dependencies', 'build'],
]

/** A `[workspace]` or `[workspace.…]` table header, for a file that did not parse. */
const WORKSPACE_HEADER = /^[ \t]*\[[ \t]*workspace[ \t]*[.\]]/m

/**
 * Parse the text of a `Cargo.toml`. `path` is only copied to `manifestPath`:
 * no file is read, so nothing is inherited from a workspace root in another
 * file. Invalid TOML still yields a fact, with `error` set and `workspace`
 * read from the table headers alone.
 *
 * @experimental
 */
export function parseCargo(text: string, path: string): CargoFact {
  let doc: Record<string, unknown>
  try {
    doc = parseToml(text) as Record<string, unknown>
  } catch (err) {
    return {
      manifestPath: path,
      workspace: WORKSPACE_HEADER.test(text),
      error: `parse failed: ${err instanceof Error ? err.message : String(err)}`,
    }
  }

  const deps = cargoDeps(doc)
  // `[target.'cfg(…)'.dependencies]` and friends hold the same tables.
  if (isTable(doc['target'])) {
    for (const [, platform] of sortedEntries(doc['target'])) {
      if (isTable(platform)) deps.push(...cargoDeps(platform))
    }
  }
  // `[project]` is the deprecated name of `[package]`, accepted before edition 2024.
  const declared = doc['package'] ?? doc['project']
  const pkg = isTable(declared) ? declared : {}
  const workspace = isTable(doc['workspace']) ? doc['workspace'] : {}
  const strings = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((m): m is string => typeof m === 'string') : []
  const members = strings(workspace['members'])
  const exclude = strings(workspace['exclude'])
  const renames = workspaceRenames(workspace['dependencies'])
  const workspaceDeps = cargoWorkspaceDeps(workspace['dependencies'])
  const inherited = isTable(workspace['package']) ? workspace['package'] : {}
  return {
    manifestPath: path,
    // Any `[workspace.…]` table makes the file a workspace root, not only `[workspace]`.
    workspace: isTable(doc['workspace']),
    ...(typeof pkg['name'] === 'string' ? { name: pkg['name'] } : {}),
    ...(typeof pkg['version'] === 'string' ? { version: pkg['version'] } : {}),
    ...(publishesNowhere(pkg['publish']) ? { private: true } : {}),
    ...(isTable(pkg['publish']) && pkg['publish']['workspace'] === true
      ? { inheritsPublish: true }
      : {}),
    ...(typeof pkg['description'] === 'string' ? { description: pkg['description'] } : {}),
    ...(members.length > 0 ? { workspaceMembers: members } : {}),
    ...(exclude.length > 0 ? { workspaceExclude: exclude } : {}),
    ...(renames !== undefined ? { workspaceRenames: renames } : {}),
    ...(workspaceDeps.length > 0 ? { workspaceDeps } : {}),
    ...(publishesNowhere(inherited['publish']) ? { workspacePrivate: true } : {}),
    ...(Array.isArray(doc['bin']) && doc['bin'].length > 0 ? { hasBin: true } : {}),
    ...(deps.length > 0 ? { deps } : {}),
  }
}

/** Whether a `publish` value allows no registry: `false`, or `[]`. */
function publishesNowhere(publish: unknown): boolean {
  return publish === false || (Array.isArray(publish) && publish.length === 0)
}

/** The dependencies in one level's tables: the top level's, or one target platform's. */
function cargoDeps(level: Record<string, unknown>): DepFact[] {
  const deps: DepFact[] = []
  for (const [table, kind] of CARGO_DEP_TABLES) {
    const t = level[table]
    if (!isTable(t)) continue
    for (const [key, spec] of sortedEntries(t)) deps.push(cargoDep(key, spec, kind))
  }
  return deps
}

/** The `package = "…"` renames in `[workspace.dependencies]`: key to real crate name. */
function workspaceRenames(table: unknown): Record<string, string> | undefined {
  if (!isTable(table)) return undefined
  const renames = Object.entries(table).flatMap(([key, spec]) =>
    isTable(spec) && typeof spec['package'] === 'string' ? [[key, spec['package']]] : [],
  )
  return renames.length > 0 ? (Object.fromEntries(renames) as Record<string, string>) : undefined
}

/** The entries of `[workspace.dependencies]`. */
function cargoWorkspaceDeps(table: unknown): CargoWorkspaceDepFact[] {
  if (!isTable(table)) return []
  return sortedEntries(table).map(([key, spec]) => ({ key, ...cargoSpec(key, spec) }))
}

function cargoDep(key: string, spec: unknown, kind: DepFactKind): DepFact {
  const { name, ...rest } = cargoSpec(key, spec)
  return { name, kind, ...rest }
}

/** What one entry of a dependency table points at. */
function cargoSpec(key: string, spec: unknown): Omit<DepFact, 'kind'> {
  if (typeof spec === 'string') return { name: key, specifier: spec, specifierKind: 'registry' }
  const t = isTable(spec) ? spec : {}
  // A renamed dependency (`alias = { package = "real" }`) is known by its real name.
  const name = typeof t['package'] === 'string' ? t['package'] : key
  if (typeof t['path'] === 'string') return { name, specifier: t['path'], specifierKind: 'path' }
  if (t['workspace'] === true) return { name, specifier: 'workspace', specifierKind: 'workspace' }
  if (typeof t['git'] === 'string') return { name, specifier: t['git'], specifierKind: 'other' }
  if (typeof t['version'] === 'string') {
    return { name, specifier: t['version'], specifierKind: 'registry' }
  }
  return { name, specifier: '', specifierKind: 'other' }
}
