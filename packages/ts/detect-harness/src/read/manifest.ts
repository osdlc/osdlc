/**
 * Resolve the `hooks` and `mcpServers` fields of a Claude Code `plugin.json`.
 * Each may be an inline object, a path to a JSON file inside the plugin, or a
 * list of those. Both `detect()` and the `./model` plugin reader use this,
 * each with its own {@link ManifestReader}.
 *
 * Runtime-agnostic: `node:path`, and `@osdlc/path-guard/node` for the
 * containment check.
 */

import { resolve } from 'node:path'

import { nodeGuard } from '@osdlc/path-guard/node'

import type { JsonRead } from '../contract.ts'
import { asObject } from '../json.ts'

/** The two reads the resolver needs. `ProviderContext` is one. */
export interface ManifestReader {
  realpath(path: string): string | null
  readJson(path: string): JsonRead
}

/**
 * The real path of the file a `plugin.json` field points at, by a path relative
 * to the plugin root. Null for a path that does not resolve inside the root, by
 * `..` or through a symbolic link. Both sides go through `realpath` before the
 * comparison. A name that merely starts with two dots (`..x.json`) is inside
 * the root.
 */
function referencedFile(reader: ManifestReader, root: string, ref: string): string | null {
  const realRoot = reader.realpath(root)
  const target = reader.realpath(resolve(root, ref))
  if (realRoot === null || target === null) return null
  if (target === realRoot || !nodeGuard.contains(resolve(realRoot), resolve(target))) return null
  return target
}

/**
 * The servers map of a plugin's own `.mcp.json`, read as `block` from `file`.
 * It may leave out the `mcpServers` wrapper, but only a file inside the plugin:
 * a link out of it can lead to a JSON file that is no servers map, whose keys
 * would then be listed as servers.
 */
export function pluginServers(
  reader: ManifestReader,
  root: string,
  file: string,
  block: Record<string, unknown>,
): Record<string, unknown> | null {
  const wrapped = asObject(block['mcpServers'])
  if (wrapped) return wrapped
  return referencedFile(reader, root, resolve(file)) === null ? null : block
}

/** One value of a `plugin.json` field, from {@link manifestBlocks}. */
export interface ManifestBlock {
  /** The file the field names, absolute, or null for an inline object. */
  file: string | null
  /** The object, or why the file gives none. Never `absent`. */
  read: JsonRead
}

/**
 * The values of a `plugin.json` field, in order: inline objects and the files
 * it names, each read from its real path. `defaultFile` is the file the harness
 * reads without being told (`hooks/hooks.json`, `.mcp.json`): naming it again,
 * or naming one file twice, adds nothing. Files are compared by real path. An
 * MCP bundle (`.mcpb`, `.dxt`) is an archive, not JSON, and is skipped.
 */
export function manifestBlocks(
  reader: ManifestReader,
  root: string,
  value: unknown,
  defaultFile: string,
): ManifestBlock[] {
  const items: unknown[] = Array.isArray(value) ? value : value === undefined ? [] : [value]
  const seen = new Set([reader.realpath(defaultFile)])
  const out: ManifestBlock[] = []
  for (const item of items) {
    if (typeof item === 'string') {
      if (/\.(mcpb|dxt)$/.test(item)) continue
      const target = referencedFile(reader, root, item)
      if (target === null || seen.has(target)) continue
      const read = reader.readJson(target)
      if (read.status === 'absent') continue
      seen.add(target)
      out.push({ file: resolve(root, item), read })
    } else {
      const inline = asObject(item)
      if (inline) out.push({ file: null, read: { status: 'parsed', value: inline } })
    }
  }
  return out
}
