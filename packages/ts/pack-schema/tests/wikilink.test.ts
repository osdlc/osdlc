import { describe, expect, it } from 'vitest'
import {
  PROJECT_SOURCE,
  parseWikilink,
  refId,
  refPattern,
  refTarget,
  refValue,
  wikilink,
} from '../src/index.ts'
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

describe('a cross-project ref', () => {
  const crossProject = { crossProject: true }

  it('admits a project before the id, only when asked', () => {
    expect(refPattern(ir, ['base.note'], 'id', crossProject)).toBe(
      `^(?:${PROJECT_SOURCE}:)?N-[0-9A-Z]{4}$`,
    )
    expect(refPattern(ir, both, 'wikilink', crossProject)).toBe(
      `^\\[\\[(?:${PROJECT_SOURCE}:)?(?:pkg:[a-z][a-z0-9-]*|N-[0-9A-Z]{4})(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?\\]\\]$`,
    )
    expect(refPattern(ir, both, 'wikilink', { crossProject: false })).toBe(
      refPattern(ir, both, 'wikilink'),
    )
  })

  it('reads the project and the id a stored ref names', () => {
    const read = (value: string, links: 'id' | 'wikilink' = 'wikilink') =>
      refTarget(ir, both, value, links, crossProject)
    expect(read('[[dev:N-0001-a-slug]]')).toEqual({ project: 'dev', id: 'N-0001' })
    expect(read('[[N-0001]]')).toEqual({ id: 'N-0001' })
    expect(read('dev:N-0001', 'id')).toEqual({ project: 'dev', id: 'N-0001' })
    // A project is named as its folder or remote is, spaces and dots included.
    expect(read('[[Field Notes.app:N-0001]]')).toEqual({ project: 'Field Notes.app', id: 'N-0001' })
    // An id that holds a `:` is still an id; only what comes before it is the project.
    expect(read('[[pkg:core]]')).toEqual({ id: 'pkg:core' })
    expect(read('[[dev:pkg:core]]')).toEqual({ project: 'dev', id: 'pkg:core' })
    // The id is checked against the target kinds, with a project or without.
    expect(read('[[dev:team-core]]')).toBeUndefined()
    expect(read('[[:N-0001]]')).toBeUndefined()
    expect(refId(ir, both, '[[dev:N-0001]]', 'wikilink', crossProject)).toBe('N-0001')
    // Without the option, a project is no part of a ref.
    expect(refTarget(ir, both, '[[dev:N-0001]]', 'wikilink')).toBeUndefined()
    expect(refId(ir, both, '[[dev:N-0001]]', 'wikilink')).toBeUndefined()
  })

  it('writes a ref with its project, when it names one', () => {
    expect(refValue({ id: 'N-0001' }, 'wikilink')).toBe('[[N-0001]]')
    expect(refValue({ id: 'N-0001', project: 'dev' }, 'wikilink')).toBe('[[dev:N-0001]]')
    expect(refValue({ id: 'N-0001', project: 'dev' }, 'id')).toBe('dev:N-0001')
    const value = refValue({ id: 'N-0001', project: 'dev' }, 'wikilink')
    expect(refTarget(ir, both, value, 'wikilink', crossProject)).toEqual({
      id: 'N-0001',
      project: 'dev',
    })
  })
})
