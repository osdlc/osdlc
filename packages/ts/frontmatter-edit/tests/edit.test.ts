import { describe, expect, test } from 'vitest'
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
