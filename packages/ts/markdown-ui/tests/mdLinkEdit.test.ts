/**
 * `MdLinkPopover`'s edit path through the REAL engine on a headless
 * EditorView (jsdom): the link is re-derived at the cursor at dispatch
 * time, the alias is always passed (a blank one collapses to the target),
 * embeds are excluded, and Remove leaves the display text.
 */

import { describe, expect, test } from 'vitest'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  anchorContext,
  markdownEditorExtensions,
  type LinkResolution,
} from '@osdlc/markdown-editor'
import {
  mdApplyLinkAtCursor,
  mdLinkAtCursor,
  mdMarkdownLinkLabel,
  mdRemoveLinkAtCursor,
} from '../app/utils/mdLinkEdit'

/** Minimal vault seam; nothing here resolves. */
const provider = {
  searchNotes: async () => [],
  searchTags: async () => [],
  resolveLink: (target: string): LinkResolution => ({ kind: 'missing', display: target }),
  assetUrl: () => null,
}

function makeView(doc: string, cursor: number, readOnly = false): EditorView {
  return new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(cursor),
      extensions: markdownEditorExtensions({ provider, readOnly }),
    }),
    parent: document.body,
  })
}

/** Run `fn` on a view whose cursor sits `offset` chars into `needle`, return the doc after. */
function edit(doc: string, needle: string, offset: number, fn: (view: EditorView) => void): string {
  const view = makeView(doc, doc.indexOf(needle) + offset)
  try {
    fn(view)
    return view.state.sliceDoc()
  } finally {
    view.destroy()
  }
}

describe('mdLinkAtCursor', () => {
  test('wikilink and markdown link ranges, by kind', () => {
    const doc = 'see [[Alpha|Al]] and [docs](https://x.io)'
    const wiki = makeView(doc, doc.indexOf('Alpha'))
    expect(mdLinkAtCursor(wiki.state)).toEqual({ kind: 'wikilink', from: 4, to: 16 })
    wiki.destroy()
    const md = makeView(doc, doc.indexOf('docs'))
    expect(mdLinkAtCursor(md.state)).toEqual({
      kind: 'markdown',
      from: doc.indexOf('[docs]'),
      to: doc.length,
    })
    md.destroy()
  })

  test('null outside a link and inside an embed', () => {
    const doc = 'text ![[img.png]] more'
    const outside = makeView(doc, 2)
    expect(mdLinkAtCursor(outside.state)).toBeNull()
    outside.destroy()
    const embed = makeView(doc, doc.indexOf('img'))
    expect(mdLinkAtCursor(embed.state)).toBeNull()
    embed.destroy()
  })
})

describe('mdApplyLinkAtCursor', () => {
  test('wikilink with an alias', () => {
    expect(
      edit('go [[Alpha|Al]] now', 'Alpha', 2, (view) =>
        mdApplyLinkAtCursor(view, { target: 'Beta', alias: 'Be' }),
      ),
    ).toBe('go [[Beta|Be]] now')
  })

  test('blank alias collapses to the target: [[Beta]], never the old markup as alias', () => {
    expect(
      edit('go [[Alpha|Al]] now', 'Alpha', 2, (view) =>
        mdApplyLinkAtCursor(view, { target: 'Beta', alias: '  ' }),
      ),
    ).toBe('go [[Beta]] now')
  })

  test('markdown link: alias is the label; blank label becomes the target', () => {
    expect(
      edit('see [docs](https://x.io) here', 'docs', 1, (view) =>
        mdApplyLinkAtCursor(view, { target: 'https://y.io', alias: 'Y' }),
      ),
    ).toBe('see [Y](https://y.io) here')
    expect(
      edit('see [docs](https://x.io) here', 'docs', 1, (view) =>
        mdApplyLinkAtCursor(view, { target: 'https://y.io', alias: '' }),
      ),
    ).toBe('see [https://y.io](https://y.io) here')
  })

  test('a markdown target with whitespace is wrapped in <…> so Lezer reads it whole', () => {
    const doc = 'see [docs](https://x.io) here'
    const view = makeView(doc, doc.indexOf('docs') + 1)
    expect(mdApplyLinkAtCursor(view, { target: 'my file.md', alias: '' })).toBe(true)
    expect(view.state.sliceDoc()).toBe('see [my file.md](<my file.md>) here')
    // The label fell back to the UNWRAPPED target, and the tree still sees one link.
    expect(mdLinkAtCursor(view.state)).toEqual({ kind: 'markdown', from: 4, to: 30 })
    // Re-applying the same target keeps one pair of brackets. Wikilinks: never wrapped.
    expect(mdApplyLinkAtCursor(view, { target: 'my file.md', alias: 'F' })).toBe(true)
    expect(view.state.sliceDoc()).toBe('see [F](<my file.md>) here')
    view.destroy()
    expect(
      edit('go [[Alpha]] now', 'Alpha', 2, (view) =>
        mdApplyLinkAtCursor(view, { target: 'My Note', alias: '' }),
      ),
    ).toBe('go [[My Note]] now')
  })

  test('re-applying after an apply edits the same link: the cursor is left inside it', () => {
    const doc = 'go [[Alpha]] now'
    const view = makeView(doc, doc.indexOf('Alpha'))
    expect(mdApplyLinkAtCursor(view, { target: 'Beta', alias: '' })).toBe(true)
    expect(view.state.selection.main.head).toBe(doc.indexOf('[[') + 1)
    expect(mdApplyLinkAtCursor(view, { target: 'Gamma', alias: 'G' })).toBe(true)
    expect(view.state.sliceDoc()).toBe('go [[Gamma|G]] now')
    view.destroy()
  })

  test('adjacent links: a second apply never retargets the neighbour', () => {
    const view = makeView('[[a]][[b]]', 1)
    expect(mdApplyLinkAtCursor(view, { target: 'x', alias: '' })).toBe(true)
    expect(view.state.sliceDoc()).toBe('[[x]][[b]]')
    expect(mdApplyLinkAtCursor(view, { target: 'y', alias: 'Y' })).toBe(true)
    expect(view.state.sliceDoc()).toBe('[[y|Y]][[b]]')
    view.destroy()
    const md = makeView('[a](u)[b](v)', 1)
    expect(mdApplyLinkAtCursor(md, { target: 'w', alias: 'A' })).toBe(true)
    expect(mdApplyLinkAtCursor(md, { target: 'z', alias: 'Z' })).toBe(true)
    expect(md.state.sliceDoc()).toBe('[Z](z)[b](v)')
    md.destroy()
  })

  test('a markdown link title survives the rewrite', () => {
    const doc = 'see [docs](https://x.io "The Title") end'
    expect(
      edit(doc, 'docs', 1, (view) =>
        mdApplyLinkAtCursor(view, { target: 'https://x.io', alias: 'docs' }),
      ),
    ).toBe(doc)
    expect(
      edit(doc, 'docs', 1, (view) =>
        mdApplyLinkAtCursor(view, { target: 'https://y.io', alias: 'Y' }),
      ),
    ).toBe('see [Y](https://y.io "The Title") end')
    // The title repeats `](` and the URL; the URL is the first one after `](`.
    expect(
      edit('[a](u "x](u y") z', 'a', 0, (view) =>
        mdApplyLinkAtCursor(view, { target: 'v', alias: 'L' }),
      ),
    ).toBe('[L](v "x](u y") z')
  })

  test('no-ops on a blank target, outside a link, and on an embed', () => {
    for (const [doc, needle, input] of [
      ['go [[Alpha]] now', 'Alpha', { target: ' ', alias: 'x' }],
      ['plain text', 'plain', { target: 'Beta', alias: '' }],
      ['an ![[img.png]] embed', 'img', { target: 'other.png', alias: '' }],
    ] as const) {
      const view = makeView(doc, doc.indexOf(needle) + 1)
      expect(mdApplyLinkAtCursor(view, input)).toBe(false)
      expect(view.state.sliceDoc()).toBe(doc)
      view.destroy()
    }
  })
})

describe('read-only documents', () => {
  test('apply and remove leave a read-only document untouched', () => {
    for (const fn of [
      (view: EditorView) => mdApplyLinkAtCursor(view, { target: 'b', alias: '' }),
      mdRemoveLinkAtCursor,
    ]) {
      const doc = 'see [[a]] here'
      const view = makeView(doc, doc.indexOf('a]]'), true)
      try {
        expect(fn(view)).toBe(false)
        expect(view.state.sliceDoc()).toBe(doc)
      } finally {
        view.destroy()
      }
    }
  })
})

describe('mdRemoveLinkAtCursor', () => {
  test('wikilink: alias, else target', () => {
    expect(edit('go [[Alpha|Al]] now', 'Alpha', 2, mdRemoveLinkAtCursor)).toBe('go Al now')
    expect(edit('go [[Alpha]] now', 'Alpha', 2, mdRemoveLinkAtCursor)).toBe('go Alpha now')
  })

  test('markdown link: the label', () => {
    expect(edit('see [docs](https://x.io) here', 'docs', 1, mdRemoveLinkAtCursor)).toBe(
      'see docs here',
    )
  })

  test('false and untouched on an embed or outside a link', () => {
    for (const [doc, needle] of [
      ['an ![[img.png]] embed', 'img'],
      ['plain text', 'plain'],
    ] as const) {
      const view = makeView(doc, doc.indexOf(needle) + 1)
      expect(mdRemoveLinkAtCursor(view)).toBe(false)
      expect(view.state.sliceDoc()).toBe(doc)
      view.destroy()
    }
  })
})

describe('markdown targets through the engine', () => {
  test('unbalanced parentheses are written so the link reads the target whole', () => {
    // A bare `a)b` ends the destination at the `)`, and a bare `a(b` never
    // closes it; `setLinkAt` escapes the stray paren.
    for (const target of ['a)b', 'a(b', 'a(b)c']) {
      const doc = 'go [x](old.md) now'
      const view = makeView(doc, doc.indexOf('old') + 1)
      expect(mdApplyLinkAtCursor(view, { target, alias: 'x' })).toBe(true)
      expect(anchorContext(view.state).link?.target).toBe(target)
      view.destroy()
    }
  })

  test('keepTarget rewrites only the label, leaving the destination as written', () => {
    for (const [doc, target, after] of [
      ['go [x](<a)b>) now', 'a)b', 'go [xY](<a)b>) now'],
      ['go [x](<>) now', '', 'go [xY](<>) now'],
      ['go [x](a\\(b "t") now', 'a(b', 'go [xY](a\\(b "t") now'],
    ] as const) {
      const view = makeView(doc, doc.indexOf('x') + 1)
      expect(mdApplyLinkAtCursor(view, { target, alias: 'xY', keepTarget: true })).toBe(true)
      expect(view.state.sliceDoc()).toBe(after)
      view.destroy()
    }
  })
})

/** The label `mdMarkdownLinkLabel` reads for the link at `needle` + `offset`. */
function labelAt(doc: string, needle: string, offset: number): string | null {
  const view = makeView(doc, doc.indexOf(needle) + offset)
  try {
    const link = mdLinkAtCursor(view.state)
    return link ? mdMarkdownLinkLabel(view.state, link) : null
  } finally {
    view.destroy()
  }
}

describe('mdMarkdownLinkLabel', () => {
  test('extracts the label from the link at the cursor', () => {
    expect(labelAt('see [docs](https://x.io)', 'docs', 1)).toBe('docs')
    expect(labelAt('see [](https://x.io)', '](', 0)).toBe('')
  })

  test('a linked image, an escaped ] and a code span are read whole', () => {
    expect(labelAt('go [![img](x.png)](old.md) now', '](old', 1)).toBe('![img](x.png)')
    expect(labelAt('go [see \\] here](old.md) now', 'see', 1)).toBe('see \\] here')
    expect(labelAt('go [`a]b`](old.md) now', 'old', 1)).toBe('`a]b`')
  })

  test('applying a new target keeps a label the old regex could not read', () => {
    for (const [doc, after] of [
      ['go [![img](x.png)](old.md) now', 'go [![img](x.png)](new.md) now'],
      ['go [see \\] here](old.md) now', 'go [see \\] here](new.md) now'],
      ['go [`a]b`](old.md) now', 'go [`a]b`](new.md) now'],
    ] as const) {
      const view = makeView(doc, doc.indexOf('old') + 1)
      const link = mdLinkAtCursor(view.state)
      const alias = link ? (mdMarkdownLinkLabel(view.state, link) ?? '') : ''
      expect(mdApplyLinkAtCursor(view, { target: 'new.md', alias })).toBe(true)
      expect(view.state.sliceDoc()).toBe(after)
      view.destroy()
    }
  })
})

describe('read-only documents', () => {
  test('apply and remove refuse to edit a read-only view', () => {
    const doc = 'see [[Alpha|Al]] and [docs](https://x.io)'
    const wiki = makeView(doc, doc.indexOf('Alpha'), true)
    expect(wiki.state.readOnly).toBe(true)
    expect(mdApplyLinkAtCursor(wiki, { target: 'Beta', alias: '' })).toBe(false)
    expect(mdRemoveLinkAtCursor(wiki)).toBe(false)
    expect(wiki.state.sliceDoc()).toBe(doc)
    wiki.destroy()
    const md = makeView(doc, doc.indexOf('docs'), true)
    expect(mdRemoveLinkAtCursor(md)).toBe(false)
    expect(md.state.sliceDoc()).toBe(doc)
    md.destroy()
  })
})

describe('mdApplyLinkAtCursor bracket safety', () => {
  test('unbalanced brackets in a markdown label are escaped', () => {
    expect(
      edit('go [x](u) now', '[x]', 1, (view) =>
        mdApplyLinkAtCursor(view, { target: 'u', alias: 'see [1' }),
      ),
    ).toBe('go [see \\[1](u) now')
  })

  test('an already-escaped bracket is not escaped twice', () => {
    expect(
      edit('go [x](u) now', '[x]', 1, (view) =>
        mdApplyLinkAtCursor(view, { target: 'u', alias: 'a \\[b' }),
      ),
    ).toBe('go [a \\[b](u) now')
  })

  test.each([
    ['alias with ]]', 'T', 'a]]b'],
    ['target with ]]', 'a]]b', 'x'],
    ['target with |', 'a|b', 'x'],
  ])('a wikilink %s is refused and the document is unchanged', (_name, target, alias) => {
    const doc = 'go [[t|a]] now'
    let applied = true
    const out = edit(doc, '[[t', 3, (view) => {
      applied = mdApplyLinkAtCursor(view, { target, alias })
    })
    expect(applied).toBe(false)
    expect(out).toBe(doc)
  })
})

describe('mdApplyLinkAtCursor review round two', () => {
  test.each([
    ['alias with [', 'T', 'see [1'],
    ['alias ending in ]', 'T', 'a]'],
    ['target ending in ]', 'a]', 'x'],
  ])('a wikilink %s is refused', (_n, target, alias) => {
    const doc = 'go [[t|a]] now'
    let applied = true
    const out = edit(doc, '[[t', 3, (v) => {
      applied = mdApplyLinkAtCursor(v, { target, alias })
    })
    expect(applied).toBe(false)
    expect(out).toBe(doc)
  })

  test.each([
    ['C:\\', 'go [C:\\\\](u) now'],
    ['[a\\', 'go [\\[a\\\\](u) now'],
  ])('a label ending in an unpaired backslash (%s) is doubled', (alias, expected) => {
    expect(
      edit('go [x](u) now', '[x]', 1, (v) => mdApplyLinkAtCursor(v, { target: 'u', alias })),
    ).toBe(expected)
  })

  test('an escaped backslash before ] does not hide the unbalanced bracket', () => {
    expect(
      edit('go [x](u) now', '[x]', 1, (v) =>
        mdApplyLinkAtCursor(v, { target: 'u', alias: 'a\\\\]' }),
      ),
    ).toBe('go [a\\\\\\]](u) now')
  })
})
