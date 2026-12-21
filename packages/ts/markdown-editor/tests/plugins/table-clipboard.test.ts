/**
 * Table clipboard: HTML, TSV and markdown clipboards read into a
 * cell grid. TSV, HTML writing and paste placement are tested in `@osdlc/gfm-table` (osdlc/osdlc).
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { describe, expect, test } = await import('vitest')
const { markdown, markdownLanguage } = await import('@codemirror/lang-markdown')
const { gridFromClipboard, gridFromHtml, gridFromMarkdown, htmlFromGrid } =
  await import('../../src/plugins/table-clipboard.ts')

const MD = markdown({ base: markdownLanguage })

describe('gridFromHtml', () => {
  test('reads cell text from the first table', () => {
    const html =
      '<meta charset="utf-8"><table><thead><tr><th>H <b>1</b></th><th>H2</th></tr></thead>' +
      '<tbody><tr><td>a\n b</td><td colspan="2">c</td></tr></tbody></table><table><tr><td>z</td></tr></table>'
    expect(gridFromHtml(html)).toEqual([
      ['H 1', 'H2', ''],
      ['a b', 'c', ''],
    ])
  })

  test('a rowspan keeps the cells after it in their own columns', () => {
    expect(
      gridFromHtml('<table><tr><td rowspan="2">A</td><td>B1</td></tr><tr><td>B2</td></tr></table>'),
    ).toEqual([
      ['A', 'B1'],
      ['', 'B2'],
    ])
    expect(
      gridFromHtml(
        '<table><tr><td>x</td><td rowspan="3" colspan="2">M</td><td>y</td></tr>' +
          '<tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>',
      ),
    ).toEqual([
      ['x', 'M', '', 'y'],
      ['1', '', '', '2'],
      ['3', '', '', '4'],
    ])
  })

  test('the editor own cells give back their markdown', () => {
    const html = htmlFromGrid([['bold']], [['**bold**']], false)
    expect(gridFromHtml(html)).toEqual([['**bold**']])
  })

  test('a table among prose is not a grid; styles and markup around it are fine', () => {
    expect(gridFromHtml('<p>Intro</p><table><tr><td>a</td><td>b</td></tr></table>')).toBeNull()
    expect(
      gridFromHtml(
        '<meta charset="utf-8"><google-sheets-html-origin><style>td { color: red }</style>' +
          '<table><tr><td>a</td><td>b</td></tr></table>',
      ),
    ).toEqual([['a', 'b']])
  })

  test('no table, no grid; scripts never run', () => {
    expect(gridFromHtml('<p>hi</p>')).toBeNull()
    ;(globalThis as { pwned?: boolean }).pwned = false
    gridFromHtml('<table><tr><td><img src=x onerror="globalThis.pwned=true">x</td></tr></table>')
    expect((globalThis as { pwned?: boolean }).pwned).toBe(false)
  })
})

describe('gridFromMarkdown', () => {
  test('a whole table gives every row, header included, cells unescaped', () => {
    expect(gridFromMarkdown('| a | b |\n| --- | --- |\n| c\\|d | **e** |\n', MD)).toEqual([
      ['a', 'b'],
      ['c|d', '**e**'],
    ])
  })

  test('bare rows parse under a scratch header; ragged rows are padded', () => {
    expect(gridFromMarkdown('| a | b |\n| c |', MD)).toEqual([
      ['a', 'b'],
      ['c', ''],
    ])
    expect(gridFromMarkdown('a | b\n--- | ---\nc | d', MD)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ])
  })

  test('prose is not a table', () => {
    expect(gridFromMarkdown('hello\nworld', MD)).toBeNull()
    expect(gridFromMarkdown('one | two', MD)).toBeNull()
    expect(gridFromMarkdown('| a |\nplain', MD)).toBeNull()
  })

  test('bare rows without a leading pipe, like a shell pipeline, are not a table', () => {
    expect(gridFromMarkdown('ls | grep a\ncat b | wc', MD)).toBeNull()
    expect(gridFromMarkdown('a | b\nc | d', MD)).toBeNull()
    expect(gridFromMarkdown('| a | b |\nc | d', MD)).toBeNull()
  })
})

describe('gridFromClipboard', () => {
  test('HTML first, then TSV, then markdown rows', () => {
    expect(
      gridFromClipboard({ html: '<table><tr><td>h</td></tr></table>', text: 'a\tb' }, MD),
    ).toEqual([['h']])
    expect(gridFromClipboard({ html: '<p>x</p>', text: 'a\tb' }, MD)).toEqual([['a', 'b']])
    expect(gridFromClipboard({ html: '', text: '| a | b |' }, MD)).toEqual([['a', 'b']])
    expect(gridFromClipboard({ html: '', text: 'just text' }, MD)).toBeNull()
  })

  test('prose HTML around a table falls back to the plain text', () => {
    const html = '<p>See:</p><table><tr><td>a</td><td>b</td></tr></table>'
    expect(gridFromClipboard({ html, text: 'See:\na b' }, MD)).toBeNull()
    expect(gridFromClipboard({ html: '', text: '\tfoo()\n\tbar()' }, MD)).toBeNull()
    expect(gridFromClipboard({ html: '', text: 'ls | grep a\ncat b | wc' }, MD)).toBeNull()
  })
})
