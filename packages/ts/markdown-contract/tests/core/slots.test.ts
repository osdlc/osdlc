/**
 * Unit tests for the slot resolver the structure plane, the content plane and the typed model
 * share: which slot each section fills, and which block a leaf checks. The Rust crate's
 * `slots.rs` has the same cases.
 */
import { describe, expect, test } from 'vitest'

import { anyOrder, code, gap, list, maxWords, oneOf, optional, section } from '../../src/index.js'
import type { LeafSpec } from '../../src/index.js'
import {
  bindLeaves,
  bindSlots,
  extraBlocks,
  labelRest,
  pickBlock,
  selectKey,
  slotsOf,
} from '../../src/core/slots.js'
import { parse } from '../../src/core/projection.js'

describe('slotsOf', () => {
  test('section and oneOf slots in declared order, gaps left out, optional unwrapped', () => {
    const slots = slotsOf([
      optional(section('A')),
      gap(),
      oneOf(['B', 'Bee']),
      section('C', { repeatable: true, min: 1, max: 3 }),
    ])
    expect(
      slots.map(({ specIdx, names, optional, repeatable, min, max }) => ({
        specIdx,
        names,
        optional,
        repeatable,
        min,
        max,
      })),
    ).toEqual([
      { specIdx: 0, names: ['A'], optional: true, repeatable: false },
      { specIdx: 2, names: ['B', 'Bee'], optional: false, repeatable: false },
      { specIdx: 3, names: ['C'], optional: false, repeatable: true, min: 1, max: 3 },
    ])
  })
})

describe('slotsOf — anyOrder', () => {
  test('each member is a slot at the group index; optional() around the group makes all optional', () => {
    const slots = slotsOf([
      section('A'),
      anyOrder(['W1', optional(section('W2'))], { description: 'group' }),
      optional(anyOrder(['V'])),
    ])
    expect(
      slots.map(({ specIdx, names, optional, grouped, groupDescription }) => ({
        specIdx,
        names,
        optional,
        grouped,
        groupDescription,
      })),
    ).toEqual([
      { specIdx: 0, names: ['A'], optional: false, grouped: false, groupDescription: undefined },
      { specIdx: 1, names: ['W1'], optional: false, grouped: true, groupDescription: 'group' },
      { specIdx: 1, names: ['W2'], optional: true, grouped: true, groupDescription: 'group' },
      { specIdx: 2, names: ['V'], optional: true, grouped: true, groupDescription: undefined },
    ])
  })
})

describe('bindSlots', () => {
  test('a section fills the first slot that names it, once unless the slot is repeatable', () => {
    const slots = slotsOf([
      optional(section('A')),
      oneOf(['B', 'Bee']),
      section('C', { repeatable: true }),
      section('A'),
    ])
    const tree = parse('## A\n\n## B\n\n## Bee\n\n## C\n\n## C\n\n## X\n\n## A\n')
    expect(
      bindSlots(tree.root.sections, slots).map((b) => [b.node.name, b.slotIdx, b.fills]),
    ).toEqual([
      ['A', 0, true],
      ['B', 1, true],
      ['Bee', 1, false], // a second spelling of a filled alias set
      ['C', 2, true],
      ['C', 2, true], // a repeatable slot takes every occurrence
      ['X', null, false],
      ['A', 0, false], // the first slot that names it, already filled
    ])
  })
})

describe('pickBlock', () => {
  const tree = parse(
    '## S\n\nprose\n\n| a |\n| - |\n| 1 |\n^first\n\n| b |\n| - |\n| 2 |\n^second\n',
  )
  const node = tree.root.sections[0]!

  test("a single leaf checks the section's first block", () => {
    expect(pickBlock(node, undefined)?.kind).toBe('paragraph')
  })

  test('a named leaf checks the block whose anchor is its record key, or none', () => {
    const second = pickBlock(node, 'second')
    expect(second?.kind === 'table' && second.columns).toEqual(['b'])
    expect(pickBlock(node, 'missing')).toBeNull()
  })

  test('null for a section with no blocks', () => {
    expect(pickBlock(parse('## Empty\n').root.sections[0]!, undefined)).toBeNull()
  })

  test('a single leaf skips quotes, HTML, breaks and definitions to the first leaf-kind block', () => {
    const others = parse('## S\n\n<!-- c -->\n\n> q\n\n---\n\n[x]: http://x\n\n- item\n')
    expect(pickBlock(others.root.sections[0]!, undefined)?.kind).toBe('list')
    const only = parse('## S\n\n<!-- c -->\n\n> - item\n')
    expect(pickBlock(only.root.sections[0]!, undefined)).toBeNull()
  })
})

describe('selectKey', () => {
  test('trims, drops one trailing suffix, trims again and lower-cases', () => {
    expect(selectKey('  Sources READ :  ', ':')).toBe('sources read')
    expect(selectKey('None .', '.')).toBe('none')
    expect(selectKey('N/A..', '.')).toBe('n/a.')
    expect(selectKey(' : ', ':')).toBe('')
  })
})

describe('labelRest', () => {
  const rest = (text: string, label: string): string | null =>
    labelRest(text, selectKey(label, ':'))

  test('the label alone, with or without its colon, in any case, gives the empty rest', () => {
    for (const text of ['Sources read:', 'Sources read', '  sources READ :  ']) {
      expect(rest(text, 'Sources read'), text).toBe('')
    }
    expect(rest('Sources read:', 'Sources read:')).toBe('')
  })

  test('text after the label and its colon is the rest, trimmed', () => {
    expect(rest('Searches that returned nothing: None.', 'Searches that returned nothing')).toBe(
      'None.',
    )
    expect(rest('Note: see: below', 'Note: see')).toBe('below')
    expect(rest('Note: see: below', 'Note')).toBe('see: below')
    expect(rest('  NOTE : below', 'note')).toBe('below')
  })

  test('null for other text, and for a label that is empty once read', () => {
    expect(rest('Sources read more:', 'Sources read')).toBeNull()
    expect(rest('Sources', 'Sources read')).toBeNull()
    expect(rest('Sources read - a', 'Sources read')).toBeNull()
    expect(rest('', ':')).toBeNull()
    expect(rest(': x', '')).toBeNull()
  })
})

describe('bindLeaves', () => {
  const tree = parse(
    '## S\n\nIntro.\n\nSources read:\n\n<!-- c -->\n\n- a\n\nSearches: None.\n\nLast:\n',
  )
  const node = tree.root.sections[0]!
  const only = (leaf: LeafSpec) => bindLeaves(node, leaf).leaves[0]!

  test('a labelled leaf reads the next block of a leaf kind after its label paragraph', () => {
    const got = bindLeaves(node, { sources: list({ label: 'Sources read' }) }).leaves[0]!
    expect(got.key).toBe('sources')
    expect(got.block?.kind).toBe('list')
    expect(got.labelParagraph?.pos.line).toBe(5)
  })

  test('an answer on the label line is a paragraph of its own when the leaf takes it', () => {
    const got = only(list({ label: 'searches', orNone: true }))
    expect(got.block).toMatchObject({ kind: 'paragraph', text: 'None.', pos: { line: 11 } })
    expect(got.none).toBe(true)
    expect(node.blocks).not.toContain(got.block)
    expect(only(maxWords(3, { label: 'searches' })).block).toMatchObject({ text: 'None.' })
  })

  test('an answer the leaf does not take falls through to the next block', () => {
    const doc = parse('## S\n\nSources read: listed below.\n\n- a\n').root.sections[0]!
    const got = bindLeaves(doc, list({ label: 'Sources read', orNone: true })).leaves[0]!
    expect(got.block?.kind).toBe('list')
    expect(got.none).toBe(false)
    expect(got.labelParagraph?.pos.line).toBe(3)
  })

  test("another leaf's label paragraph ends the search", () => {
    const doc = parse('## S\n\nSummary:\n\nSources read:\n\n- a\n').root.sections[0]!
    const { leaves, read } = bindLeaves(doc, {
      summary: maxWords(5, { label: 'Summary' }),
      sources: list({ label: 'Sources read', minItems: 1 }),
    })
    expect(leaves[0]!.block).toBeNull()
    expect(leaves[0]!.labelParagraph?.pos.line).toBe(3)
    expect(leaves[1]!.block?.kind).toBe('list')
    expect([...read].map((b) => b.pos.line).sort()).toEqual([3, 5, 7])
  })

  test('no label paragraph, or nothing after it, is no block', () => {
    expect(bindLeaves(node, { x: list({ label: 'Missing' }) }).leaves[0]).toMatchObject({
      block: null,
      labelParagraph: null,
      none: false,
    })
    const last = only(code({ label: 'Last' }))
    expect(last.block).toBeNull()
    expect(last.labelParagraph?.text).toBe('Last:')
  })

  test('a leaf without a label reads pickBlock, and no content reads nothing', () => {
    expect(only(list({})).block).toBe(pickBlock(node, undefined))
    expect(bindLeaves(node, undefined)).toEqual({ leaves: [], read: new Set() })
  })

  test('extraBlocks leaves out the label paragraphs and the blocks they select', () => {
    const leaves = bindLeaves(node, {
      sources: list({ label: 'Sources read' }),
      searches: list({ label: 'Searches', orNone: true }),
    })
    expect(extraBlocks(node, leaves).map((b) => b.pos.line)).toEqual([3, 13])
    expect(extraBlocks(node, bindLeaves(node, undefined)).map((b) => b.pos.line)).toEqual([
      3, 5, 9, 11, 13,
    ])
  })
})
