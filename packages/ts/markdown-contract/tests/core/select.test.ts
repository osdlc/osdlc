import { describe, expect, test } from 'vitest'

import {
  atxHeading,
  selectBlock,
  selectBlockRange,
  selectFragment,
  selectHeading,
  selectHeadingPath,
  selectHeadingRange,
} from '../../src/core/select.js'

// select.ts reads a link fragment as Obsidian does. Ported from the Rust crate's select.rs
// tests, which these functions match.

describe('headings and blocks', () => {
  test('a heading path selects a section with its subsections; a marker labels a list', () => {
    const body =
      '# Parent\n\n## Selected\n\nText.\n\n### Child\n\nChild text.\n\n## Later\n\n- Item one\n- Item two\n\n^list-block\n'
    const section = selectHeading(body, 'Parent#Selected')!
    expect(section).toContain('### Child')
    expect(section).not.toContain('## Later')
    expect(selectBlock(body, 'list-block')).toBe('- Item one\n- Item two')
  })

  test('a heading inside a fence neither ends nor starts a section', () => {
    const body =
      '## PR body\n\nTemplate:\n\n```md\n## Summary\n<why>\n\n~~~\n# Not closed by this\n~~~\n```\n\nAfter the fence.\n\n## Next\n\nOther.\n'
    const section = selectHeading(body, 'PR body')!
    expect(section).toContain('## Summary')
    expect(section.endsWith('After the fence.')).toBe(true)
    expect(section.match(/```/g)).toHaveLength(2)
    expect(selectHeading(body, 'Summary')).toBeUndefined()
  })

  test('a closing hash run is stripped only after whitespace', () => {
    const cases: Array<[string, string]> = [
      ['## foo ##', 'foo'],
      ['###   bar    ###', 'bar'],
      ['# foo ##################################', 'foo'],
      ['##### foo ##', 'foo'],
      ['### foo ###     ', 'foo'],
      ['### foo ### b', 'foo ### b'],
      ['# foo#', 'foo#'],
      ['### foo \\###', 'foo \\###'],
      ['## foo #\\##', 'foo #\\##'],
      ['# foo \\#', 'foo \\#'],
      ['# #', ''],
      ['## Learn C#', 'Learn C#'],
    ]
    for (const [line, text] of cases) expect(atxHeading(line)?.text, line).toBe(text)
    expect(atxHeading('## Learn C#')).toEqual({ depth: 2, text: 'Learn C#' })
    expect(atxHeading('##')).toBeUndefined()
    expect(atxHeading('## ')).toBeUndefined()
    expect(atxHeading('####### seven')).toBeUndefined()
    expect(atxHeading('    # four spaces')).toBeUndefined()
  })

  test('a heading ending in a hash is selected by its whole text only', () => {
    const body = '## Learn C#\n\nbody\n\n## Next\n'
    expect(selectHeading(body, 'Learn C')).toBeUndefined()
    expect(selectHeading(body, 'Learn C#')).toBe('## Learn C#\n\nbody')
  })

  test('a whole-selector match wins over the path reading', () => {
    const body = '# A\n\npath\n\n## B\n\npath child\n\n# A#B\n\nwhole\n'
    expect(selectHeading(body, 'A#B')).toBe('# A#B\n\nwhole')
    // selectHeadingPath never tries the path as one heading's text.
    expect(selectHeadingPath(body, ['A', 'B'])).toBe('## B\n\npath child')
  })

  test('a heading selector disambiguates by ancestry', () => {
    const body =
      '# First\n\n## Details\n\nfirst details\n\n# Second\n\n## Details\n\nsecond details\n'
    const section = selectHeading(body, 'Second#Details')!
    expect(section).toContain('second details')
    expect(section).not.toContain('first details')
  })

  test('an H1 is a plain heading, not a title', () => {
    const body = '# Title\n\nintro\n\n## A\n\na\n'
    expect(selectHeading(body, 'Title')).toBe(body.trim())
    expect(selectHeadingPath(body, ['Title', 'A'])).toBe('## A\n\na')
  })

  test('a heading with no text is never selected, and still ends a section', () => {
    const body = '##  \n\nx\n\n## B\n'
    expect(selectHeading(body, '')).toBeUndefined()
    expect(selectHeading(body, '  ')).toBeUndefined()
    expect(selectHeadingPath(body, [''])).toBeUndefined()
    expect(selectFragment(body, '')).toBeUndefined()
    expect(selectHeading('## A\n\na\n\n##  \n\nx\n', 'A')).toBe('## A\n\na')
  })
})

describe('block markers', () => {
  test('a marker on a list item selects that item alone', () => {
    expect(selectBlock('- one ^here\n- two\n', 'here')).toBe('- one')
  })

  test('a marker at the end of a paragraph labels the whole paragraph', () => {
    const body = '## H\nfirst line\nsecond line ^para\n\nnext\n'
    expect(selectBlock(body, 'para')).toBe('first line\nsecond line')
    expect(selectBlock(body, 'missing')).toBeUndefined()
    expect(selectBlock('^alone\n', 'alone')).toBeUndefined()
    expect(selectBlock('x^glued\n', 'glued')).toBeUndefined()
  })
})

describe('ranges and fragments', () => {
  test('ranges point into the body and text reads CRLF as LF', () => {
    const body = '## A\r\n\r\nalpha ^id\r\n\r\n## B\r\n'
    const r = selectHeadingRange(body, 'A')!
    expect(body.slice(r.start, r.end)).toBe('## A\r\n\r\nalpha ^id')
    expect(selectHeading(body, 'A')).toBe('## A\n\nalpha ^id')
    const b = selectBlockRange(body, 'id')!
    expect(body.slice(b.start, b.end)).toBe('alpha')
  })

  test('ranges are UTF-16 offsets', () => {
    const body = '## 😀 é\n\nα ^id\n'
    const r = selectBlockRange(body, 'id')!
    expect(r).toEqual({ start: 9, end: 10 })
    expect(body.slice(r.start, r.end)).toBe('α')
  })

  test('a fragment is a block, a heading or the whole body', () => {
    const body = '\n## A\n\nalpha ^id\n\n'
    expect(selectFragment(body)).toBe('## A\n\nalpha ^id')
    expect(selectFragment(body, '^id')).toBe('alpha')
    expect(selectFragment(body, 'A')).toBe('## A\n\nalpha ^id')
    expect(selectFragment(body, 'Z')).toBeUndefined()
  })

  test("whitespace is Unicode's White_Space: U+0085 trims, U+FEFF does not", () => {
    expect(atxHeading('##\u0085x')?.text).toBe('x')
    expect(atxHeading('##\uFEFFx')).toBeUndefined()
    expect(selectFragment('\uFEFF## A\n')).toBe('\uFEFF## A')
    expect(selectFragment('\u0085## A\u0085')).toBe('## A')
  })
})
