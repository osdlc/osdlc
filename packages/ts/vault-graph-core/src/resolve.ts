/**
 * Obsidian-style link resolution. Every vault file is indexed under all of its
 * path suffixes — `[[birch]]`, `[[Trees/birch]]`, and
 * `[[Garden/Trees/birch]]` all reach `Garden/Trees/birch.md`.
 * Matching is case-insensitive; `.md` is implied for notes while attachments
 * are addressed with their extension (`[[photo.jpeg]]`). On key collisions the
 * shortest path wins — measured in characters, not folder depth — then the
 * Rust `LinkIndex`'s tie-break (`comparePaths`): deterministic, and what the
 * `markdown-link` crate observed Obsidian doing.
 */

import { percentDecode } from '@osdlc/markdown-link'

export interface LinkIndex {
  /** normalized lookup key → vault-relative path (with extension) */
  byKey: Map<string, string>
  /**
   * Keys more than one file answers to → every such path, shortest first. Index
   * 0 is the `byKey` winner. Optional so an index built by hand still type-checks;
   * without it every key resolves to its `byKey` winner.
   */
  ambiguous?: Map<string, string[]>
  collisions: number
}

export function normalizeTarget(raw: string): string {
  // The leading `/` of a rooted target goes too: index keys are vault-relative,
  // so keeping it would miss the named file and hand `[[/Garden/snowdrop]]` to
  // the basename fallback, which answers with the shortest `snowdrop` instead.
  const t = raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+/g, '/')
    .replace(/^\//, '')
  return percentDecode(t).replace(/\.md$/i, '').toLowerCase()
}

/**
 * A port of `slug_collate::compare_paths`, the Rust `LinkIndex`'s tie-break:
 * `/`-separated segments in turn, each by its collation key (NFKD, folded
 * diacritics dropped, lowercase) and then as written. A path that runs out of
 * segments first sorts first; only a full tie compares the raw paths.
 */
function comparePaths(a: string, b: string): number {
  const as = a.split('/')
  const bs = b.split('/')
  for (let i = 0; ; i++) {
    if (i >= as.length || i >= bs.length) {
      if (as.length === bs.length) return compareCodePoints(a, b)
      return as.length < bs.length ? -1 : 1
    }
    const ord =
      compareCodePoints(collationKey(as[i]!), collationKey(bs[i]!)) ||
      compareCodePoints(as[i]!, bs[i]!)
    if (ord !== 0) return ord
  }
}

/** The combining-diacritic blocks NFKD splits off Latin, Greek and Cyrillic. */
function isFoldedDiacritic(cp: number): boolean {
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f)
  )
}

/** Lowercased per character, as Rust's `char::to_lowercase` does: no final-sigma rule. */
function collationKey(s: string): string {
  let out = ''
  for (const c of s.normalize('NFKD')) {
    if (!isFoldedDiacritic(c.codePointAt(0)!)) out += c.toLowerCase()
  }
  return out
}

/** Code point order, which is Rust's `str` byte order; UTF-16 unit order is not. */
function compareCodePoints(a: string, b: string): number {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i)
    const y = b.charCodeAt(i)
    if (x !== y) return codePointRank(x) - codePointRank(y)
  }
  return a.length - b.length
}

/** Moves surrogates above the rest of the BMP, so units compare as code points. */
function codePointRank(unit: number): number {
  if (unit >= 0xd800 && unit <= 0xdfff) return unit + 0x2000
  if (unit >= 0xe000) return unit - 0x800
  return unit
}

/** Every dir-suffix of a path: `a/b/c` → [`c`, `b/c`, `a/b/c`]. */
function suffixes(path: string): string[] {
  const segs = path.split('/')
  const out: string[] = []
  for (let i = segs.length - 1; i >= 0; i--) out.push(segs.slice(i).join('/'))
  return out
}

/** Build the lookup index from vault-relative file paths (with extensions). */
export function buildIndex(paths: string[]): LinkIndex {
  const byKey = new Map<string, string>()
  const ambiguous = new Map<string, string[]>()
  let collisions = 0
  // Collision order: see the module doc.
  const charCount = (p: string) => [...p].length
  const sorted = [...paths].sort((a, b) => charCount(a) - charCount(b) || comparePaths(a, b))
  for (const path of sorted) {
    // Suffixes come off the path as written, extension included:
    // `normalizeTarget` is the one place a trailing `.md` is dropped, and it
    // runs on the query too, so stripping here as well would take a second one
    // off `note.md.md` and hide that file behind `note.md`.
    for (const suffix of suffixes(path)) {
      const key = normalizeTarget(suffix)
      const existing = byKey.get(key)
      if (existing !== undefined) {
        // First (shortest) wins; the rest wait in `ambiguous` for `resolveTarget`'s
        // folder preference.
        if (existing !== path) {
          collisions++
          let field = ambiguous.get(key)
          if (field === undefined) ambiguous.set(key, (field = [existing]))
          if (!field.includes(path)) field.push(path)
        }
        continue
      }
      byKey.set(key, path)
    }
  }
  return { byKey, ambiguous, collisions }
}

/**
 * Resolve one link target to a vault-relative path, or null when unresolved,
 * as it was written in `from`, the linking note's vault-relative path. A port
 * of the Rust `LinkIndex::resolve_from`; with no `from` the answer is the same
 * everywhere in the vault.
 *
 * `from` matters in two cases. A `./` or `../` target names the file at that
 * path from the linking note's folder; a miss, or a path that climbs out of
 * the vault, falls through to the vault-wide lookup. An ambiguous name prefers
 * a candidate inside the linking note's folder or below it, and otherwise the
 * shortest path.
 *
 * A pathed miss falls back to its basename: a vault may write typed links like
 * `[[plant-groups/ferns]]` whose prefix is a collection alias, not the real
 * folder name (`Garden/PlantGroups/`) — the slug alone still identifies the
 * note.
 */
export function resolveTarget(index: LinkIndex, target: string, from = ''): string | null {
  const joined = joinRelative(target, from)
  if (joined !== null) {
    const key = normalizeTarget(joined)
    // The field holds every path this key is a suffix of; the joined path
    // names one exactly.
    const hit = candidates(index, key)?.find((p) => normalizeTarget(p) === key)
    if (hit !== undefined) return hit
  }
  const key = normalizeTarget(target)
  const slash = key.lastIndexOf('/')
  const field =
    candidates(index, key) ?? (slash >= 0 ? candidates(index, key.slice(slash + 1)) : undefined)
  return field === undefined ? null : preferInFolder(field, from)
}

/** Every path a key answers to, shortest first, or undefined. */
function candidates(index: LinkIndex, key: string): string[] | undefined {
  const field = index.ambiguous?.get(key)
  if (field !== undefined) return field
  const hit = index.byKey.get(key)
  return hit === undefined ? undefined : [hit]
}

/**
 * The first candidate under `from`'s folder, else the shortest. The folder
 * matches whole names, so `notes/` does not take `notes2/a.md`: the
 * `markdown-link` crate's rule since 0.5.2.
 */
function preferInFolder(field: string[], from: string): string {
  if (field.length > 1) {
    const normalized = from.trim().replace(/\\/g, '/')
    const at = normalized.lastIndexOf('/')
    const folder = at === -1 ? '' : normalized.slice(0, at).toLowerCase()
    if (folder !== '') {
      const hit = field.find((p) => p.toLowerCase().startsWith(`${folder}/`))
      if (hit !== undefined) return hit
    }
  }
  return field[0]!
}

/**
 * A `./` or `../` target joined onto `from`'s folder, or null for any other
 * target and for one that climbs out of the vault.
 */
function joinRelative(target: string, from: string): string | null {
  const t = target.trim().replace(/\\/g, '/')
  if (!t.startsWith('./') && !t.startsWith('../')) return null
  const f = from.trim().replace(/\\/g, '/')
  const at = f.lastIndexOf('/')
  const segs =
    at === -1
      ? []
      : f
          .slice(0, at)
          .split('/')
          .filter((seg) => seg !== '')
  for (const seg of t.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (segs.length === 0) return null
      segs.pop()
    } else segs.push(seg)
  }
  return segs.join('/')
}
