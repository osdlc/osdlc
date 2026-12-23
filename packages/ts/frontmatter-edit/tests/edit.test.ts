import { describe, expect, test } from 'vitest'
import { parse } from 'yaml'

import { editFrontmatter, editYaml, FrontmatterEditError } from '../src/index.ts'

const NOTE = `---
type: note
id: N-AAAA
state: open/draft   # set by the tool
title: 'A title: with a colon'
related:
- '[[D-AAAA]]'
- '[[P-AAAA]]'
tags: [a, b]
---
# Body

Text.
`

describe('editFrontmatter', () => {
  test('a changed key rewrites its own line only', () => {
    expect(editFrontmatter(NOTE, { state: 'open/accepted' })).toBe(
      NOTE.replace('state: open/draft   # set by the tool', 'state: open/accepted'),
    )
  })
  test('a list keeps the block’s flush style', () => {
    const out = editFrontmatter(NOTE, { related: ['[[D-AAAA]]'] })
    expect(out).toContain("related:\n- '[[D-AAAA]]'\ntags: [a, b]\n")
    expect(out.replace(/related:[\s\S]*?tags/, '')).toBe(NOTE.replace(/related:[\s\S]*?tags/, ''))
  })
  test('a null removes the key and its lines', () => {
    expect(editFrontmatter(NOTE, { related: null })).toBe(
      NOTE.replace("related:\n- '[[D-AAAA]]'\n- '[[P-AAAA]]'\n", ''),
    )
  })
  test('a new key goes at the end of the block', () => {
    expect(editFrontmatter(NOTE, { genre: 'plan' })).toBe(
      NOTE.replace('tags: [a, b]\n', 'tags: [a, b]\ngenre: plan\n'),
    )
  })
  test('the last key, with no newline after it, still edits cleanly', () => {
    expect(editYaml('a: 1\nb: 2', { b: 3 })).toBe('a: 1\nb: 3')
    expect(editYaml('a: 1\nb: 2', { b: null })).toBe('a: 1')
    expect(editYaml('a: 1\r\nb: 2\r', { b: null })).toBe('a: 1\r')
  })
  test('CRLF stays CRLF', () => {
    const crlf = NOTE.replaceAll('\n', '\r\n')
    expect(editFrontmatter(crlf, { state: 'x', extra: ['p', 'q'] })).toBe(
      crlf
        .replace('state: open/draft   # set by the tool', 'state: x')
        .replace('tags: [a, b]\r\n', 'tags: [a, b]\r\nextra:\r\n- p\r\n- q\r\n'),
    )
  })
  test('indented lists stay indented', () => {
    expect(editYaml('tags:\n  - a\nx: 1\n', { tags: ['a', 'b'] })).toBe(
      'tags:\n  - a\n  - b\nx: 1\n',
    )
  })
  test('a note with no frontmatter gets a block', () => {
    expect(editFrontmatter('# Hi\n', { id: 'N-B' })).toBe('---\nid: N-B\n---\n# Hi\n')
    expect(editFrontmatter('# Hi\n', { id: null })).toBe('# Hi\n')
  })
  test('nothing to change returns the note unchanged', () => {
    expect(editFrontmatter(NOTE, {})).toBe(NOTE)
    expect(editFrontmatter(NOTE, { missing: null })).toBe(NOTE)
  })
})

describe('refusals', () => {
  test('YAML that does not parse throws an Unparseable error', () => {
    const fail = () => editYaml('a: [1\n', { a: 2 })
    expect(fail).toThrow(FrontmatterEditError)
    try {
      fail()
    } catch (err) {
      expect((err as FrontmatterEditError).code).toBe('Unparseable')
      expect((err as FrontmatterEditError).name).toBe('Unparseable')
    }
  })
  test('a duplicate key throws an Unparseable error', () => {
    expect(() => editYaml('a: 1\na: 2\n', { a: 3 })).toThrow(/does not parse/)
  })
  test('a block that is not a mapping throws a NotMapping error', () => {
    for (const text of ['- a\n- b\n', 'just text\n']) {
      try {
        editYaml(text, { a: 1 })
        expect.unreachable()
      } catch (err) {
        expect(err).toBeInstanceOf(FrontmatterEditError)
        expect((err as FrontmatterEditError).code).toBe('NotMapping')
      }
    }
  })
  test('editFrontmatter passes the refusal through', () => {
    expect(() => editFrontmatter('---\n- a\n---\nBody\n', { a: 1 })).toThrow(FrontmatterEditError)
  })
})

describe('details', () => {
  test('a removed key leaves the comment lines above it', () => {
    expect(editYaml('# about a\na: 1\n# about b\nb: 2\n', { b: null })).toBe(
      '# about a\na: 1\n# about b\n',
    )
  })
  test('a BOM before the fence is kept', () => {
    expect(editFrontmatter('﻿---\na: 1\n---\nBody\n', { a: 2 })).toBe('﻿---\na: 2\n---\nBody\n')
  })
  test('an empty block gets the new key', () => {
    expect(editYaml('', { a: 1 })).toBe('a: 1')
  })
  test('a null for a missing key does nothing, and undefined skips a key', () => {
    expect(editYaml('a: 1\n', { b: null, a: undefined })).toBe('a: 1\n')
  })
  test('a single-quoted block quotes a new value with single quotes', () => {
    expect(editYaml("a: 'x'\n", { b: 'y: z' })).toBe("a: 'x'\nb: 'y: z'")
  })
  test('a multi-line value is replaced with all its lines', () => {
    expect(editYaml('a: |\n  one\n  two\nb: 1\n', { a: 'x' })).toBe('a: x\nb: 1\n')
  })
})

test('a byte-order mark stays at the start when a block is added', () => {
  expect(editFrontmatter('﻿body\n', { title: 'b' })).toBe('﻿---\ntitle: b\n---\nbody\n')
})

test('removing every key leaves an empty block with no blank line', () => {
  expect(editFrontmatter('---\na: 1\n---\nb\n', { a: null })).toBe('---\n---\nb\n')
  expect(editFrontmatter('---\r\na: 1\r\n---\r\nb\r\n', { a: null })).toBe('---\r\n---\r\nb\r\n')
})

describe('the lines around an edit', () => {
  test('the last two keys can change together', () => {
    expect(editYaml('a: 1\nb: 2', { a: 9, b: null })).toBe('a: 9')
    expect(editYaml('a: 1\nb: 2\nc: 3', { b: null, c: null })).toBe('a: 1')
    expect(editFrontmatter('---\na: 1\nb: 2\nc: 3\n---\nx\n', { b: null, c: null })).toBe(
      '---\na: 1\n---\nx\n',
    )
    expect(editYaml('a: 1\r\nb: 2\r', { a: 9, b: null })).toBe('a: 9\r')
  })
  test('a comment below a value whose last item is empty stays', () => {
    const items = ['  k:', '  k: # c', '  -', '- x\n-', '- k:', '  ? k', '  k: &x', '  k: !!str']
    items.push('  k:\n    j: 1\n    # deep\n  # mid', '  k:\n    # deep')
    for (const item of items)
      for (const below of ['# about b\n', '\n# x\n\n  # y\n\n# about b\n\n']) {
        const text = `a:\n${item}\n${below}b: 2`
        expect(editYaml(text, { a: null })).toBe(`${below}b: 2`)
        expect(editYaml(text, { a: 1 })).toBe(`a: 1\n${below}b: 2`)
        const crlf = `${text.replaceAll('\n', '\r\n')}\r`
        expect(editYaml(crlf, { a: null })).toBe(
          `${below}b: 2\n`.replaceAll('\n', '\r\n').slice(0, -1),
        )
      }
    expect(editFrontmatter('---\na:\n  k:\n# todo\n---\n', { a: null })).toBe('---\n# todo\n---\n')
  })
  test('a line of a text that starts with # is not a comment', () => {
    expect(editYaml('a: |\n  x\n  # y\nb: 2', { a: 1 })).toBe('a: 1\nb: 2')
    expect(editYaml('  a: |\n   # x\n  # about b\n  b: 2', { a: 1 })).toBe(
      '  a: 1\n  # about b\n  b: 2',
    )
  })
  test('an empty nested key does not reach the next key of an indented block', () => {
    expect(editYaml('  a:\n    ? k\n  b: 2', { a: 3 })).toBe('  a: 3\n  b: 2')
  })
  test('a comment in the column of indented keys stays', () => {
    expect(editYaml('  a:\n    k:\n  # c', { a: 1 })).toBe('  a: 1\n  # c')
  })
  test('changes apply in any order', () => {
    expect(editYaml('a: 1\nb: 2\nc: 3', { c: 7, a: 'a longer value', b: null })).toBe(
      'a: a longer value\nc: 7',
    )
  })
  test('a new key keeps the blank line above a removed last key', () => {
    expect(editYaml('a: 1\n\nb: |+\n  x\n\n', { b: null, c: 3 })).toBe('a: 1\n\nc: 3')
    expect(editYaml('a: 1\n\nb: 2', { b: null, c: 3 })).toBe('a: 1\n\nc: 3')
    expect(editYaml('a: 1\r\n\r\nb: 2\r', { b: null, c: 3 })).toBe('a: 1\r\n\r\nc: 3\r')
  })
  test('a new key takes the place of a blank last line, but not of one in a value', () => {
    expect(editFrontmatter('---\na: 1\n\n---\n', { b: 2 })).toBe('---\na: 1\nb: 2\n---\n')
    expect(editFrontmatter('---\r\na: 1\r\n\r\n---\r\n', { b: 2 })).toBe(
      '---\r\na: 1\r\nb: 2\r\n---\r\n',
    )
    expect(editYaml('a: |+\n  x\n\n', { b: 'p\nq' })).toBe('a: |+\n  x\n\n\nb: |-\n  p\n  q')
    expect(editFrontmatter('---\na: |+\n  x\n\n---\n', { b: 2 })).toBe(
      '---\na: |+\n  x\n\nb: 2\n---\n',
    )
  })
  test('a note with a blank block and nothing to change stays as it is', () => {
    for (const note of ['---\n\n---\nx\n', '---\r\n\r\n---\r\nx\r\n', '---\n---\nx\n']) {
      expect(editFrontmatter(note, {})).toBe(note)
      expect(editFrontmatter(note, { a: null, b: undefined })).toBe(note)
    }
  })
  test('two keys on one line change together, and the lines below stay', () => {
    const text = '{a: 1, b: 2}\n# a comment'
    expect(editYaml(text, { a: null, b: null })).toBe('# a comment')
    expect(editYaml(text, { a: null, b: 'x' })).toBe('b: x\n# a comment')
    expect(editYaml(text, { b: 4, a: 3 })).toBe('a: 3\nb: 4\n# a comment')
  })
  test('a flow mapping with a # line in a quoted text goes whole', () => {
    expect(editYaml('{a: "x\n#y"}', { a: 2 })).toBe('a: 2')
    expect(editYaml('{a: "x\n#y", b: 1}\n# z', { a: 't', b: null })).toBe('a: t\n# z')
  })
  test('the text of an emptied CRLF block still ends in its carriage return', () => {
    expect(editYaml('a: 1\r', { a: null })).toBe('\r')
  })
  test('a tag or an anchor of the block stays when every key goes', () => {
    expect(editYaml('!!map\na: 1', { a: null })).toBe('!!map')
    expect(editYaml('&m\na: 1', { a: null })).toBe('&m')
  })
  test('a new key after a line that ends in \\n keeps that line ending', () => {
    expect(editYaml('a: 1\r\nb: 2', { c: 3 })).toBe('a: 1\r\nb: 2\nc: 3')
  })
  test('each changed line keeps its own line ending', () => {
    expect(editYaml('a: 1\nb: 2\r\nc: 3', { a: 7, b: 8, c: 9 })).toBe('a: 7\nb: 8\r\nc: 9')
  })
  test('a byte-order mark at the start of the YAML text is kept', () => {
    expect(editYaml('\uFEFFa: 1\nb: 2', { a: 3 })).toBe('\uFEFFa: 3\nb: 2')
    expect(editYaml('\uFEFFa: 1', { a: null })).toBe('\uFEFF')
  })
})

describe('a new block in a CRLF note', () => {
  const yaml = 'a: 1\r\nb:\r\n  - x\r\n  - |-\r\n    p\r\n    q\r\n'
  const changes = { a: 1, b: ['x', 'p\nq'] }
  test('has CRLF on every line', () => {
    expect(editFrontmatter('x\r\n', changes)).toBe(`---\r\n${yaml}---\r\nx\r\n`)
    expect(editFrontmatter('\uFEFFx\r\n', changes)).toBe(`\uFEFF---\r\n${yaml}---\r\nx\r\n`)
  })
  test('has the line ending of the fence when the body has another', () => {
    expect(editFrontmatter('---\n---\nx\r\n', { a: 1 })).toBe('---\na: 1\n---\nx\r\n')
  })
  test('has CRLF on every line when the block was empty', () => {
    expect(editFrontmatter('---\r\n---\r\nx\r\n', changes)).toBe(`---\r\n${yaml}---\r\nx\r\n`)
    expect(editFrontmatter('---\r\n\r\n---\r\nx\r\n', changes)).toBe(`---\r\n${yaml}---\r\nx\r\n`)
  })
})

describe('a block with every key indented', () => {
  test('a changed or new key has the same indent', () => {
    expect(editYaml('  a: 1\n  b: 2\n', { a: 3 })).toBe('  a: 3\n  b: 2\n')
    expect(editYaml('  a: 1\n  b: 2', { b: null, c: { d: 'x\n\ny' } })).toBe(
      '  a: 1\n  c:\n    d: |-\n      x\n\n      y',
    )
  })
  test('a flush list stays flush', () => {
    expect(editYaml('  a:\n  - 1\n', { a: [2, 3] })).toBe('  a:\n  - 2\n  - 3\n')
  })
  test('an indented comment alone gives no indent', () => {
    expect(editYaml('  # none yet', { a: 1 })).toBe('  # none yet\na: 1')
  })
  test('a line separator in a string starts no new line', () => {
    expect(editYaml('  a: 1', { a: 'x\u2028y' })).toBe('  a: x\u2028y')
  })
})

describe('the style of a new value', () => {
  test('a text of only spaces and line breaks reads back the same', () => {
    for (const text of [' \n', ' \t\n', '\n  \n', ' ', '\n', '\n\n', '']) {
      const out = editYaml('a: 1\nb: 2', { a: text, b: [text, { c: text }] })
      expect(parse(`${out}\n`)).toEqual({ a: text, b: [text, { c: text }] })
    }
  })
  test('a text of only spaces has the quote style of the block', () => {
    expect(editYaml("a: 'x'", { b: ' ' })).toBe("a: 'x'\nb: ' '")
  })
  test('a long quoted text with a line of one space reads back the same', () => {
    const text = `${'long '.repeat(10)}\n \nend`
    const texts = [' \n'.repeat(20), `${text}\n `, text]
    for (const a of texts) {
      const out = editYaml('a:\n  k: 1\n  # note\nb: 1', { a })
      expect(out.split('\n').slice(1)).toEqual(['  # note', 'b: 1'])
      expect(parse(`${out}\n`)).toEqual({ a, b: 1 })
    }
  })
  test('a list with each dash alone on its line is flush too', () => {
    expect(editYaml('a:\n-\n  x: 1\n', { b: [1] })).toBe('a:\n-\n  x: 1\nb:\n- 1')
    expect(editYaml('a:\r\n-\r\n  x: 1\r', { b: [1] })).toBe('a:\r\n-\r\n  x: 1\r\nb:\r\n- 1\r')
  })
  test('quotes in a flow list count', () => {
    expect(editYaml("a: ['x', 'y']", { b: 'y: z' })).toBe("a: ['x', 'y']\nb: 'y: z'")
    expect(editYaml('a: \'x\'\nb: ["y"]', { c: 'y: z' })).toBe('a: \'x\'\nb: ["y"]\nc: "y: z"')
  })
  test('quotes inside a text or a comment do not count', () => {
    expect(editYaml('a: |\n  say: "x"\nb: \'y\' # not: "z"', { c: 'y: z' })).toBe(
      'a: |\n  say: "x"\nb: \'y\' # not: "z"\nc: \'y: z\'',
    )
  })
})

describe('a value that would take in the lines after it', () => {
  test('is quoted before an indented comment', () => {
    expect(editYaml('a:\n  k: 1\n  # note\nb: 1', { a: 'x\ny\n' })).toBe(
      'a: "x\\ny\\n"\n  # note\nb: 1',
    )
  })
  test('is quoted before a blank line when it ends in one', () => {
    expect(editYaml('a: 1\n\nb: 1', { a: 'x\n\n' })).toBe('a: "x\\n\\n"\n\nb: 1')
  })
  test('is quoted in the style of the block, with its line endings', () => {
    const out = editYaml("k: 'x'\r\na: 1\r\n  # note\r\nb: 1\r", { a: 'p\nq' })
    expect(out).toBe("k: 'x'\r\na: 'p\r\n\r\n  q'\r\n  # note\r\nb: 1\r")
    expect(parse(`${out}\n`)).toEqual({ k: 'x', a: 'p\nq', b: 1 })
  })
  test('is quoted while a new key goes after a blank line in a value', () => {
    expect(editYaml('a: 1\n  # note\nb: |+\n  x\n', { a: 'p\nq', c: 2 })).toBe(
      'a: "p\\nq"\n  # note\nb: |+\n  x\n\nc: 2',
    )
  })
  test('stays a block scalar where nothing is taken in', () => {
    expect(editYaml('a: 1\n\nb: 1', { a: 'x\ny\n' })).toBe('a: |\n  x\n  y\n\nb: 1')
  })
})

describe('an edit that would change another key', () => {
  const refused = (text: string, changes: Record<string, unknown>) => {
    try {
      editYaml(text, changes)
      expect.unreachable()
    } catch (err) {
      expect(err).toBeInstanceOf(FrontmatterEditError)
      expect((err as FrontmatterEditError).code).toBe('InvalidResult')
    }
  }
  test('is refused in a block that is one flow mapping', () => {
    refused('{a: 1, b: 2}', { a: 3 })
    refused('{a: 1, b: 2}', { a: null })
    refused('{a: 1, b: 2}', { c: 3 })
    refused('{a: 1,\n b: 2}', { b: null })
    refused('{}', { a: 1 })
  })
  test('is refused when another key uses an anchor in the changed one', () => {
    refused('a: &x 1\nb: *x', { a: 2 })
    refused('a:\n  - &x 1\nb: [*x]', { a: null })
    // `*x` would stand for the first `&x`.
    refused('a: &x 1\nb: &x 2\nc: *x', { b: 3 })
  })
  test('is refused when a new anchor would take the place of one in use', () => {
    const shared = { k: 1 }
    refused('a: &a1 7\nb: 1\nc: *a1', { b: [shared, shared] })
    expect(editYaml('a: &a1 7\nc: *a1', { b: [shared, shared] })).toBe(
      'a: &a1 7\nc: *a1\nb:\n  - &a1\n    k: 1\n  - *a1',
    )
  })
  test('is refused when the text above would take in what is left', () => {
    refused('a: |\n  x\nb: 1\n  # note\nc: 1', { b: null })
    refused('a: |+\n  x\nb: 1\n\nc: 1', { b: null })
  })
  test('is refused after a document end marker', () => {
    refused('a: 1\n...', { b: 1 })
  })
  test('is not refused for anchors, tags and keys it leaves as they were', () => {
    const text = 'a: &x !!str 1\nb: [*x, *none]\n1: {k: *x}\n? [q]\n: 2\nc: 3'
    expect(editYaml(text, { c: 4, d: 5 })).toBe(`${text.replace('c: 3', 'c: 4')}\nd: 5`)
  })
})
