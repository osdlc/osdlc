/**
 * The cell editor's source changes: typed pipes write `\|`, and inner
 * changes land inside the cell's source range only. The text mapping itself
 * is tested in `@osdlc/gfm-table` (osdlc/osdlc).
 */

import { describe, expect, test } from 'vitest'
import { ChangeSet, EditorState } from '@codemirror/state'
import { cellTextFromSource, literalPipeFixes } from '@osdlc/gfm-table'
import { cellChangesToSource } from '../../src/plugins/table-cell-text.ts'

describe('cellChangesToSource', () => {
  const line = '| a \\| b | c |'
  const base = 2 // `a \| b` starts after `| `
  const source = 'a \\| b'

  function apply(innerChanges: ChangeSet): string {
    const cell = cellTextFromSource(source)
    const specs = cellChangesToSource(innerChanges, cell, base)
    return EditorState.create({ doc: line }).update({ changes: specs }).state.doc.toString()
  }

  test('typing a pipe after the text writes an escaped pipe at the cell end', () => {
    expect(apply(ChangeSet.of({ from: 5, insert: '|' }, 5))).toBe('| a \\| b\\| | c |')
  })

  test('deleting the shown pipe deletes the whole escape', () => {
    expect(apply(ChangeSet.of({ from: 2, to: 3 }, 5))).toBe('| a  b | c |')
  })

  test('every change stays inside the cell text range', () => {
    const cell = cellTextFromSource(source)
    const specs = cellChangesToSource(
      ChangeSet.of(
        [
          { from: 0, to: 1, insert: 'z' },
          { from: 5, insert: '!' },
        ],
        5,
      ),
      cell,
      base,
    )
    for (const spec of specs) {
      expect(spec.from).toBeGreaterThanOrEqual(base)
      expect(spec.to).toBeLessThanOrEqual(base + source.length)
    }
  })
})

describe('round trip through literalPipeFixes', () => {
  /** Apply `literalPipeFixes` for `inserted` to `text`, as the cell editor's filter does. */
  function fix(text: string, inserted: { from: number; to: number }[]): string {
    const changes = ChangeSet.of(literalPipeFixes(text, inserted), text.length)
    return changes.apply(EditorState.create({ doc: text }).doc).toString()
  }

  test('round trip: typed pipes stay literal pipes through source and back', () => {
    for (const before of ['a', 'a\\', 'a\\\\', '\\']) {
      const typed = `${before}|`
      const text = fix(typed, [{ from: before.length, to: typed.length }])
      // Inner change: `before` -> `text`, written to source.
      const cell = cellTextFromSource(before)
      const specs = cellChangesToSource(
        ChangeSet.of({ from: before.length, insert: text.slice(before.length) }, before.length),
        cell,
        0,
      )
      const source = EditorState.create({ doc: before }).update({ changes: specs }).state.doc
      // Lezer's splitter: the pipe is escaped iff an odd run of backslashes precedes it.
      const run = /\\*(?=\|$)/.exec(source.toString())![0].length
      expect(run % 2, `${JSON.stringify(before)} -> ${source}`).toBe(1)
      expect(cellTextFromSource(source.toString()).text).toBe(text)
    }
  })
})
