/** The `package.json` parser. */

import type {
  DepFact,
  DepFactKind,
  DepFactSpecifierKind,
  PackageJsonFact,
} from '../../manifests.ts'
import { isTable, sortedEntries, stripBom } from '../support/shared.ts'

const NODE_DEP_FIELDS: ReadonlyArray<[string, DepFactKind]> = [
  ['dependencies', 'prod'],
  ['devDependencies', 'dev'],
  ['peerDependencies', 'peer'],
  ['optionalDependencies', 'optional'],
]

/**
 * Parse the text of a `package.json`. `path` is only copied to
 * `manifestPath`: no file is read. Throws on invalid JSON or a non-object.
 *
 * @experimental
 */
export function parsePackageJson(text: string, path: string): PackageJsonFact {
  const parsed: unknown = JSON.parse(stripBom(text))
  if (!isTable(parsed)) throw new Error('package.json is not a JSON object')
  const pkg = parsed
  const packageManagerPin = parsePin(pkg['packageManager'])
  const deps = nodeDeps(pkg)
  const workspaces = nodeWorkspaces(pkg['workspaces'])
  const str = (key: string): string | undefined =>
    typeof pkg[key] === 'string' ? (pkg[key] as string) : undefined
  const name = str('name')
  const main = str('main')
  const types = str('types')
  const version = str('version')
  const description = str('description')
  return {
    manifestPath: path,
    ...(name !== undefined ? { name } : {}),
    ...(main !== undefined ? { main } : {}),
    ...(types !== undefined ? { types } : {}),
    scripts: stringEntries(pkg['scripts']),
    dependencies: unionNames(NODE_DEP_FIELDS.map(([field]) => pkg[field])),
    ...(packageManagerPin ? { packageManagerPin } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(pkg['private'] === true ? { private: true } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(workspaces.length > 0 ? { workspaces } : {}),
    ...(hasBin(pkg['bin']) ? { hasBin: true } : {}),
    ...(deps.length > 0 ? { deps } : {}),
  }
}

/** `"pnpm@9.0.0"` is `{ manager: "pnpm", version: "9.0.0" }`. */
function parsePin(field: unknown): { manager: string; version: string } | undefined {
  if (typeof field !== 'string') return undefined
  const at = field.indexOf('@')
  if (at <= 0) return undefined
  const manager = field.slice(0, at).trim().toLowerCase()
  const version = field.slice(at + 1).trim()
  if (manager === '' || version === '') return undefined
  return { manager, version }
}

function classifySpecifier(spec: string): DepFactSpecifierKind {
  if (spec.startsWith('workspace:')) return 'workspace'
  if (spec.startsWith('file:')) return 'file'
  // git, http, npm-alias and link specifiers carry a ':', paths start with '.'
  // or '/', and GitHub shorthand is `owner/repo`. A registry range or dist-tag
  // has none of these.
  if (spec.includes(':') || spec.includes('/') || spec.startsWith('.')) return 'other'
  return 'registry'
}

/**
 * What follows `npm:` when it is a version range, as Yarn's `npm:^1.2.3`, and
 * not a package name. A name may start with a digit (`7zip`).
 */
const VERSION_RANGE = /^(?:[\^~<>=*]|[0-9]+(?:\.[0-9xX*]|[ |]|$))/

/**
 * The package an alias points at: `npm:<name>[@<range>]`, or pnpm's
 * `workspace:<name>@<range>`. `undefined` for any other specifier.
 */
function aliasTarget(spec: string): string | undefined {
  if (spec.startsWith('npm:')) {
    const rest = spec.slice('npm:'.length)
    // An `@` at the start opens a scope, not the range.
    const at = rest.lastIndexOf('@')
    if (at > 0) return rest.slice(0, at)
    return rest === '' || VERSION_RANGE.test(rest) ? undefined : rest
  }
  if (!spec.startsWith('workspace:')) return undefined
  const rest = spec.slice('workspace:'.length)
  const at = rest.indexOf('@', 1)
  if (at === -1) return undefined
  const name = rest.slice(0, at)
  // `workspace:../a@b` and `workspace:packages/@acme/ui` are paths.
  const isPath = name.startsWith('.') || (name.includes('/') && !name.startsWith('@'))
  return isPath ? undefined : name
}

function nodeDeps(pkg: Record<string, unknown>): DepFact[] {
  const deps: DepFact[] = []
  for (const [field, kind] of NODE_DEP_FIELDS) {
    const table = pkg[field]
    if (!isTable(table)) continue
    for (const [key, spec] of sortedEntries(table)) {
      const specifier = typeof spec === 'string' ? spec : JSON.stringify(spec)
      const name = aliasTarget(specifier) ?? key
      deps.push({ name, kind, specifier, specifierKind: classifySpecifier(specifier) })
    }
  }
  return deps
}

function nodeWorkspaces(ws: unknown): string[] {
  if (Array.isArray(ws)) return ws.filter((g): g is string => typeof g === 'string')
  if (isTable(ws) && Array.isArray(ws['packages'])) {
    return (ws['packages'] as unknown[]).filter((g): g is string => typeof g === 'string')
  }
  return []
}

function hasBin(bin: unknown): boolean {
  return typeof bin === 'string' || (isTable(bin) && Object.keys(bin).length > 0)
}

function stringEntries(value: unknown): Record<string, string> {
  if (!isTable(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, val] of Object.entries(value)) if (typeof val === 'string') out[key] = val
  return out
}

function unionNames(tables: unknown[]): string[] {
  const names = new Set<string>()
  for (const table of tables)
    if (isTable(table)) for (const name of Object.keys(table)) names.add(name)
  return [...names].sort()
}
