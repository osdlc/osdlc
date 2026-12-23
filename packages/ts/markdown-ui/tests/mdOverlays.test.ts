/**
 * Anchor-driven visibility rules for the overlay chrome, over headless
 * `EditorState` + `anchorContext` — exactly the predicates the components'
 * `v-if`s consult (each component additionally requires a screen rect, which
 * only a browser can measure).
 */

import { describe, expect, test } from 'vitest'
import { EditorSelection, EditorState } from '@codemirror/state'
import {
  anchorContext,
  markdownEditorExtensions,
  type AnchorContext,
  type LinkResolution,
} from '@osdlc/markdown-editor'
import { mdBubbleVisible, mdLinkPopoverVisible, mdTableMenuVisible } from '../app/utils/mdOverlays'

/** Minimal vault seam; nothing here resolves. */
const provider = {
  searchNotes: async () => [],
  searchTags: async () => [],
  resolveLink: (target: string): LinkResolution => ({ kind: 'missing', display: target }),
  assetUrl: () => null,
}

function contextAt(
  doc: string,
  selection: number | { anchor: number; head: number },
): AnchorContext {
  return anchorContext(
    EditorState.create({
      doc,
      selection:
        typeof selection === 'number'
          ? EditorSelection.cursor(selection)
          : EditorSelection.single(selection.anchor, selection.head),
      extensions: markdownEditorExtensions({ provider }),
    }),
  )
}

describe('mdBubbleVisible', () => {
  test('non-empty selection outside code, live mode: visible', () => {
    expect(mdBubbleVisible(contextAt('some plain words', { anchor: 5, head: 10 }), 'live')).toBe(
      true,
    )
  })

  test('empty selection: hidden', () => {
    expect(mdBubbleVisible(contextAt('some plain words', 5), 'live')).toBe(false)
  })

  test('selection inside a code fence: hidden', () => {
    const doc = '```js\nconst x = 1\n```\n'
    const from = doc.indexOf('const')
    expect(mdBubbleVisible(contextAt(doc, { anchor: from, head: from + 5 }), 'live')).toBe(false)
  })

  test('selection inside inline code: hidden', () => {
    const doc = 'a `code span` b'
    expect(mdBubbleVisible(contextAt(doc, { anchor: 3, head: 7 }), 'live')).toBe(false)
  })

  test('source mode: hidden even over a valid selection', () => {
    expect(mdBubbleVisible(contextAt('some plain words', { anchor: 5, head: 10 }), 'source')).toBe(
      false,
    )
  })

  test('null anchors (no view): hidden', () => {
    expect(mdBubbleVisible(null, 'live')).toBe(false)
  })
})

describe('mdLinkPopoverVisible', () => {
  test('cursor in a wikilink: visible, anchors carry target and alias', () => {
    const doc = 'go to [[Alpha|Al]] now'
    const context = contextAt(doc, doc.indexOf('Alpha') + 2)
    expect(mdLinkPopoverVisible(context)).toBe(true)
    expect(context.link).toMatchObject({ kind: 'wikilink', target: 'Alpha', alias: 'Al' })
  })

  test('cursor in a markdown link: visible', () => {
    const doc = 'see [docs](https://x.io) here'
    const context = contextAt(doc, doc.indexOf('docs'))
    expect(mdLinkPopoverVisible(context)).toBe(true)
    expect(context.link?.kind).toBe('markdown')
  })

  test('no link at the cursor: hidden', () => {
    expect(mdLinkPopoverVisible(contextAt('go to [[Alpha]] now', 2))).toBe(false)
    expect(mdLinkPopoverVisible(null)).toBe(false)
  })
})

describe('mdTableMenuVisible', () => {
  const TABLE = '| A | B |\n| - | - |\n| c | d |'

  test('cursor in a table cell: anchored', () => {
    const context = contextAt(TABLE, TABLE.indexOf('c'))
    expect(mdTableMenuVisible(context)).toBe(true)
    // Header is row 0; the delimiter line is no row, so 'c' sits in row 1.
    expect(context.table).toMatchObject({ row: 1, col: 0 })
  })

  test('cursor outside any table: hidden', () => {
    const doc = `text\n\n${TABLE}`
    expect(mdTableMenuVisible(contextAt(doc, 2))).toBe(false)
    expect(mdTableMenuVisible(null)).toBe(false)
  })
})
