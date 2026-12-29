/**
 * The exported syntax-tree and link-target helpers, called directly: the
 * outermost block at a position, and how a wikilink target is read, split and
 * resolved.
 */

import assert from 'node:assert/strict'
import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { describe, expect, test } from 'vitest'
import type { LinkResolution } from '../src/index.ts'
import { blockAt, resolveTarget, splitTarget, wikilinkTarget } from '../src/index.ts'
import { makeState } from './helpers.ts'

describe('blockAt', () => {
  const doc = '# Title\n\nSome *em* text.\n\n> quoted\n>\n> - item\n\n- one\n  - two\n'
  const state = makeState(doc)

  /** The block at the start of `text`, as its node name and source. */
  function blockOf(text: string): [name: string, source: string] | null {
    const pos = doc.indexOf(text)
    assert.ok(pos >= 0, `${text} is not in the document`)
    const block = blockAt(state, pos)
    return block && [block.name, state.sliceDoc(block.from, block.to)]
  }

  test('returns the direct child of Document, whatever inline node is at the position', () => {
    expect(blockOf('# Title')).toEqual(['ATXHeading1', '# Title'])
    expect(blockOf('Title')).toEqual(['ATXHeading1', '# Title'])
    expect(blockOf('em*')).toEqual(['Paragraph', 'Some *em* text.'])
    expect(blockAt(state, doc.indexOf('em*'))?.parent?.name).toBe('Document')
  })

  test('returns the outermost block when blocks are nested', () => {
    expect(blockOf('item')).toEqual(['Blockquote', '> quoted\n>\n> - item'])
    expect(blockOf('two')).toEqual(['BulletList', '- one\n  - two'])
  })

  test('finds a block at its end as well as at its start', () => {
    const blocks = ['# Title', 'Some *em* text.', '> quoted\n>\n> - item', '- one\n  - two']
    for (const source of blocks) {
      const from = doc.indexOf(source)
      for (const pos of [from, from + source.length]) {
        const block = blockAt(state, pos)
        expect(block && state.sliceDoc(block.from, block.to)).toBe(source)
      }
    }
    // Blocks with no blank line between them: each line end is its own block's.
    const tight = makeState('# A\ntext')
    expect(blockAt(tight, 3)?.name).toBe('ATXHeading1')
    expect(blockAt(tight, 4)?.name).toBe('Paragraph')
    expect(blockAt(tight, 8)?.name).toBe('Paragraph')
  })

  test('is null on a blank line between blocks and in an empty document', () => {
    expect(blockAt(state, doc.indexOf('\n\nSome') + 1)).toBeNull()
    expect(blockAt(makeState(''), 0)).toBeNull()
  })
})

describe('splitTarget', () => {
  // toStrictEqual, so an absent part has to be a missing key, not `undefined`.
  test('a target without a fragment is all base', () => {
    expect(splitTarget('Note')).toStrictEqual({ base: 'Note' })
    expect(splitTarget('dir/Note ')).toStrictEqual({ base: 'dir/Note' })
  })

  test('Note#Heading gives a heading', () => {
    expect(splitTarget('Note#Heading')).toStrictEqual({ base: 'Note', heading: 'Heading' })
    expect(splitTarget('Note #A heading')).toStrictEqual({ base: 'Note', heading: 'A heading' })
  })

  test('Note#^block gives a block id without its caret', () => {
    expect(splitTarget('Note#^block')).toStrictEqual({ base: 'Note', blockId: 'block' })
  })

  test('a bare fragment has an empty base', () => {
    expect(splitTarget('#Heading')).toStrictEqual({ base: '', heading: 'Heading' })
    expect(splitTarget('#^block')).toStrictEqual({ base: '', blockId: 'block' })
  })

  test('only the first # splits, so a heading path stays whole', () => {
    expect(splitTarget('Note#One#Two')).toStrictEqual({ base: 'Note', heading: 'One#Two' })
  })
})

describe('wikilinkTarget', () => {
  /** The first node named `name` in the document. */
  function find(state: EditorState, name: string): SyntaxNode {
    const found: SyntaxNode[] = []
    syntaxTree(state).iterate({
      enter: (ref) => {
        if (ref.name === name) found.push(ref.node)
      },
    })
    const [first] = found
    assert.ok(first, `no ${name} node`)
    return first
  }

  function targetOf(doc: string, name = 'Wikilink'): string | null {
    const state = makeState(doc)
    return wikilinkTarget(state, find(state, name))
  }

  test('reads the target of a wikilink and of an embed', () => {
    expect(targetOf('see [[Alpha]] now')).toBe('Alpha')
    expect(targetOf('see ![[img.png]] now', 'Embed')).toBe('img.png')
  })

  test('leaves the alias out and keeps the fragment', () => {
    expect(targetOf('[[Alpha#Intro|the intro]]')).toBe('Alpha#Intro')
    expect(targetOf('![[Alpha#^block|300]]', 'Embed')).toBe('Alpha#^block')
  })

  test('is null for a link with an alias but no target', () => {
    expect(targetOf('[[|alias]]')).toBeNull()
  })
})

describe('resolveTarget', () => {
  /** Options whose resolver answers `resolution` and records what it was asked. */
  function optionsWith(resolution: LinkResolution, notePath?: string) {
    const calls: [target: string, from: string | undefined][] = []
    return {
      calls,
      options: {
        provider: {
          resolveLink(target: string, from?: string) {
            calls.push([target, from])
            return resolution
          },
        },
        ...(notePath !== undefined ? { notePath } : {}),
      },
    }
  }

  const alpha: LinkResolution = { kind: 'note', path: 'notes/alpha.md', display: 'Alpha' }

  test('a target without a fragment gets the resolution as the provider gave it', () => {
    const { options, calls } = optionsWith(alpha, 'notes/here.md')
    expect(resolveTarget(options, 'Alpha')).toStrictEqual(alpha)
    expect(calls).toEqual([['Alpha', 'notes/here.md']])
  })

  test('the resolver sees no fragment, and the resolution gets it back', () => {
    const { options, calls } = optionsWith(alpha)
    expect(resolveTarget(options, 'Alpha#Intro')).toStrictEqual({ ...alpha, heading: 'Intro' })
    expect(resolveTarget(options, 'Alpha#^b1')).toStrictEqual({ ...alpha, blockId: 'b1' })
    expect(calls).toEqual([
      ['Alpha', undefined],
      ['Alpha', undefined],
    ])
  })

  test("the link's fragment wins over one the resolver supplied", () => {
    const { options } = optionsWith({ ...alpha, heading: 'Theirs', blockId: 'theirs' })
    expect(resolveTarget(options, 'Alpha#Ours').heading).toBe('Ours')
    expect(resolveTarget(options, 'Alpha#^ours').blockId).toBe('ours')
  })

  test("what the resolver supplied stays where the link's fragment does not name it", () => {
    const { options } = optionsWith({ ...alpha, heading: 'Theirs', blockId: 'theirs' })
    expect(resolveTarget(options, 'Alpha#^ours').heading).toBe('Theirs')
    expect(resolveTarget(options, 'Alpha#Ours').blockId).toBe('theirs')
  })

  test('a fragment the resolver supplied is kept when the link has none', () => {
    const { options } = optionsWith({ ...alpha, heading: 'Theirs' })
    expect(resolveTarget(options, 'Alpha')).toStrictEqual({ ...alpha, heading: 'Theirs' })
  })

  test('a missing note stays missing and keeps its fragment', () => {
    const { options } = optionsWith({ kind: 'missing', display: 'Gone' })
    expect(resolveTarget(options, 'Gone#Intro')).toStrictEqual({
      kind: 'missing',
      display: 'Gone',
      heading: 'Intro',
    })
  })

  test('a bare fragment is the current note, without asking the resolver', () => {
    const { options, calls } = optionsWith(alpha, 'notes/here.md')
    expect(resolveTarget(options, '#Intro')).toStrictEqual({
      kind: 'note',
      path: 'notes/here.md',
      display: 'Intro',
      heading: 'Intro',
    })
    expect(resolveTarget(options, '#^b1')).toStrictEqual({
      kind: 'note',
      path: 'notes/here.md',
      display: '^b1',
      blockId: 'b1',
    })
    expect(calls).toEqual([])
  })

  test('a bare fragment has no path when the host names no current note', () => {
    expect(resolveTarget(optionsWith(alpha).options, '#Intro')).toStrictEqual({
      kind: 'note',
      display: 'Intro',
      heading: 'Intro',
    })
  })

  test('without options every target is missing', () => {
    expect(resolveTarget(null, 'Alpha#Intro')).toStrictEqual({
      kind: 'missing',
      display: 'Alpha#Intro',
    })
  })
})
