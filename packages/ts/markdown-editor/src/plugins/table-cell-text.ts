/** The cell editor's source changes. The text mapping lives in `@osdlc/gfm-table`. */

import type { ChangeSet } from '@codemirror/state'
import { type CellText, escapeCellInsert, sourceOffset } from '@osdlc/gfm-table'

/**
 * The source changes for a cell-editor change set. `changes` is relative to
 * `cell.text`; the specs returned are absolute, with `base` the document
 * position of the cell text's first byte.
 */
export function cellChangesToSource(
  changes: ChangeSet,
  cell: CellText,
  base: number,
): { from: number; to: number; insert: string }[] {
  const specs: { from: number; to: number; insert: string }[] = []
  changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    specs.push({
      from: base + sourceOffset(cell, fromA),
      to: base + sourceOffset(cell, toA),
      insert: escapeCellInsert(inserted.toString()),
    })
  })
  return specs
}
