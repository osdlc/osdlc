/**
 * Content leaves: `table`, `list`, `code` and `maxWords`. Each names the block kind a section
 * must hold, which the structure plane checks, and keeps its options on `config`, which the
 * content plane (`./content.ts`) reads to check the block's data.
 *
 * Every leaf takes `label`: the leaf then reads the block after the section's paragraph that
 * starts with the label, such as `Sources read:`, or the rest of that paragraph when the answer
 * is on the same line (`Searches: None.`). See `leafBlock` in `./slots.ts`.
 */
import type { z, ZodType } from 'zod'

import type { LeafSpec } from './types.js'

/**
 * The row type a table leaf reads back as. Each declared column is a key: a column with a cell
 * schema holds that schema's output type, and any other column holds the cell's text.
 */
export type RowOf<Cols extends string, C> = {
  [K in Cols]: K extends keyof C ? z.output<C[K]> : string
}

/**
 * A table leaf: the section must hold a table with these columns.
 *
 * With `cells`, each named column's text is checked by its Zod schema, and the typed model
 * reads the rows back as `RowOf<columns, cells>`: a schema that transforms its value gives the
 * transformed value. Without `cells`, rows read back as `Record<string, string>`.
 *
 * @param s.columns The columns the table must have.
 * @param s.anchor The table's `^anchor` id. In a `content` record the record key is the anchor:
 *   validation checks the block with that `^key`, and the typed model exposes it on the section
 *   under the key. Set `anchor` to the key, or leave it out. A leaf with `label` reads no anchor.
 * @param s.label Read the block after the paragraph that starts with this text, instead of the
 *   block with the record key's anchor (see {@link list}).
 * @param s.minRows The fewest body rows.
 * @param s.extraColumns `"error"` reports columns not in `columns`; `"ignore"` (the default) allows them.
 * @param s.cells A Zod schema per column, for the cell text.
 * @param s.orNone Accept a paragraph that says there is nothing, such as `None.`, in place of the
 *   table (see {@link list}). The typed model reads it as a table with no rows.
 */
export function table<const Cols extends string = string>(s: {
  columns: Cols[]
  anchor?: string
  minRows?: number
  extraColumns?: 'ignore' | 'error'
  orNone?: true | string[]
  label?: string
  cells?: undefined
}): LeafSpec<Record<string, string>>
export function table<
  const Cols extends string,
  C extends Partial<Record<Cols, z.core.$ZodType>>,
>(s: {
  columns: Cols[]
  anchor?: string
  minRows?: number
  extraColumns?: 'ignore' | 'error'
  orNone?: true | string[]
  label?: string
  cells: C
}): LeafSpec<RowOf<Cols, C>>
// A config built at run time, such as from YAML: the rows read back untyped.
export function table(s: {
  columns: string[]
  anchor?: string
  minRows?: number
  extraColumns?: 'ignore' | 'error'
  orNone?: true | string[]
  label?: string
  cells?: Record<string, ZodType>
}): LeafSpec
export function table(s: {
  columns: string[]
  anchor?: string
  minRows?: number
  cells?: Record<string, unknown> | undefined
  extraColumns?: 'ignore' | 'error'
  orNone?: true | string[]
  label?: string
}): LeafSpec {
  return { kind: 'table', config: s }
}

/**
 * A list leaf: the section must hold a list.
 *
 * With `everyItem` set to a Zod schema, each item's text is checked by it, and the typed model
 * reads the items back as the schema's output type. `everyItem: "checkbox"` requires every item
 * to be a task list item. Otherwise items read back as `ListItem`.
 *
 * @param s.ordered Kept on `config`; this version does not check it.
 * @param s.everyItem A Zod schema for each item's text, or `"checkbox"`.
 * @param s.minItems The fewest items.
 * @param s.orNone Accept a paragraph that says there is nothing in place of the list. `true`
 *   means `["None"]`. When the block the leaf reads is a paragraph whose text, trimmed and
 *   without one trailing `.`, equals one of the words (ignoring case, and read the same way), the
 *   leaf is satisfied: no `structure/block-kind` and no item checks. The typed model reads it as
 *   a list with no items. Any other paragraph is still `structure/block-kind`.
 * @param s.label Read the block after the section's first paragraph that starts with this text,
 *   such as `Sources read` for a paragraph `Sources read:`. The two are compared trimmed, without
 *   a trailing `:`, ignoring case. When the paragraph goes on after the label's `:`
 *   (`Searches: None.`), the leaf reads the rest (`None.`) as a paragraph at the label
 *   paragraph's line, so `orNone` works for a one-line answer. In a `content` record the key
 *   still names the entry, and no `^anchor` is read. With no such paragraph, or no block after
 *   it, the section gets `structure/block-missing`.
 */
export function list<I extends z.core.$ZodType>(s: {
  ordered?: boolean
  everyItem: I
  minItems?: number
  orNone?: true | string[]
  label?: string
}): LeafSpec<unknown, z.output<I>>
export function list(s: {
  ordered?: boolean
  everyItem?: 'checkbox'
  minItems?: number
  orNone?: true | string[]
  label?: string
}): LeafSpec
// A config built at run time, such as from YAML: the items read back untyped.
export function list(s: {
  ordered?: boolean
  everyItem?: 'checkbox' | ZodType
  minItems?: number
  orNone?: true | string[]
  label?: string
}): LeafSpec
export function list(s: {
  ordered?: boolean
  everyItem?: 'checkbox' | ZodType
  minItems?: number
  orNone?: true | string[]
  label?: string
}): LeafSpec {
  return { kind: 'list', config: s }
}

/**
 * A code leaf: the section must hold a fenced code block, in language `lang` when given.
 *
 * @param s.lang The language the fence's info string must name.
 * @param s.label Read the block after the paragraph that starts with this text (see {@link list}).
 */
export function code(s: { lang?: string; label?: string }): LeafSpec {
  return { kind: 'code', config: s }
}

/**
 * A paragraph leaf: the section must hold a paragraph of at most `n` words.
 *
 * @param n The most words.
 * @param opts.label Read the paragraph after the one that starts with this text, or the rest of
 *   that paragraph when it goes on after the label's `:` (see {@link list}).
 */
export function maxWords(n: number, opts: { label?: string } = {}): LeafSpec {
  return { kind: 'paragraph', config: { ...opts, maxWords: n } }
}
