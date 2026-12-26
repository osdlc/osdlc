/**
 * Refs as a markdown store writes them. In the model a ref holds an id; under a kind's
 * `document.links: wikilink` the stored value is `[[<id>]]` or `[[<id>-<slug>]]`. Under
 * `document.crossProject` the id may follow the name of the project that holds the record:
 * `<project>:<id>`. Everything the harness knows about that encoding is here: the validator,
 * the emitters and a consumer that reads ids out of stored values all build on these.
 */
import { type Ir, type KindDef, type Links } from './ir.ts'
import { isAlias } from './names.ts'
import { ANY_KIND, type Spec } from './pack.ts'
import { regex } from './values.ts'

/** Admits any id: a ref to `*`, or to a kind that declares no `id` pattern. */
const ANY_ID = '[^\\s\\[\\]|]+'
/** The optional `-slug` after an id in a wikilink. */
const SLUG = '-[a-z0-9]+(?:-[a-z0-9]+)*'
/**
 * The source of the pattern a project's name matches, as before the `:` of a cross-project ref.
 * Loose, because a project may be named after a folder or a remote, spaces and all: any text
 * without `:`, a line break, a tab or wikilink syntax, and with no space at either end.
 *
 * @experimental
 */
export const PROJECT_SOURCE =
  '[^:\\s\\[\\]|#](?:[^:\\r\\n\\t\\v\\f\\u2028\\u2029\\[\\]|#]*[^:\\s\\[\\]|#])?'

/**
 * A kind's `id` pattern, through aliases, or undefined when it declares none.
 *
 * @experimental
 */
export function idPattern(ir: Ir, kind: KindDef | undefined): string | undefined {
  let spec: Spec | undefined = kind?.props.id
  while (spec?.type && !spec.pattern) {
    const t = ir.types[spec.type]
    if (!t || !isAlias(t)) break
    spec = t.spec
  }
  return spec?.pattern
}

/**
 * The inside of an `id` pattern of the form `^…$` with no other top-level `^`, `$` or `|`,
 * which a ref can embed; undefined for any other form. Compile requires this form of every
 * kind a ref targets.
 *
 * @experimental
 */
export function idInner(pattern: string): string | undefined {
  if (!pattern.startsWith('^') || !pattern.endsWith('$')) return undefined
  const inner = pattern.slice(1, -1)
  let depth = 0
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]
    if (c === '\\') {
      if (++i >= inner.length) return undefined // the closing `$` was escaped
    } else if (c === '[') {
      for (i++; i < inner.length && inner[i] !== ']'; i++) if (inner[i] === '\\') i++
    } else if (c === '(') depth++
    else if (c === ')') depth--
    else if (depth === 0 && (c === '|' || c === '^' || c === '$')) return undefined
  }
  return inner
}

/**
 * Options for `refPattern`.
 *
 * @experimental
 */
export interface RefPatternOptions {
  /**
   * Spell the pattern's own groups (the id alternation, the slug) as capture groups `(…)`
   * rather than `(?:…)`. The strings it admits are the same; a consumer whose messages
   * quote the pattern may want this spelling.
   */
  capture?: boolean
  /** Admit `<project>:` before the id, as a kind's `document.crossProject` does. */
  crossProject?: boolean | undefined
}

/** The id part of a ref to `targets`: the target kinds' id patterns, alternated. */
function idSource(ir: Ir, targets: string[], open: string): string {
  const ids = targets.map((t) => {
    if (t === ANY_KIND) return undefined
    const p = idPattern(ir, ir.kinds[t])
    return p === undefined ? undefined : idInner(p)
  })
  const alts = ids.includes(undefined) ? [ANY_ID] : [...new Set(ids as string[])]
  return alts.length === 1 ? alts[0]! : `${open}${alts.join('|')})`
}

/**
 * The pattern a ref to `targets` must match: the bare id, or `[[<id>(-slug)?]]` under
 * `wikilink`; with `crossProject`, `<project>:` may come before the id. The id alternates the
 * target kinds' `id` patterns; each is `^…$` with no top-level alternation (compile checks), so
 * its inside embeds as is.
 *
 * @experimental
 */
export function refPattern(
  ir: Ir,
  targets: string[],
  links: Links,
  options: RefPatternOptions = {},
): string {
  const open = options.capture ? '(' : '(?:'
  const project = options.crossProject ? `(?:${PROJECT_SOURCE}:)?` : ''
  return refSource(project + idSource(ir, targets, open), links, open)
}

/** The bare id, or `[[<id>(-slug)?]]`, its slug group opened with `open`. */
const refSource = (id: string, links: Links, open: string): string =>
  links === 'wikilink' ? `^\\[\\[${id}${open}${SLUG})?\\]\\]$` : `^${id}$`

/**
 * The text inside `[[…]]`, or undefined when `value` is not one wikilink.
 *
 * @experimental
 */
export function parseWikilink(value: string): string | undefined {
  const m = /^\[\[([^[\]]+)\]\]$/.exec(value)
  return m?.[1]
}

/**
 * Wraps a link target as a wikilink: `S-0001` is `[[S-0001]]`.
 *
 * @experimental
 */
export const wikilink = (target: string): string => `[[${target}]]`

/**
 * The record a ref names: its id, and its project when the ref names one.
 *
 * @experimental
 */
export interface RefTarget {
  id: string
  project?: string | undefined
}

/**
 * The record a stored ref value names, or undefined when it is not a ref to `targets`. Under
 * `wikilink` the slug is dropped: `[[S-0001-use-the-seam]]` names `S-0001`. With `crossProject`,
 * `[[dev:S-0001]]` names `S-0001` of the project `dev`. A ref to `*`, or to a kind without an
 * `id` pattern, cannot tell an id from a slug and returns the whole target as the id; with
 * `crossProject`, what comes before its first `:` is read as the project.
 *
 * @experimental
 */
export function refTarget(
  ir: Ir,
  targets: string[],
  value: string,
  links: Links,
  options: Pick<RefPatternOptions, 'crossProject'> = {},
): RefTarget | undefined {
  const project = options.crossProject ? `(?:(?<project>${PROJECT_SOURCE}):)?` : ''
  const id = `${project}(?<id>${idSource(ir, targets, '(?:')})`
  const found = regex(refSource(id, links, '(?:')).exec(value)?.groups
  return found && { id: found.id!, project: found.project }
}

/**
 * The id a stored ref value names, as `refTarget` reads it.
 *
 * @experimental
 */
export function refId(
  ir: Ir,
  targets: string[],
  value: string,
  links: Links,
  options: Pick<RefPatternOptions, 'crossProject'> = {},
): string | undefined {
  return refTarget(ir, targets, value, links, options)?.id
}

/**
 * The value a ref to `target` is stored as: its id, after `<project>:` when it names a project,
 * and inside `[[…]]` under `wikilink`.
 *
 * @experimental
 */
export function refValue(target: RefTarget, links: Links): string {
  const id = target.project === undefined ? target.id : `${target.project}:${target.id}`
  return links === 'wikilink' ? wikilink(id) : id
}
