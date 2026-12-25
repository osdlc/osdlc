/**
 * The stability markers of a crate, checked against its README. The rule is
 * "Stability markers" in S-package-shape-rs.
 *
 * A marker is a phrase in an item's docs:
 *
 *   - `**Experimental.**`, or `**Stability:** unstable`: the item may change
 *     in any release of the README's choosing.
 *   - `**Stability:** stable in 0.x`: the item changes only in a breaking
 *     release.
 *
 * Any other `**Stability:**` line, such as `**Stability:** follows serde_json
 * 1.x`, counts as a marker of neither tier. Where one item is stable, the README
 * names that item too. `//! **Stability:** unstable` marks a whole module, by its file name.
 *
 * The scanner reads lines, not Rust's grammar. It relies on rustfmt's layout,
 * which every crate here has: a top-level item starts in the first column.
 */
import { linesOf, section } from './markdown.ts'

/** One Rust source file: its path from the crate's src/, with `/`, and its text. */
export interface RustSource {
  path: string
  text: string
}

type Tier = 'experimental' | 'stable'

const EXPERIMENTAL = /\*\*Experimental\.\*\*|\*\*Stability:\*\* unstable\b/
const STABLE = /\*\*Stability:\*\* stable in 0\.x/

const ITEM =
  /^(?:pub(?:\([^)]*\))? )?(?:(?:default|const|async|unsafe|extern(?: "[^"]*")?) )*(?:fn|struct|enum|union|const|static(?: mut)?|trait|type|mod) (?:r#)?(\w+)/
const MACRO = /^macro_rules! (\w+)/
/** A re-export of one name: `pub use serde_json;`, `pub use a::B;`, `pub use a::B as C;`. */
const REEXPORT = /^pub use (?:[\w:]+ as )?(?:\w+::)*(\w+);/
/** A field (`pub name: T`) or an enum variant (`Name,`, `Name(T)`, `Name { .. }`). */
const MEMBER = /^(?:pub(?:\([^)]*\))? )?(?:r#)?(\w+)\s*(?:[:,({=]|$)/

/** The name a declaration gives, as a README writes it (`name!` for a macro), or null. */
function declaredName(line: string): string | null {
  const macro = MACRO.exec(line)?.[1]
  if (macro !== undefined) return `${macro}!`
  return (ITEM.exec(line) ?? REEXPORT.exec(line) ?? MEMBER.exec(line))?.[1] ?? null
}

/**
 * Splits a file into the declarations that have docs or attributes before
 * them, and the ones that start in the first column. `docs` holds the doc
 * comment (`///`) and attribute lines above the declaration. As in Rust, a
 * blank line or an ordinary comment between them changes nothing.
 */
function declarations(text: string): { line: string; docs: string; topLevel: boolean }[] {
  const found: { line: string; docs: string; topLevel: boolean }[] = []
  let docs: string[] = []
  let depth = 0 // Open brackets of an attribute that spans lines.
  for (const raw of linesOf(text)) {
    const line = raw.trim()
    if (depth > 0 || line.startsWith('#[')) {
      docs.push(line)
      // Brackets inside a string do not count.
      const code = line.replace(/"(?:[^"\\]|\\.)*"/g, '')
      depth += (code.match(/\[/g) ?? []).length - (code.match(/\]/g) ?? []).length
    } else if (line.startsWith('//')) {
      if (/^\/\/\/(?!\/)/.test(line)) docs.push(line)
    } else if (line !== '') {
      const topLevel = raw === raw.trimStart()
      if (docs.length > 0 || topLevel) found.push({ line, docs: docs.join('\n'), topLevel })
      docs = []
    }
  }
  return found
}

/** The name a README uses for the module in `path`, or null for the crate root. */
function moduleName(path: string): string | null {
  const parts = path.replace(/\.rs$/, '').split('/')
  if (parts.at(-1) === 'mod') parts.pop()
  const name = parts.at(-1)
  return name === undefined || (parts.length === 1 && (name === 'lib' || name === 'main'))
    ? null
    : name
}

/** `Tokens::with_label` as its last segment, `with_label`. */
const lastSegment = (name: string): string => name.split('::').at(-1)!

/** Every name in backticks in `text`, as its last segment. */
const ticked = (text: string): Set<string> =>
  new Set([...text.matchAll(/`([^`]+)`/g)].map((m) => lastSegment(m[1]!)))

/**
 * What the README's `## Stability` section lists. `experimental` holds the
 * names that open each bullet of a list whose introduction says
 * "experimental" or "unstable" and ends with a colon. `stable` holds the
 * names in the paragraph that starts "Stable in 0.x:", or is null when there
 * is none.
 */
export function stabilityLists(body: string): {
  experimental: Set<string>
  stable: Set<string> | null
} {
  const experimental = new Set<string>()
  let stable: Set<string> | null = null
  let listed = false
  for (const block of body.split(/\r?\n(?:[ \t]*\r?\n)+/)) {
    // A list may follow its introduction with no blank line between them.
    const at = block.search(/^- /m)
    const paragraph = (at < 0 ? block : block.slice(0, at)).trim()
    if (paragraph !== '') {
      listed = /\b(?:experimental|unstable)\b/i.test(paragraph) && paragraph.endsWith(':')
      if (paragraph.startsWith('Stable in 0.x:')) stable = ticked(paragraph)
    }
    if (at < 0 || !listed) continue
    for (const bullet of block.slice(at).split(/^- /m)) {
      const names = /^(?:(?:,\s*|\s+)?(?:and\s+)?`[^`]+`)+/.exec(bullet)?.[0]
      if (names !== undefined) for (const name of ticked(names)) experimental.add(name)
    }
  }
  return { experimental, stable }
}

/**
 * What is wrong between a crate's stability markers and its README's
 * `## Stability` section. A crate with no marker is not checked, unless its
 * README lists experimental items and its source never says "experimental"
 * or "unstable".
 */
export function stabilityProblems(readme: string, sources: RustSource[]): string[] {
  const problems: string[] = []
  const marked: Record<Tier, Map<string, string>> = { experimental: new Map(), stable: new Map() }
  const unmarked: { name: string; path: string }[] = []
  // Public items whose marker names no tier.
  const other: { name: string; path: string }[] = []
  let markers = 0

  for (const { path, text } of sources) {
    const header = linesOf(text)
      .filter((l) => l.startsWith('//!'))
      .join('\n')
    const module = moduleName(path)
    const unstableModule = module !== null && EXPERIMENTAL.test(header)
    if (unstableModule) {
      markers++
      marked.experimental.set(module, path)
    }
    for (const { line, docs, topLevel } of declarations(text)) {
      const tier: Tier | null = EXPERIMENTAL.test(docs)
        ? 'experimental'
        : STABLE.test(docs)
          ? 'stable'
          : null
      const name = declaredName(line)
      if (tier !== null) {
        markers++
        if (name === null) problems.push(`src/${path}: no item name after a stability marker`)
        else marked[tier].set(name, path)
      } else if (topLevel && name !== null && !unstableModule) {
        const exported = line.startsWith('pub ')
          ? !line.startsWith('pub mod ')
          : MACRO.test(line) && docs.includes('#[macro_export]')
        if (exported) (docs.includes('**Stability:**') ? other : unmarked).push({ name, path })
      }
    }
  }

  const body = section(readme, 'Stability')
  const lists = stabilityLists(body ?? '')
  if (markers === 0) {
    const silent = !sources.some((s) => /experimental|unstable/i.test(s.text))
    if (lists.experimental.size > 0 && silent)
      problems.push(
        'README.md "## Stability" lists experimental items, and no item in src/ is marked `**Experimental.**`',
      )
    return problems
  }
  if (body === null)
    return [...problems, 'src/ has stability markers; add a "## Stability" section to README.md']

  for (const [name, path] of marked.experimental) {
    if (!lists.experimental.has(name))
      problems.push(
        `src/${path} marks \`${name}\` experimental; list it under README.md "## Stability"`,
      )
  }
  for (const name of lists.experimental) {
    if (!marked.experimental.has(name))
      problems.push(
        `README.md "## Stability" lists \`${name}\` as experimental; no item of that name in src/ is marked so`,
      )
  }
  // Where one item says it is stable, every public item says what it is.
  if (marked.stable.size > 0) {
    for (const { name, path } of unmarked)
      problems.push(`src/${path}: \`${name}\` is public and has no stability marker`)
    const anywhere = ticked(body)
    for (const { name, path } of other) {
      if (!anywhere.has(name))
        problems.push(`src/${path}: \`${name}\` is public; name it in README.md "## Stability"`)
    }
    const named = lists.stable ?? anywhere
    for (const [name, path] of marked.stable) {
      if (!named.has(name))
        problems.push(`src/${path} marks \`${name}\` stable; name it in README.md "## Stability"`)
    }
    for (const name of lists.stable ?? []) {
      if (!marked.stable.has(name))
        problems.push(
          `README.md "## Stability" lists \`${name}\` as stable; no item of that name in src/ is marked so`,
        )
    }
  }
  return problems
}
