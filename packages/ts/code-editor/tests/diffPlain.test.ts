import { describe, expect, test } from 'vitest'
import { codeDiffPlainDocument, type CodeDiffHunk } from '../src/diff.ts'

const hunk = (
  oldStart: number,
  newStart: number,
  lines: CodeDiffHunk['lines'],
  header = '',
): CodeDiffHunk => ({
  oldStart,
  oldLines: lines.filter((l) => l.kind !== 'add').length,
  newStart,
  newLines: lines.filter((l) => l.kind !== 'del').length,
  header,
  lines,
})

describe('codeDiffPlainDocument', () => {
  const first = hunk(1, 1, [
    { kind: 'del', oldNo: 1, newNo: null, text: 'old' },
    { kind: 'add', oldNo: null, newNo: 1, text: 'new' },
    { kind: 'context', oldNo: 2, newNo: 2, text: 'same' },
  ])
  const second = hunk(12, 12, [{ kind: 'add', oldNo: null, newNo: 12, text: 'later' }], '# Plan')

  test('shows no git hunk header, not even the heading after it', () => {
    const doc = codeDiffPlainDocument([first, second])
    expect(doc.text).not.toContain('@@')
    expect(doc.text).not.toContain('# Plan')
  })

  test('puts a plain separator, as a note row, where lines are skipped', () => {
    const doc = codeDiffPlainDocument([first, second])
    expect(doc.text.split('\n')).toEqual(['old', 'new', 'same', '9 unchanged lines', 'later'])
    expect(doc.rows.map((r) => r.kind)).toEqual(['del', 'add', 'context', 'note', 'add'])
  })

  test('says how much of the start is skipped, and nothing when the file starts at the hunk', () => {
    expect(codeDiffPlainDocument([first]).rows.map((r) => r.kind)).not.toContain('note')
    const later = codeDiffPlainDocument([
      hunk(6, 6, [{ kind: 'add', oldNo: null, newNo: 6, text: 'x' }]),
    ])
    expect(later.text.split('\n')[0]).toBe('5 unchanged lines')
  })

  test('counts the skipped lines, singular and with a separator for thousands', () => {
    const at = (start: number) =>
      codeDiffPlainDocument([
        hunk(start, start, [{ kind: 'add', oldNo: null, newNo: start, text: 'x' }]),
      ]).text.split('\n')[0]
    expect(at(2)).toBe('1 unchanged line')
    expect(at(1201)).toBe('1,200 unchanged lines')
  })

  test('counts from the line before for a hunk that only deletes', () => {
    const del = hunk(4, 3, [{ kind: 'del', oldNo: 4, newNo: null, text: 'gone' }])
    expect(del.newLines).toBe(0)
    expect(codeDiffPlainDocument([first, del]).text.split('\n')).toContain('1 unchanged line')
  })

  test('adds no end-of-file note and sizes the gutter to the widest number', () => {
    const doc = codeDiffPlainDocument([second])
    expect(doc.text).not.toContain('newline')
    expect(doc.digits).toBe(2)
  })

  test('counts from the right line after a hunk that only deletes', () => {
    const del = hunk(4, 3, [{ kind: 'del', oldNo: 4, newNo: null, text: 'gone' }])
    const after = hunk(10, 9, [{ kind: 'add', oldNo: null, newNo: 9, text: 'x' }])
    expect(codeDiffPlainDocument([del, after]).text.split('\n')).toEqual([
      '3 unchanged lines',
      'gone',
      '5 unchanged lines',
      'x',
    ])
  })

  test('keeps one row for a line with a carriage return, and none for no hunks', () => {
    const doc = codeDiffPlainDocument([
      hunk(1, 1, [{ kind: 'add', oldNo: null, newNo: 1, text: 'a\rb\r' }]),
    ])
    expect(doc.text).toBe('a\u240db')
    expect(doc.rows).toHaveLength(1)
    expect(codeDiffPlainDocument([])).toEqual({ text: '', rows: [], digits: 1 })
  })
})
