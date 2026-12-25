/**
 * Frontmatter shaping for the graph model: the trim that produces
 * `GraphNode.fm` (scalars and scalar arrays only) and the wikilink walk that
 * produces `frontmatterLinks`. Both operate on already-parsed YAML values —
 * markdown/YAML parsing itself stays with the scanner.
 */

import { bodyLinksSpanned } from '@osdlc/markdown-link'
import type { GraphSourceFrontmatterLink } from './build.ts'

/**
 * Wikilinks and embeds hiding in frontmatter values, tagged with their
 * top-level key. Each string goes through `@osdlc/markdown-link`'s body-link
 * parser, as the Rust crate's `frontmatter_links` does, so a value reads like
 * a body: code is skipped and the `\|` table-cell escape is not part of the
 * target. Markdown links are not harvested.
 */
export function extractFrontmatterLinks(fm: Record<string, unknown>): GraphSourceFrontmatterLink[] {
  const links: GraphSourceFrontmatterLink[] = []
  // Containers on the current descent, so a self-referential YAML anchor
  // (`related: &x { self: *x }`) stops instead of recursing forever. Scoped to
  // the path rather than the whole walk: an anchor reused by two keys is a
  // finite value that must still be reported under each of them.
  const onPath = new Set<object>()
  const visit = (value: unknown, field: string) => {
    if (typeof value === 'string') {
      for (const link of bodyLinksSpanned(value)) {
        if (link.kind !== 'markdown') links.push({ target: link.target, field })
      }
    } else if (value && typeof value === 'object') {
      if (onPath.has(value)) return
      onPath.add(value)
      for (const item of Array.isArray(value) ? value : Object.values(value)) visit(item, field)
      onPath.delete(value)
    }
  }
  for (const [key, value] of Object.entries(fm)) visit(value, key)
  return links
}

/** The first `max` code points of `v`, so a surrogate pair is never split. */
function truncate(v: string, max: number): string {
  if (v.length <= max) return v
  const points = Array.from(v)
  return points.length > max ? points.slice(0, max).join('') : v
}

/**
 * An own data property, even for `__proto__`: a plain `out[key] =` would call
 * the prototype setter and drop the key, or swap `out`'s prototype.
 */
function set(out: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true })
}

/**
 * Keep frontmatter that selectors/labels can use: scalars and scalar arrays.
 * Strings keep their first 500 code points.
 */
export function trimFrontmatter(fm: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const scalar = (v: unknown) =>
    typeof v === 'string'
      ? truncate(v, 500)
      : typeof v === 'number' || typeof v === 'boolean'
        ? v
        : v instanceof Date
          ? v.getTime()
          : undefined
  for (const [key, value] of Object.entries(fm)) {
    if (key === 'title' || key === 'tags') continue // promoted to top level
    const s = scalar(value)
    if (s !== undefined) {
      set(out, key, s)
    } else if (Array.isArray(value)) {
      const items = value.map(scalar).filter((v) => v !== undefined)
      if (items.length > 0) set(out, key, items)
    }
  }
  return out
}
