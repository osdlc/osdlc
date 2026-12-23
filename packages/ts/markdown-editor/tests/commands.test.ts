/**
 * Headless command tests: formatting toggles, markup continuation, list
 * Backspace, save, keymap constants.
 */

import { describe, expect, test } from 'vitest'
import { deleteMarkupBackward, insertNewlineContinueMarkup } from '@codemirror/lang-markdown'
import { EditorSelection, EditorState, StateEffect } from '@codemirror/state'
import {
  clearHeading,
  deleteListMarkupBackward,
  insertLink,
  markdownKeymap,
  saveDocument,
  setHeading,
  structuralKeymap,
  toggleBlockquote,
  toggleBold,
  toggleBulletList,
  toggleOrderedList,
  toggleTaskList,
  toggleHighlight,
  toggleInlineCode,
  toggleItalic,
  toggleStrikethrough,
} from '../src/commands.ts'
import { toggleCodeFence } from '../src/plugins/code-fences.ts'
import { insertHorizontalRule } from '../src/plugins/hr.ts'
import { wrapInDetails } from '../src/plugins/html-blocks.ts'
import { makeState, run } from './helpers.ts'

describe('toggleBold', () => {
  test('wraps the selection', () => {
    const state = makeState('hello world', { selection: { anchor: 0, head: 5 } })
    const next = run(toggleBold, state)
    expect(next.doc.toString()).toBe('**hello** world')
    expect([next.selection.main.from, next.selection.main.to]).toEqual([2, 7])
  })

  test('unwraps when the selection sits inside existing bold', () => {
    const state = makeState('**hello** world', { selection: { anchor: 2, head: 7 } })
    const next = run(toggleBold, state)
    expect(next.doc.toString()).toBe('hello world')
    expect([next.selection.main.from, next.selection.main.to]).toEqual([0, 5])
  })

  test('unwraps from a cursor inside bold', () => {
    const state = makeState('**hello** world', { selection: 4 })
    const next = run(toggleBold, state)
    expect(next.doc.toString()).toBe('hello world')
  })
})

describe('toggleItalic', () => {
  test('wraps and unwraps', () => {
    const wrapped = run(toggleItalic, makeState('word', { selection: { anchor: 0, head: 4 } }))
    expect(wrapped.doc.toString()).toBe('*word*')
    const unwrapped = run(toggleItalic, makeState('*word*', { selection: { anchor: 1, head: 5 } }))
    expect(unwrapped.doc.toString()).toBe('word')
  })
})

describe('inline toggle StateCommands', () => {
  test('toggleStrikethrough wraps and unwraps', () => {
    const wrapped = run(
      toggleStrikethrough,
      makeState('word', { selection: { anchor: 0, head: 4 } }),
    )
    expect(wrapped.doc.toString()).toBe('~~word~~')
    const unwrapped = run(toggleStrikethrough, makeState('~~word~~ x', { selection: 4 }))
    expect(unwrapped.doc.toString()).toBe('word x')
  })

  test('toggleHighlight wraps and unwraps', () => {
    const wrapped = run(toggleHighlight, makeState('word', { selection: { anchor: 0, head: 4 } }))
    expect(wrapped.doc.toString()).toBe('==word==')
    const unwrapped = run(toggleHighlight, makeState('==word== x', { selection: 4 }))
    expect(unwrapped.doc.toString()).toBe('word x')
  })

  test('toggleInlineCode unwraps the exact InlineCode node the tree saw', () => {
    const wrapped = run(toggleInlineCode, makeState('word', { selection: { anchor: 0, head: 4 } }))
    expect(wrapped.doc.toString()).toBe('`word`')
    const unwrapped = run(toggleInlineCode, makeState('`word` x', { selection: 3 }))
    expect(unwrapped.doc.toString()).toBe('word x')
  })

  test('toggleInlineCode unwraps a multi-backtick span by its full delimiter runs', () => {
    expect(run(toggleInlineCode, makeState('x ``ab`` y', { selection: 5 })).doc.toString()).toBe(
      'x ab y',
    )
    const next = run(toggleInlineCode, makeState('x ``a`b`` y', { selection: 5 }))
    expect(next.doc.toString()).toBe('x a`b y')
    expect(next.selection.main.head).toBe(3)
  })
})

describe('insertLink', () => {
  test('wraps a selection with the cursor in the url slot', () => {
    const state = makeState('click here', { selection: { anchor: 0, head: 5 } })
    const next = run(insertLink, state)
    expect(next.doc.toString()).toBe('[click]() here')
    expect(next.selection.main.head).toBe(8)
  })

  test('empty selection leaves the cursor in the label slot', () => {
    const next = run(insertLink, makeState('x ', { selection: 2 }))
    expect(next.doc.toString()).toBe('x []()')
    expect(next.selection.main.head).toBe(3)
  })

  test('a multi-line selection in a CRLF doc puts the cursor in the url slot', () => {
    const state = makeState('ab\r\ncd\r\nef', {
      selection: { anchor: 0, head: 5 },
      overrides: { lineSeparator: '\r\n' },
    })
    const next = run(insertLink, state)
    expect(next.sliceDoc()).toBe('[ab\r\ncd]()\r\nef')
    expect(next.selection.main.head).toBe(8)
  })

  test('a whole CRLF doc selected wraps without overshooting the doc end', () => {
    const state = makeState('a\r\nb\r\nc', {
      selection: { anchor: 0, head: 5 },
      overrides: { lineSeparator: '\r\n' },
    })
    const next = run(insertLink, state)
    expect(next.sliceDoc()).toBe('[a\r\nb\r\nc]()')
    expect(next.selection.main.head).toBe(next.doc.length - 1)
  })
})

describe('markup continuation (Enter)', () => {
  test('continues a task list', () => {
    const state = makeState('- [ ] item', { selection: 10 })
    const next = run(insertNewlineContinueMarkup, state)
    expect(next.doc.toString()).toBe('- [ ] item\n- [ ] ')
  })

  test('continues a quote', () => {
    const state = makeState('> quoted', { selection: 8 })
    const next = run(insertNewlineContinueMarkup, state)
    expect(next.doc.toString()).toBe('> quoted\n> ')
  })
})

describe('Backspace on list markup', () => {
  /** Enter at the end of `doc`, then Backspace, the way a person types it. */
  function enterThenBackspace(doc: string): EditorState {
    const entered = run(insertNewlineContinueMarkup, makeState(doc, { selection: doc.length }))
    return run(deleteListMarkupBackward, entered)
  }

  test('an empty bullet after an item leaves the list with no indent', () => {
    const next = enterThenBackspace('- 42x50lbs')
    expect(next.doc.toString()).toBe('- 42x50lbs\n')
    expect(next.selection.main.head).toBe(next.doc.length)
  })

  test('an empty numbered item leaves the list', () => {
    expect(enterThenBackspace('1. one').doc.toString()).toBe('1. one\n')
  })

  test('an empty task item drops its checkbox with the bullet', () => {
    expect(enterThenBackspace('- [ ] item').doc.toString()).toBe('- [ ] item\n')
  })

  test("an empty nested item keeps its parent's indent", () => {
    const next = enterThenBackspace('- parent\n  - child')
    expect(next.doc.toString()).toBe('- parent\n  - child\n  ')
    expect(next.selection.main.head).toBe(next.doc.length)
  })

  test('an empty item in a quote leaves the list and keeps the quote', () => {
    const next = enterThenBackspace('> - a')
    expect(next.doc.toString()).toBe('> - a\n> ')
    expect(next.selection.main.head).toBe(next.doc.length)
  })

  test('a read-only editor is left alone', () => {
    const state = makeState('- a\n- ', { selection: 6, overrides: { readOnly: true } })
    expect(deleteListMarkupBackward({ state, dispatch: () => {} })).toBe(false)
  })

  /** `state` with one cursor at each of `heads`. */
  function withCursors(state: EditorState, heads: number[]): EditorState {
    const multi = state.update({
      effects: StateEffect.appendConfig.of(EditorState.allowMultipleSelections.of(true)),
    }).state
    return multi.update({
      selection: EditorSelection.create(heads.map((head) => EditorSelection.cursor(head))),
    }).state
  }

  test('every cursor on an empty item drops its marker', () => {
    const next = run(deleteListMarkupBackward, withCursors(makeState('- a\n- \n- c\n- '), [6, 13]))
    expect(next.doc.toString()).toBe('- a\n\n- c\n')
  })

  test('one cursor off an empty item sends every cursor to CodeMirror', () => {
    const state = withCursors(makeState('- a\n- \n- c\n- b'), [6, 14])
    const expected = run(deleteMarkupBackward, state).doc.toString()
    expect(run(deleteListMarkupBackward, state).doc.toString()).toBe(expected)
  })

  test("an item with text keeps CodeMirror's behaviour", () => {
    const next = run(deleteListMarkupBackward, makeState('- a\n- b', { selection: 6 }))
    expect(next.doc.toString()).toBe('- a\n  b')
  })
})

describe('saveDocument', () => {
  test('mod+s hands the current document to onSave', () => {
    const saved: string[] = []
    const state = makeState('# doc\n\nbody', {
      selection: 0,
      overrides: { onSave: (doc) => saved.push(doc) },
    })
    expect(saveDocument({ state, dispatch: () => {} })).toBe(true)
    expect(saved).toEqual(['# doc\n\nbody'])
  })

  test('returns false with no onSave configured', () => {
    const state = makeState('x', { selection: 0 })
    expect(saveDocument({ state, dispatch: () => {} })).toBe(false)
  })
})

describe('keymap constants', () => {
  test('structuralKeymap is Enter/Backspace/Tab, tied to no command', () => {
    expect(structuralKeymap.map((binding) => binding.key)).toEqual(['Enter', 'Backspace', 'Tab'])
  })

  test('markdownKeymap is the four PR-1 chords plus structuralKeymap', () => {
    expect(markdownKeymap.slice(0, 4)).toEqual([
      { key: 'Mod-b', run: toggleBold },
      { key: 'Mod-i', run: toggleItalic },
      { key: 'Mod-Shift-k', run: insertLink },
      { key: 'Mod-s', run: saveDocument, preventDefault: true },
    ])
    expect(markdownKeymap.slice(4)).toEqual([...structuralKeymap])
  })
})

describe('block and inline command edge cases', () => {
  const sel = (anchor: number, head: number) => ({ selection: { anchor, head } })
  const out = (command: Parameters<typeof run>[0], doc: string, options = {}) =>
    run(command, makeState(doc, options)).doc.toString()

  test('toggleInlineCode unwraps a double-backtick code span to plain text', () => {
    expect(out(toggleInlineCode, 'x ``a`b`` y', { selection: 5 })).toBe('x a`b y')
  })

  test('toggleInlineCode unwrap shifts the selection by the real mark length', () => {
    const next = run(toggleInlineCode, makeState('x ``ab`` y', sel(4, 6)))
    expect(next.doc.toString()).toBe('x ab y')
    expect([next.selection.main.from, next.selection.main.to]).toEqual([2, 4])
  })

  test('a selection ending at a line start leaves that line alone', () => {
    expect(out(setHeading(1), 'a\nb\nc', sel(0, 2))).toBe('# a\nb\nc')
    expect(out(toggleBulletList, 'a\nb\nc', sel(0, 2))).toBe('- a\nb\nc')
    expect(out(toggleBlockquote, 'a\nb\nc', sel(0, 2))).toBe('> a\nb\nc')
    expect(out(toggleBulletList, '- a\n\nc', sel(0, 4))).toBe('a\n\nc')
  })

  test('setHeading re-levels an ATX heading inside a blockquote, list or indent', () => {
    expect(out(setHeading(2), '> # foo', { selection: 4 })).toBe('> ## foo')
    expect(out(setHeading(2), '- # foo', { selection: 4 })).toBe('- ## foo')
    expect(out(setHeading(2), '  # foo', { selection: 4 })).toBe('  ## foo')
    expect(out(clearHeading, '> # foo', { selection: 4 })).toBe('> foo')
  })

  test('setHeading on a plain quoted line inserts the marks after the quote mark', () => {
    expect(out(setHeading(1), '> foo', { selection: 3 })).toBe('> # foo')
  })

  test('setHeading rewrites a setext heading as ATX and drops its underline', () => {
    expect(out(setHeading(1), 'Title\n---\n\nbody', { selection: 2 })).toBe('# Title\n\nbody')
    expect(out(setHeading(2), 'Title\n=====', { selection: 2 })).toBe('## Title')
    // Same level as the setext heading toggles it to plain text.
    expect(out(setHeading(1), 'Title\n===\n\nbody', { selection: 2 })).toBe('Title\n\nbody')
    expect(out(clearHeading, 'Title\n---', { selection: 2 })).toBe('Title')
  })

  test('setHeading joins a multi-line setext heading onto one ATX line', () => {
    // ATX holds one line: leaving the second text line would split it off
    // into a paragraph. A soft break renders as a space, so join with one.
    expect(out(setHeading(1), 'Line one\nline two\n---', { selection: 2 })).toBe(
      '# Line one line two',
    )
    expect(out(setHeading(1), '> Line one\n> line two\n> ---', { selection: 4 })).toBe(
      '> # Line one line two',
    )
    // Clearing keeps the lines: a plain paragraph may span them.
    expect(out(clearHeading, 'Line one\nline two\n---', { selection: 2 })).toBe(
      'Line one\nline two',
    )
  })

  test('setHeading treats a setext underline line as part of its heading', () => {
    // A selection covering both lines (select-all) changes the heading once.
    expect(out(setHeading(1), 'Title\n---', sel(0, 9))).toBe('# Title')
    expect(out(setHeading(2), 'Title\n---', sel(0, 9))).toBe('Title')
    expect(out(clearHeading, 'Title\n===', sel(0, 9))).toBe('Title')
    // The cursor on the underline alone acts on the heading too.
    expect(out(setHeading(1), 'Title\n---\n\nbody', { selection: 7 })).toBe('# Title\n\nbody')
  })

  test('list toggles find list items inside a blockquote', () => {
    expect(out(toggleBulletList, '> - a\n> - b', sel(0, 11))).toBe('> a\n> b')
    expect(out(toggleTaskList, '> - [ ] a', { selection: 8 })).toBe('> a')
  })

  test('toggling a list or quote off removes a tab separator too', () => {
    expect(out(toggleBulletList, '-\titem', { selection: 3 })).toBe('item')
    expect(out(toggleOrderedList, '1.\titem', { selection: 4 })).toBe('item')
    expect(out(toggleBlockquote, '>\tquote', { selection: 3 })).toBe('quote')
  })

  test('removing a loose list leaves blank and continuation lines alone', () => {
    expect(out(toggleBulletList, '- a\n\n- b', sel(0, 7))).toBe('a\n\nb')
    expect(out(toggleBulletList, '- a\n  more\n- b', sel(0, 14))).toBe('a\n  more\nb')
    expect(out(toggleOrderedList, '1. a\n\n2. b', sel(0, 9))).toBe('a\n\nb')
    expect(out(toggleBlockquote, '> a\n\n> b', sel(0, 8))).toBe('a\n\nb')
    expect(out(toggleBulletList, '> - a\n>\n> - b', sel(0, 13))).toBe('> a\n>\n> b')
  })

  test('removing a list keeps a lazy continuation line as part of its item', () => {
    // `b` belongs to the item's paragraph per the tree, so it gets no marker.
    expect(out(toggleBulletList, '- a\nb', sel(0, 5))).toBe('a\nb')
  })

  test('toggleBlockquote removes a quote with a lazy continuation line', () => {
    expect(out(toggleBlockquote, '> a\nb', sel(0, 5))).toBe('a\nb')
  })
})

describe('block toggles on headings, quotes and several cursors', () => {
  const doc = (state: EditorState) => state.doc.toString()

  test('clearing a heading takes its closing marks and all the space after the opening ones', () => {
    const at = (text: string) => makeState(text, { selection: 4 })
    expect(doc(run(clearHeading, at('## foo ##')))).toBe('foo')
    expect(doc(run(clearHeading, at('## foo   ###  ')))).toBe('foo  ')
    expect(doc(run(setHeading(2), at('## foo ##')))).toBe('foo')
    expect(doc(run(clearHeading, at('##\tfoo')))).toBe('foo')
    // Four spaces left behind would make the text an indented code block.
    expect(doc(run(clearHeading, at('##     foo')))).toBe('foo')
    expect(doc(run(clearHeading, at('## ##')))).toBe('')
    expect(doc(run(clearHeading, makeState('# ', { selection: 2 })))).toBe('')
    // Changing the level keeps the closing marks, which CommonMark lets differ.
    expect(doc(run(setHeading(3), at('## foo ##')))).toBe('### foo ##')
  })

  test('a list marker goes inside the quote marks of a quoted line', () => {
    const all = (text: string) => makeState(text, { selection: { anchor: 0, head: text.length } })
    const on = run(toggleBulletList, all('> a\n> b'))
    expect(doc(on)).toBe('> - a\n> - b')
    expect(doc(run(toggleBulletList, all(doc(on))))).toBe('> a\n> b')
    expect(doc(run(toggleOrderedList, all('> a\n> b')))).toBe('> 1. a\n> 2. b')
    expect(doc(run(toggleTaskList, all('> > a')))).toBe('> > - [ ] a')
    expect(doc(run(toggleBulletList, all('>a')))).toBe('>- a')
    // An unquoted line keeps its indent after the marker, as before.
    expect(doc(run(toggleBulletList, all('  a')))).toBe('-   a')
  })

  test('two cursors on one line toggle it once', () => {
    const cursors = (text: string, ...at: number[]) => {
      const base = makeState(text, {
        overrides: {
          plugins: [{ id: 'test.multi', extensions: EditorState.allowMultipleSelections.of(true) }],
        },
      })
      const ranges = at.map((pos) => EditorSelection.cursor(pos))
      return base.update({ selection: EditorSelection.create(ranges) }).state
    }
    expect(doc(run(toggleBulletList, cursors('hello', 1, 4)))).toBe('- hello')
    expect(doc(run(toggleBlockquote, cursors('hello', 1, 4)))).toBe('> hello')
    expect(doc(run(setHeading(1), cursors('hello', 1, 4)))).toBe('# hello')
    expect(doc(run(toggleCodeFence, cursors('hello', 1, 4)))).toBe('```\nhello\n```')
    expect(doc(run(insertHorizontalRule, cursors('hello', 1, 4)))).toBe('hello\n\n---')
    expect(doc(run(wrapInDetails, cursors('hello', 1, 4)))).toBe(
      doc(run(wrapInDetails, makeState('hello'))),
    )
    // A setext heading's two lines are one heading.
    expect(doc(run(setHeading(2), cursors('Title\n===', 1, 7)))).toBe('## Title')
    // Cursors on lines of their own each count.
    expect(doc(run(toggleBulletList, cursors('a\nb\nc', 0, 4)))).toBe('- a\nb\n- c')
  })
})
