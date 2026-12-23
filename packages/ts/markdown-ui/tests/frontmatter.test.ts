import { describe, expect, test } from 'vitest'
import { splitMarkdownFrontmatter } from '../app/utils/frontmatter'

describe('splitMarkdownFrontmatter', () => {
  test('splits a leading block from the body', () => {
    expect(splitMarkdownFrontmatter('---\na: 1\nb: 2\n---\n# Title\n')).toEqual({
      frontmatter: 'a: 1\nb: 2',
      body: '# Title\n',
    })
  })

  test('keeps CRLF line ends in the body and reads the frontmatter with LF', () => {
    const raw = '---\r\ntitle: A\r\nb: 2\r\n---\r\n# A\r\n\r\nbody\r\n'
    const { frontmatter, body } = splitMarkdownFrontmatter(raw)
    expect(frontmatter).toBe('title: A\nb: 2')
    expect(body).toBe('# A\r\n\r\nbody\r\n')
    // The framing a writer must keep is exactly what precedes the body.
    expect(raw.slice(0, raw.length - body.length)).toBe('---\r\ntitle: A\r\nb: 2\r\n---\r\n')
  })

  test('an empty block has no frontmatter and leaves the body', () => {
    expect(splitMarkdownFrontmatter('---\n---\n# Title\n')).toEqual({
      frontmatter: '',
      body: '# Title\n',
    })
    expect(splitMarkdownFrontmatter('---\r\n---\r\nbody')).toEqual({
      frontmatter: '',
      body: 'body',
    })
    expect(splitMarkdownFrontmatter('---\n---\n')).toEqual({ frontmatter: '', body: '' })
  })

  test('a body starting `---foo` is not frontmatter', () => {
    const raw = '---foo\nbar\n---\nbaz\n'
    expect(splitMarkdownFrontmatter(raw)).toEqual({ frontmatter: '', body: raw })
  })

  test('a closing fence needs its own line; a `---foo` line does not close', () => {
    const unclosed = '---\nkey: a---\n# Title\n'
    expect(splitMarkdownFrontmatter(unclosed)).toEqual({ frontmatter: '', body: unclosed })
    expect(splitMarkdownFrontmatter('---\na: 1\n---foo\n---\nbody')).toEqual({
      frontmatter: 'a: 1\n---foo',
      body: 'body',
    })
  })

  test('a note with no block, or a later rule, is all body', () => {
    const raw = '# Head\n\n---\nx\n---\n'
    expect(splitMarkdownFrontmatter(raw)).toEqual({ frontmatter: '', body: raw })
  })

  test('a block closed at the end of the file has an empty body', () => {
    expect(splitMarkdownFrontmatter('---\na: 1\n---')).toEqual({ frontmatter: 'a: 1', body: '' })
  })

  test('a BOM is framing, in neither part', () => {
    expect(splitMarkdownFrontmatter('﻿---\na: 1\n----\n---\nbody')).toEqual({
      frontmatter: 'a: 1\n----',
      body: 'body',
    })
  })
})
