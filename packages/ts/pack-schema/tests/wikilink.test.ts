import { describe, expect, it } from 'vitest'
import { parseWikilink, refId, refPattern, wikilink } from '../src/index.ts'
import { fixtureIr } from './helpers.ts'

const ir = fixtureIr()
const both = ['base.package', 'base.note']

describe('the wikilink binding', () => {
  it('builds a ref pattern from target id patterns, with (?: or capture groups', () => {
    expect(refPattern(ir, ['base.note'], 'id')).toBe('^N-[0-9A-Z]{4}$')
    expect(refPattern(ir, both, 'wikilink')).toBe(
      '^\\[\\[(?:pkg:[a-z][a-z0-9-]*|N-[0-9A-Z]{4})(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?\\]\\]$',
    )
    expect(refPattern(ir, both, 'wikilink', { capture: true })).toBe(
      '^\\[\\[(pkg:[a-z][a-z0-9-]*|N-[0-9A-Z]{4})(-[a-z0-9]+(?:-[a-z0-9]+)*)?\\]\\]$',
    )
    expect(refPattern(ir, ['*'], 'wikilink')).toBe(
      '^\\[\\[[^\\s\\[\\]|]+(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?\\]\\]$',
    )
  })

  it('reads the id a stored ref names', () => {
    expect(refId(ir, both, '[[N-0001-a-slug]]', 'wikilink')).toBe('N-0001')
    expect(refId(ir, both, '[[pkg:core]]', 'wikilink')).toBe('pkg:core')
    expect(refId(ir, both, 'N-0001', 'id')).toBe('N-0001')
    expect(refId(ir, both, '[[team-core]]', 'wikilink')).toBeUndefined()
    expect(refId(ir, both, 'N-0001', 'wikilink')).toBeUndefined()
  })

  it('parses and writes a wikilink', () => {
    expect(parseWikilink('[[S-0001-use-the-seam]]')).toBe('S-0001-use-the-seam')
    expect(parseWikilink('S-0001')).toBeUndefined()
    expect(wikilink('S-0001')).toBe('[[S-0001]]')
  })
})
