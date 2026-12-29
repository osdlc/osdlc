/**
 * Anchor-context tests: pure `anchorContext` over headless states, plus
 * `readAnchors`/`anchorsListener` against a real EditorView under happy-dom
 * (which has no layout, so rect values are not asserted — the structural
 * context is).
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { describe, expect, test } = await import('vitest')
const { EditorState } = await import('@codemirror/state')
const { EditorView } = await import('@codemirror/view')
const { anchorContext, anchorsListener, readAnchors } = await import('../src/anchors.ts')
const { markdownEditorExtensions } = await import('../src/index.ts')
const { makeState, stubProvider } = await import('./helpers.ts')

type EditorAnchors = import('../src/anchors.ts').EditorAnchors

const TABLE = '| A | B |\n| - | - |\n| c | d |'

describe('anchorContext', () => {
  test('cursor: pos and 1-based line', () => {
    const context = anchorContext(makeState('# Hi\n\ntext', { selection: 7 }))
    expect(context.cursor).toEqual({ pos: 7, line: 3 })
  })

  test('selection: non-empty main selection is reported', () => {
    const context = anchorContext(makeState('bold text', { selection: { anchor: 0, head: 4 } }))
    expect(context.selection).toEqual({ from: 0, to: 4 })
  })

  test('selection: empty selection is null', () => {
    expect(anchorContext(makeState('bold text', { selection: 4 })).selection).toBeNull()
  })

  test('selection: head inside inline code is null', () => {
    const context = anchorContext(makeState('`code`', { selection: { anchor: 1, head: 4 } }))
    expect(context.selection).toBeNull()
  })

  test('selection: head inside a fenced code block is null', () => {
    const context = anchorContext(
      makeState('```\ncode\n```', { selection: { anchor: 4, head: 8 } }),
    )
    expect(context.selection).toBeNull()
  })

  test('link: wikilink with alias', () => {
    const context = anchorContext(makeState('[[Alpha|Al]]', { selection: 4 }))
    expect(context.link).toEqual({
      kind: 'wikilink',
      from: 0,
      to: 12,
      target: 'Alpha',
      alias: 'Al',
    })
  })

  test('link: wikilink without alias omits alias', () => {
    const context = anchorContext(makeState('[[Alpha]]', { selection: 4 }))
    expect(context.link).toEqual({ kind: 'wikilink', from: 0, to: 9, target: 'Alpha' })
  })

  test('link: embed', () => {
    const context = anchorContext(makeState('![[img.png]]', { selection: 5 }))
    expect(context.link).toEqual({ kind: 'embed', from: 0, to: 12, target: 'img.png' })
  })

  test('link: markdown link targets the URL child', () => {
    const context = anchorContext(makeState('[label](https://x.y)', { selection: 2 }))
    expect(context.link).toEqual({
      kind: 'markdown',
      from: 0,
      to: 20,
      target: 'https://x.y',
    })
  })

  test('link: markdown link with no URL has an empty target', () => {
    const context = anchorContext(makeState('[label]()', { selection: 2 }))
    expect(context.link).toEqual({ kind: 'markdown', from: 0, to: 9, target: '' })
  })

  test('link: cursor outside any link is null', () => {
    expect(anchorContext(makeState('plain text', { selection: 3 })).link).toBeNull()
  })

  test('table: header cell is row 0', () => {
    const context = anchorContext(makeState(TABLE, { selection: 6 }))
    expect(context.table).toEqual({
      from: 0,
      to: 29,
      row: 0,
      col: 1,
      cell: { from: 6, to: 7 },
    })
  })

  test('table: body cell counts from the header', () => {
    const context = anchorContext(makeState(TABLE, { selection: 22 }))
    expect(context.table).toEqual({
      from: 0,
      to: 29,
      row: 1,
      col: 0,
      cell: { from: 22, to: 23 },
    })
  })

  test('table: a cursor on a pipe snaps to the nearest cell', () => {
    // Pos 4 is the `|` between header cells A (2-3) and B (6-7).
    const context = anchorContext(makeState(TABLE, { selection: 4 }))
    expect(context.table).toEqual({
      from: 0,
      to: 29,
      row: 0,
      col: 0,
      cell: { from: 2, to: 3 },
    })
  })

  test('table: last body cell', () => {
    // Pos 26 is `d` on the second body column.
    const context = anchorContext(makeState(TABLE, { selection: 26 }))
    expect(context.table).toEqual({
      from: 0,
      to: 29,
      row: 1,
      col: 1,
      cell: { from: 26, to: 27 },
    })
  })

  test('table: null outside tables', () => {
    expect(anchorContext(makeState('no table here', { selection: 3 })).table).toBeNull()
  })

  test('block: paragraph', () => {
    const context = anchorContext(makeState('some text', { selection: 3 }))
    expect(context.block).toEqual({ from: 0, to: 9, name: 'Paragraph' })
  })

  test('block: heading', () => {
    const context = anchorContext(makeState('# Title\n\nbody', { selection: 3 }))
    expect(context.block).toEqual({ from: 0, to: 7, name: 'ATXHeading1' })
  })

  test('block: blockquote is the outermost node', () => {
    const context = anchorContext(makeState('> quoted', { selection: 4 }))
    expect(context.block).toEqual({ from: 0, to: 8, name: 'Blockquote' })
  })

  test('block: fenced code', () => {
    const context = anchorContext(makeState('```\ncode\n```', { selection: 6 }))
    expect(context.block).toEqual({ from: 0, to: 12, name: 'FencedCode' })
  })

  test('block: a cursor after the last character of the block', () => {
    const context = anchorContext(makeState('some text\n\nmore', { selection: 9 }))
    expect(context.block).toEqual({ from: 0, to: 9, name: 'Paragraph' })
  })

  test('block: null on a blank line', () => {
    expect(anchorContext(makeState('a\n\nb', { selection: 2 })).block).toBeNull()
  })
})

describe('readAnchors', () => {
  test('carries the state context plus a rect per anchor', () => {
    const state = makeState('[[Alpha]] in a paragraph', { selection: 4 })
    const view = new EditorView({ state, parent: document.body })
    try {
      const anchors = readAnchors(view)
      expect({ ...anchors, rects: undefined }).toEqual({
        ...anchorContext(state),
        rects: undefined,
      })
      // happy-dom has no layout; each rect is either null or a measured box.
      for (const rect of Object.values(anchors.rects)) {
        if (rect !== null) {
          expect(rect).toEqual({
            left: expect.any(Number),
            top: expect.any(Number),
            right: expect.any(Number),
            bottom: expect.any(Number),
          })
        }
      }
    } finally {
      view.destroy()
    }
  })
})

describe('anchorsListener', () => {
  test('fires on selection and doc changes with fresh anchors', () => {
    const seen: EditorAnchors[] = []
    const view = new EditorView({
      state: EditorState.create({
        doc: 'one two three',
        extensions: [
          markdownEditorExtensions({ provider: stubProvider() }),
          anchorsListener((anchors) => seen.push(anchors)),
        ],
      }),
      parent: document.body,
    })
    try {
      view.dispatch({ selection: { anchor: 4 } })
      expect(seen).toHaveLength(1)
      expect(seen[0]?.cursor).toEqual({ pos: 4, line: 1 })

      view.dispatch({ changes: { from: 0, insert: '# ' } })
      expect(seen).toHaveLength(2)
      expect(seen[1]?.block?.name).toBe('ATXHeading1')
    } finally {
      view.destroy()
    }
  })

  test('fires when parse progress reaches a cursor past the parsed prefix', async () => {
    // The initial parse stops at 3000 chars (Work.InitViewport), so a cursor
    // beyond that resolves against a tree that does not cover it yet.
    // Blank-line separated paragraphs give the block parser a place to stop.
    const filler = 'lorem ipsum dolor sit amet consectetur adipiscing elit\n\n'
    const prefix = filler.repeat(400)
    const doc = `${prefix}[[Some Note]]\n\n${filler.repeat(400)}`
    const seen: EditorAnchors[] = []
    // Resolves on the first emission that sees the wikilink; a listener that
    // never re-reads leaves it pending and the test fails on its timeout.
    let resolveLink: (link: EditorAnchors['link']) => void
    const linked = new Promise<EditorAnchors['link']>((resolve) => {
      resolveLink = resolve
    })
    const view = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [
          markdownEditorExtensions({ provider: stubProvider() }),
          anchorsListener((anchors) => {
            seen.push(anchors)
            if (anchors.link) resolveLink(anchors.link)
          }),
        ],
      }),
      parent: document.body,
    })
    try {
      view.dispatch({ selection: { anchor: prefix.length + 4 } })
      // Precondition: the tree has not reached the cursor, so the first
      // emission is blind.
      expect(seen.at(-1)?.link).toBeNull()

      expect(await linked).toEqual({
        kind: 'wikilink',
        from: prefix.length,
        to: prefix.length + 13,
        target: 'Some Note',
      })
    } finally {
      view.destroy()
    }
  }, 20_000)
})

describe('anchorContext edge cases', () => {
  test('link: an angle-bracket destination targets the path without its brackets', () => {
    const context = anchorContext(makeState('see [doc](<my file.md>) end', { selection: 6 }))
    expect(context.link).toEqual({ kind: 'markdown', from: 4, to: 23, target: 'my file.md' })
  })

  test('link: backslash escapes in the destination are unescaped', () => {
    const context = anchorContext(makeState('[a](x\\(y) end', { selection: 1 }))
    expect(context.link?.target).toBe('x(y')
  })

  test('table: a row of blank cells still anchors, with a cell between its pipes', () => {
    // The body row is `|  |  |`: Lezer emits no TableCell for a blank cell.
    const doc = '| A | B |\n| - | - |\n|  |  |'
    const context = anchorContext(makeState(doc, { selection: 21 }))
    expect(context.table).toEqual({
      from: 0,
      to: 27,
      row: 1,
      col: 0,
      cell: { from: 21, to: 23 },
    })
  })

  test('table: a blank cell to the left still counts toward the column', () => {
    const doc = '| a |   | c |\n| - | - | - |'
    const context = anchorContext(makeState(doc, { selection: 10 }))
    expect(context.table).toMatchObject({ row: 0, col: 2, cell: { from: 10, to: 11 } })
  })

  test('table: spaces after the closing pipe are no cell', () => {
    const doc = '| A | B |\n| - | - |\n| c | d |   \n\nx'
    const at = doc.indexOf('d |') + 5
    expect(anchorContext(makeState(doc, { selection: at })).table).toMatchObject({
      row: 1,
      col: 1,
      cell: { from: doc.indexOf('d |'), to: doc.indexOf('d |') + 1 },
    })
  })

  test('table: a row without outer pipes counts columns from its first cell', () => {
    const doc = '| A | B |\n| - | - |\na | b'
    const context = anchorContext(makeState(doc, { selection: 24 }))
    expect(context.table).toMatchObject({ row: 1, col: 1, cell: { from: 24, to: 25 } })
  })
})
