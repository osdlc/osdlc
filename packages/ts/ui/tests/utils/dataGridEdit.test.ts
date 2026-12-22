import { describe, expect, test } from 'vitest'
import { readDelimited, rereadDelimited } from '@osdlc/gfm-table'
import { dsGridApplyEdit } from '../../app/utils/dataGridEdit'
import { dsGridFromDelimited } from '../../app/utils/dataGridSources'

const FILE = 'name;n;note\r\nAda;1;"x;y"\r\nBob;2\r\n'

describe('dsGridApplyEdit', () => {
  test('a cell edit splices only that field', () => {
    const read = readDelimited(FILE)
    expect(dsGridApplyEdit(FILE, read, { rowKey: 'r0', columnId: 'c1', text: '1.50' })).toBe(
      'name;n;note\r\nAda;1.50;"x;y"\r\nBob;2\r\n',
    )
  })

  test('a value that needs quotes gets them; the others keep theirs', () => {
    const read = readDelimited(FILE)
    expect(dsGridApplyEdit(FILE, read, { rowKey: 'r0', columnId: 'c0', text: 'A;da' })).toBe(
      'name;n;note\r\n"A;da";1;"x;y"\r\nBob;2\r\n',
    )
  })

  test('a padding cell of a short row fills the row out', () => {
    const read = readDelimited(FILE)
    expect(dsGridApplyEdit(FILE, read, { rowKey: 'r1', columnId: 'c2', text: 'z' })).toBe(
      'name;n;note\r\nAda;1;"x;y"\r\nBob;2;z\r\n',
    )
  })

  test('an edit with no rowKey renames the header cell', () => {
    const read = readDelimited(FILE)
    const next = dsGridApplyEdit(FILE, read, { columnId: 'c0', text: 'who' })!
    expect(next).toBe('who;n;note\r\nAda;1;"x;y"\r\nBob;2\r\n')
    // Re-read the way a host does: the header holds, the rows keep their keys.
    const source = dsGridFromDelimited(rereadDelimited(next, read))
    expect(source.columns[0]!.label).toBe('who')
    expect(source.rows.map((r) => r.key)).toEqual(['r0', 'r1'])
  })

  test('the id prefix is honoured', () => {
    const read = readDelimited(FILE)
    expect(
      dsGridApplyEdit(FILE, read, { rowKey: 'xr0', columnId: 'xc1', text: '9' }, 'x'),
    ).toContain('Ada;9;')
    expect(dsGridApplyEdit(FILE, read, { rowKey: 'r0', columnId: 'c1', text: '9' }, 'x')).toBeNull()
  })

  test('null for a key or id the source did not make, or a header the file lacks', () => {
    const read = readDelimited(FILE)
    expect(dsGridApplyEdit(FILE, read, { rowKey: 'r9', columnId: 'c0', text: 'x' })).toBeNull()
    expect(dsGridApplyEdit(FILE, read, { rowKey: 'row0', columnId: 'c0', text: 'x' })).toBeNull()
    expect(dsGridApplyEdit(FILE, read, { rowKey: 'r0', columnId: 'name', text: 'x' })).toBeNull()
    const bare = '1,2\n3,4\n'
    const headless = readDelimited(bare, { header: false })
    expect(dsGridApplyEdit(bare, headless, { columnId: 'c0', text: 'x' })).toBeNull()
  })
})
