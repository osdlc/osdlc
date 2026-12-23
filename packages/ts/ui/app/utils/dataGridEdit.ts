/**
 * Write a grid edit into a delimited file's text: the one splice every file
 * host makes, on an `edit` from `DsDataGrid` or `DsDataGridFile`. Only the
 * edited field's bytes change, so the delimiter, the line endings, the BOM
 * and the quoting of every other field stay as the file wrote them.
 *
 * Its own file, apart from `dataGridSources.ts`, because it calls
 * `@osdlc/gfm-table`; the source adapters do not, and declare its shapes
 * instead.
 *
 * Layer utils are auto-imported into every consumer, so every export carries
 * a `dsGrid` / `DsGrid` prefix.
 *
 * @experimental
 */
import { applyDelimitedChanges, setDelimitedField, type DelimitedRead } from '@osdlc/gfm-table'
import { dsGridColumnIndex, dsGridRowIndex } from './dataGridSources'

/**
 * What a grid edit names: a cell (`rowKey` and `columnId`, as `DsGridEdit`
 * carries them) or, with no `rowKey`, a header cell (`DsGridHeaderEdit`).
 * `text` is what the field becomes, as typed.
 */
export interface DsGridEditTarget {
  rowKey?: string
  columnId: string
  text: string
}

/**
 * `text` with the field `edit` names set to `edit.text`, or null when the
 * edit names no field of `read`: a row key or column id the source did not
 * make, or a header edit of a file read with no header row. `read` must be
 * the read of `text`, and `idPrefix` the prefix the source's keys carry.
 *
 * After writing, re-read the result with `rereadDelimited(next, read)`, which
 * keeps the delimiter and header decision: a fresh read could sniff another.
 */
export function dsGridApplyEdit(
  text: string,
  read: DelimitedRead,
  edit: DsGridEditTarget,
  idPrefix = '',
): string | null {
  const column = dsGridColumnIndex(edit.columnId, idPrefix)
  if (column === null) return null
  let record
  if (edit.rowKey === undefined) record = read.headerRecord
  else {
    const r = dsGridRowIndex(edit.rowKey, idPrefix)
    record = r === null ? undefined : read.rows[r]
  }
  if (!record) return null
  return applyDelimitedChanges(text, setDelimitedField(read, record, column, edit.text))
}
