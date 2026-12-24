/**
 * The language of a file, from its name or, failing that, its `#!` line.
 *
 * The table is scc's `languages.json` (vendored, pinned by sha256) with our
 * overlay applied: Linguist's language type, doc-comment openers, which
 * language wins an extension two of them claim, and a few corrections. See
 * `data/overlay.ts` and `scripts/sync-data.ts`.
 */

import type { LanguageData } from './language-data.ts'
import { BY_EXTENSION, BY_FILENAME, BY_SHEBANG, LANGUAGE_DATA } from './languages.generated.ts'

export type { LanguageData, LanguageType, QuoteRule } from './language-data.ts'

/** @experimental */
export interface Language extends LanguageData {
  /** A stable slug of `name`: `typescript`, `c-plus-plus`, `c-sharp`, `go-plus`. */
  id: string
}

function slug(name: string): string {
  return name
    .toLowerCase()
    .replaceAll('++', '-plus-plus')
    .replaceAll('+', '-plus')
    .replaceAll('#', '-sharp')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

/**
 * Every language in the table, sorted by name.
 *
 * @experimental
 */
export const LANGUAGES: readonly Language[] = LANGUAGE_DATA.map((l) => ({ ...l, id: slug(l.name) }))

const byName = new Map(LANGUAGES.map((l) => [l.name, l]))

/**
 * The language scc calls `name`, if the table has it.
 *
 * @experimental
 */
export function languageNamed(name: string): Language | undefined {
  return byName.get(name)
}

/** An own key of a generated index, so `x.constructor` is not Object's. */
function own(index: Readonly<Record<string, number>>, key: string): number | undefined {
  return Object.hasOwn(index, key) ? index[key] : undefined
}

function baseOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

/**
 * The language of `path`, or null. The whole file name is tried first, then
 * each extension from the longest (`d.ts` before `ts`), then the interpreter
 * of a `#!` first line when `firstLine` is given.
 *
 * @experimental
 */
export function languageOf(path: string, firstLine?: string): Language | null {
  const base = baseOf(path).toLowerCase()
  const named = own(BY_FILENAME, base)
  if (named !== undefined) return LANGUAGES[named]!
  for (let dot = base.indexOf('.'); dot !== -1; dot = base.indexOf('.', dot + 1)) {
    const hit = own(BY_EXTENSION, base.slice(dot + 1))
    if (hit !== undefined) return LANGUAGES[hit]!
  }
  if (firstLine?.startsWith('#!') && !firstLine.startsWith('#![')) {
    const words = firstLine.slice(2).trim().split(/\s+/)
    let interp = baseOf(words[0] ?? '')
    if (interp === 'env') interp = words.find((w, i) => i > 0 && !w.startsWith('-')) ?? ''
    const hit = own(BY_SHEBANG, interp)
    if (hit !== undefined) return LANGUAGES[hit]!
  }
  return null
}
