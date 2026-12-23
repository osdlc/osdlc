/**
 * Build a `VaultIndex` from externally-supplied note data instead of a
 * filesystem scan. For callers (e.g. a web client backed by a typed API)
 * that already hold per-note data — path, frontmatter, tags, links — rather
 * than a directory `scanVault` can walk.
 *
 * Reuses `frontmatterTags`, `normalizeTags` and `resolveVaultLinks` from `./scan.ts` so tag
 * normalization and link/backlink resolution match `scanVault` exactly.
 */

import {
  frontmatterTags,
  normalizeTags,
  resolveVaultLinks,
  type FileMeta,
  type LinkRef,
  type VaultIndex,
  type VaultNote,
} from './scan.ts'

/**
 * One note's data as a caller already holds it, for {@link createVaultIndex}.
 *
 * @experimental
 */
export interface ExternalNote {
  /** Vault-relative path including extension, '/'-separated (e.g. 'folder/note.md'). */
  path: string
  /** Falls back into `properties.title` when frontmatter has no `title` key. */
  title?: string
  /**
   * Parsed frontmatter object, or a JSON string to parse. Invalid JSON (or a
   * JSON value that isn't a plain object) is treated as empty frontmatter —
   * mirroring `scanVault`'s malformed-YAML handling.
   */
  frontmatter?: Record<string, unknown> | string | null
  /** Unioned with the tags in frontmatter (`tags`, or `tag` when there is no `tags`), deduped. */
  tags?: string[]
  /** Falls back into `properties.aliases` when frontmatter has no `aliases` key. An empty list is ignored. */
  aliases?: string[]
  /** Size in bytes. Default 0. */
  size?: number
  /** When the content was last changed, in ms since the epoch. Default 0. */
  mtimeMs?: number | null
  /** When the file was created, in ms since the epoch. Default `mtimeMs`. */
  ctimeMs?: number | null
  /**
   * Outgoing wikilink targets, without alias, heading or block suffix: `Plan`
   * for `[[Plan#Goals|the plan]]`. Resolved against the supplied set when
   * `resolveLinks` is set.
   */
  links?: string[]
  /** Outgoing embed targets, in the same form; resolved like `links`. */
  embeds?: string[]
  /** Vault-relative paths of notes that link to this note. Default []. */
  backlinks?: string[]
}

/**
 * Options for {@link createVaultIndex}.
 *
 * @experimental
 */
export interface CreateVaultIndexOptions {
  /**
   * Resolve `links`/`embeds` targets against the supplied note set (by
   * `scanVault`'s rules; see `createLinkResolver`) and invert them into
   * `backlinks`, after any supplied ones.
   *
   * Default false: links/embeds stay unresolved (`path: null`, exactly as
   * written) and each note's `backlinks` is the supplied list, deduped
   * (default []) — no vault-wide inversion pass runs.
   */
  resolveLinks?: boolean
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resolveFrontmatter(raw: ExternalNote['frontmatter']): Record<string, unknown> {
  if (raw == null) return {}
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw)
      return isPlainRecord(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }
  return isPlainRecord(raw) ? raw : {}
}

/** Derive FileMeta from `path` exactly as `scanVault` derives it from a scanned file. */
function deriveFileMeta(note: ExternalNote): FileMeta {
  const vaultPath = note.path
  const lastSlash = vaultPath.lastIndexOf('/')
  const fileName = lastSlash === -1 ? vaultPath : vaultPath.slice(lastSlash + 1)
  const lastDot = fileName.lastIndexOf('.')
  const ext = lastDot === -1 ? '' : fileName.slice(lastDot + 1)
  const mtimeMs = note.mtimeMs ?? null
  const ctimeMs = note.ctimeMs ?? mtimeMs
  return {
    name: fileName,
    basename: lastDot === -1 ? fileName : fileName.slice(0, lastDot),
    path: vaultPath,
    folder: lastSlash === -1 ? '' : vaultPath.slice(0, lastSlash),
    ext,
    size: note.size ?? 0,
    // FileMeta.ctime/mtime are non-nullable Dates, so rather than widen the
    // shared type a missing ctimeMs falls back to mtimeMs, and a missing
    // mtimeMs to the epoch.
    ctime: new Date(ctimeMs ?? 0),
    mtime: new Date(mtimeMs ?? 0),
  }
}

/**
 * Frontmatter plus `title`/`aliases` folded in when frontmatter doesn't
 * already carry those keys — so generic property access (`title`,
 * `aliases`, `note["aliases"]`) sees them exactly as it would if they'd
 * been written into the note's YAML frontmatter. Frontmatter always wins on
 * conflict.
 */
function deriveProperties(
  frontmatter: Record<string, unknown>,
  note: ExternalNote,
): Record<string, unknown> {
  const properties = { ...frontmatter }
  if (note.title !== undefined && !('title' in properties)) properties.title = note.title
  if (note.aliases && note.aliases.length > 0 && !('aliases' in properties))
    properties.aliases = note.aliases
  return properties
}

/** Union of frontmatter-derived tags and supplied tags, deduped, '#' stripped — same shape as scanVault's frontmatter+inline union. */
function deriveTags(properties: Record<string, unknown>, note: ExternalNote): string[] {
  const fromFrontmatterKeys = frontmatterTags(properties)
  return [...new Set([...fromFrontmatterKeys, ...normalizeTags(note.tags ?? [])])]
}

function toLinkRefs(targets: string[] | undefined): LinkRef[] {
  return (targets ?? []).map((target) => ({ target, path: null, display: null }))
}

/**
 * Build a `VaultIndex` from externally-supplied note data — the same shape
 * of index `scanVault` produces. `root` is the empty string. Nothing is read
 * from disk.
 *
 * @experimental
 */
export function createVaultIndex(
  notes: ExternalNote[],
  opts: CreateVaultIndexOptions = {},
): VaultIndex {
  const vaultNotes: VaultNote[] = notes.map((note) => {
    const frontmatter = resolveFrontmatter(note.frontmatter)
    const properties = deriveProperties(frontmatter, note)
    return {
      file: deriveFileMeta(note),
      properties,
      tags: deriveTags(properties, note),
      links: toLinkRefs(note.links),
      embeds: toLinkRefs(note.embeds),
      backlinks: [...new Set(note.backlinks ?? [])],
    }
  })

  const index: VaultIndex = {
    root: '',
    notes: vaultNotes,
    byPath: new Map(vaultNotes.map((n) => [n.file.path, n])),
  }
  if (opts.resolveLinks) resolveVaultLinks(index)
  return index
}
