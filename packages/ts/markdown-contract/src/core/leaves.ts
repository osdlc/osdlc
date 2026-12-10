/**
 * Content leaves: `table`, `list`, `code` and `maxWords`. Each names the block kind a section
 * must hold, which the structure plane checks, and keeps its options on `config`, which the
 * content plane (`./content.ts`) reads to check the block's data.
 *
 * Every leaf takes `label`, and `list` and `table` take `orNone` (`BlockSelect`): they choose
 * the block the leaf reads, and sit on the `LeafSpec` itself, not on `config`.
 */
import type { z, ZodType } from 'zod'

import { ContractBuildError } from './grammar.js'
import { selectKey } from './slots.js'
import type { BlockKind, BlockSelect, LeafSpec } from './types.js'

/**
 * The row type a table leaf reads back as. Each declared column is a key: a column with a cell
 * schema holds that schema's output type, and any other column holds the cell's text.
 */
export type RowOf<Cols extends string, C> = {
  [K in Cols]: K extends keyof C ? z.output<C[K]> : string
}

/** The options of a table leaf other than `columns`, `cells` and {@link BlockSelect}. */
interface TableOptions {
  anchor?: string
  minRows?: number
  extraColumns?: 'ignore' | 'error'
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
 * @param s.minRows The fewest body rows.
 * @param s.extraColumns `"error"` reports columns not in `columns`; `"ignore"` (the default) allows them.
 * @param s.cells A Zod schema per column, for the cell text.
 * @param s.label See {@link BlockSelect.label}.
 * @param s.orNone See {@link BlockSelect.orNone}. The typed model reads the paragraph as a table
 *   with the leaf's columns and no rows.
 * @throws {ContractBuildError} When `label` is empty once read (`contract/leaf-label`), or
 *   `orNone` is an empty list or has a word that is empty once read (`contract/leaf-or-none`).
 */
export function table<const Cols extends string = string>(
  s: TableOptions & BlockSelect & { columns: Cols[]; cells?: undefined },
): LeafSpec<Record<string, string>>
export function table<const Cols extends string, C extends Partial<Record<Cols, z.core.$ZodType>>>(
  s: TableOptions & BlockSelect & { columns: Cols[]; cells: C },
): LeafSpec<RowOf<Cols, C>>
// A config built at run time, such as from YAML: the rows read back untyped.
export function table(
  s: TableOptions & BlockSelect & { columns: string[]; cells?: Record<string, ZodType> },
): LeafSpec
export function table(
  s: TableOptions &
    BlockSelect & { columns: string[]; cells?: Record<string, unknown> | undefined },
): LeafSpec {
  const { label, orNone, ...config } = s
  return leaf('table', config, label, orNone)
}

/** The options of a list leaf other than {@link BlockSelect} and `everyItem`. */
interface ListOptions {
  ordered?: boolean
  minItems?: number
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
 * @param s.label See {@link BlockSelect.label}.
 * @param s.orNone See {@link BlockSelect.orNone}. The typed model reads the paragraph as a list
 *   with no items.
 * @throws {ContractBuildError} When `label` is empty once read (`contract/leaf-label`), or
 *   `orNone` is an empty list or has a word that is empty once read (`contract/leaf-or-none`).
 */
export function list<I extends z.core.$ZodType>(
  s: ListOptions & BlockSelect & { everyItem: I },
): LeafSpec<unknown, z.output<I>>
export function list(s: ListOptions & BlockSelect & { everyItem?: 'checkbox' }): LeafSpec
// A config built at run time, such as from YAML: the items read back untyped.
export function list(s: ListOptions & BlockSelect & { everyItem?: 'checkbox' | ZodType }): LeafSpec
export function list(
  s: ListOptions & BlockSelect & { everyItem?: 'checkbox' | ZodType },
): LeafSpec {
  const { label, orNone, ...config } = s
  return leaf('list', config, label, orNone)
}

/**
 * A code leaf: the section must hold a fenced code block, in language `lang` when given.
 *
 * @param s.lang The language the fence's info string must name.
 * @param s.label See {@link BlockSelect.label}.
 * @throws {ContractBuildError} When `label` is empty once read (`contract/leaf-label`).
 */
export function code(s: { lang?: string } & Pick<BlockSelect, 'label'>): LeafSpec {
  const { label, ...config } = s
  return leaf('code', config, label)
}

/**
 * A paragraph leaf: the section must hold a paragraph of at most `n` words.
 *
 * @param n The most words.
 * @param opts.label See {@link BlockSelect.label}.
 * @throws {ContractBuildError} When `label` is empty once read (`contract/leaf-label`).
 */
export function maxWords(n: number, opts: Pick<BlockSelect, 'label'> = {}): LeafSpec {
  return leaf('paragraph', { maxWords: n }, opts.label)
}

/** A leaf of `kind` with its data options and the options that choose its block. */
function leaf(
  kind: BlockKind,
  config: object,
  label: string | undefined,
  orNone?: true | string[],
): LeafSpec {
  if (label !== undefined && selectKey(label, ':') === '') {
    throw new ContractBuildError(
      'contract/leaf-label',
      `leaf label ‘${label}’ is empty once trimmed and its trailing ‘:’ removed, so it matches no paragraph`,
    )
  }
  if (Array.isArray(orNone)) {
    if (orNone.length === 0) {
      throw new ContractBuildError('contract/leaf-or-none', 'orNone needs at least one word')
    }
    const blank = orNone.find((w) => selectKey(w, '.') === '')
    if (blank !== undefined) {
      throw new ContractBuildError(
        'contract/leaf-or-none',
        `orNone word ‘${blank}’ is empty once trimmed and its trailing ‘.’ removed, so it matches an empty paragraph`,
      )
    }
  }
  return {
    kind,
    config,
    ...(label !== undefined ? { label } : {}),
    ...(orNone !== undefined ? { orNone } : {}),
  }
}
