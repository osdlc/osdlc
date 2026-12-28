import { afterEach, describe, expect, test } from 'vitest'

import { EditorState } from '@codemirror/state'
import { bracketMatching, foldGutter } from '@codemirror/language'
import { highlightSelectionMatches } from '@codemirror/search'
import { EditorView, drawSelection } from '@codemirror/view'

import { codeSurfaceTheme } from '../src/theme.ts'
import {
  isTranslucentWash,
  parseRules,
  winningBackground,
  winningValue,
} from './support/cascade.ts'

let view: EditorView | null = null

afterEach(() => {
  view?.destroy()
  view = null
  document.body.innerHTML = ''
})

function mount(): EditorView {
  view = new EditorView({
    parent: document.body.appendChild(document.createElement('div')),
    state: EditorState.create({ doc: 'one two', extensions: [drawSelection(), codeSurfaceTheme] }),
  })
  return view
}

/** A selection rectangle where drawSelection puts one. */
function selectionRect(editor: EditorView): HTMLElement {
  const layer = editor.dom.querySelector('.cm-selectionLayer')
  if (!layer) throw new Error('drawSelection mounted no .cm-selectionLayer')
  const rect = document.createElement('div')
  rect.className = 'cm-selectionBackground'
  layer.appendChild(rect)
  return rect
}

describe('codeSurfaceTheme selection', () => {
  test('the unfocused selection is the token wash', () => {
    const editor = mount()
    expect(winningBackground(selectionRect(editor))).toContain('var(--ds-accent-wash')
  })

  test('the focused selection is the token wash, not CodeMirror s #d7d4f0', () => {
    const editor = mount()
    editor.dom.classList.add('cm-focused')
    expect(winningBackground(selectionRect(editor))).toContain('var(--ds-accent-wash')
  })
})

// drawSelection paints the selection in a layer BEHIND the lines, so an opaque
// line background hides the selection on that line.
describe('codeSurfaceTheme active line', () => {
  test('the active-line wash stays translucent whatever the tokens resolve to', () => {
    const editor = mount()
    const line = editor.dom.querySelector('.cm-line')
    if (!line) throw new Error('the editor rendered no .cm-line')
    line.classList.add('cm-activeLine')
    editor.dom.classList.add('cm-focused')
    expect(isTranslucentWash(winningBackground(line))).toBe(true)
  })

  test('the active line is washed only while the editor has focus', () => {
    const editor = mount()
    const line = editor.dom.querySelector('.cm-line')
    const gutterLine = editor.dom.querySelector('.cm-gutters') ?? editor.dom
    if (!line) throw new Error('the editor rendered no .cm-line')
    const gutterElement = document.createElement('div')
    gutterElement.className = 'cm-gutterElement cm-activeLineGutter'
    gutterLine.appendChild(gutterElement)
    line.classList.add('cm-activeLine')
    expect(winningBackground(line)).toBe('transparent')
    expect(winningBackground(gutterElement)).toBe('transparent')
    editor.dom.classList.add('cm-focused')
    expect(winningBackground(line)).toContain('color-mix')
    expect(winningBackground(gutterElement)).toContain('color-mix')
    expect(winningBackground(line)).toBe(winningBackground(gutterElement))
  })
})

/** A span with `className` inside the editor's first line, where the decoration would render. */
function mark(editor: EditorView, className: string): HTMLElement {
  const line = editor.dom.querySelector('.cm-line')
  if (!line) throw new Error('the editor rendered no .cm-line')
  const span = document.createElement('span')
  span.className = className
  line.appendChild(span)
  return span
}

// foldGutter, highlightSelectionMatches and bracketMatching ship base themes
// with literal colours at the theme's own selectors. The theme must win
// wherever a raw host lists it, so here it comes LAST, the worst case.
describe('codeSurfaceTheme against the library base themes, mounted after them', () => {
  function mountLate(): EditorView {
    view = new EditorView({
      parent: document.body.appendChild(document.createElement('div')),
      state: EditorState.create({
        doc: 'foo(bar) foo',
        extensions: [
          foldGutter(),
          highlightSelectionMatches(),
          bracketMatching(),
          drawSelection(),
          codeSurfaceTheme,
        ],
      }),
    })
    return view
  }

  test('a selection match is the accent wash, not #99ff7780', () => {
    expect(winningBackground(mark(mountLate(), 'cm-selectionMatch'))).toContain('var(--ds-accent')
  })

  test('a focused matching bracket is the accent wash, not #328c8252', () => {
    const editor = mountLate()
    editor.dom.classList.add('cm-focused')
    expect(winningBackground(mark(editor, 'cm-matchingBracket'))).toContain('var(--ds-accent')
  })

  test('a focused non-matching bracket is the error wash, not #bb555544', () => {
    const editor = mountLate()
    editor.dom.classList.add('cm-focused')
    expect(winningBackground(mark(editor, 'cm-nonmatchingBracket'))).toContain(
      'var(--ds-status-error',
    )
  })

  test('a fold placeholder is the chip token, not #eee', () => {
    expect(winningBackground(mark(mountLate(), 'cm-foldPlaceholder'))).toContain('var(--ds-bg-chip')
  })
})

describe('codeSurfaceTheme panels', () => {
  test.each(['cm-textfield', 'cm-button'])(
    'a .%s takes the panel ink on a ground from the tokens, not the light one',
    (className) => {
      const editor = mount()
      const control = document.createElement('input')
      control.className = className
      editor.dom.appendChild(control)
      expect(winningBackground(control)).toMatch(/^(transparent|var\(--ds-bg-chip, transparent\))$/)
      expect(winningValue(control, ['background-image', 'background']) ?? 'none').toBe('none')
    },
  )
})

// The theme's promise to hosts: an `EditorView.theme` at default precedence
// overrides it without `!important`.
describe('codeSurfaceTheme under a host theme', () => {
  test('a host EditorView.theme beats it at the same selector', () => {
    view = new EditorView({
      parent: document.body.appendChild(document.createElement('div')),
      state: EditorState.create({
        doc: 'one',
        extensions: [
          codeSurfaceTheme,
          EditorView.theme({ '.cm-activeLine': { backgroundColor: 'rgb(1, 2, 3)' } }),
        ],
      }),
    })
    const line = view.dom.querySelector('.cm-line')
    if (!line) throw new Error('the editor rendered no .cm-line')
    line.classList.add('cm-activeLine')
    expect(winningBackground(line)).toBe('rgb(1, 2, 3)')
  })
})

describe('codeSurfaceTheme focus', () => {
  test('a focused read-only content gets a token focus ring', () => {
    mount()
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent).join('')
    expect(css).toMatch(/aria-readonly="true"\]:focus-visible[^}]*--ds-focus-ring-color/)
  })

  test('a focus-visible editable scroller gets an inset token ring, inside the clipping frame', () => {
    mount()
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent).join('\n')
    const rule = parseRules(css).find((r) =>
      r.selectors.some((sel) => sel.endsWith('.cm-scroller[tabindex="0"]:focus-visible')),
    )
    if (!rule) throw new Error('no rule for a focus-visible editable scroller')
    expect(rule.declarations.get('outline')).toContain('var(--ds-focus-ring-color')
    expect(rule.declarations.get('outline-offset')).toBe('-2px')
  })

  test('a read-only scroller (tabindex -1) gets no ring', () => {
    const editor = mount()
    const scroller = document.createElement('div')
    scroller.className = 'cm-scroller'
    scroller.setAttribute('tabindex', '-1')
    editor.dom.appendChild(scroller)
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent).join('\n')
    const ringing = parseRules(css).filter((r) =>
      r.selectors.some((sel) => {
        if (!sel.includes(':focus-visible')) return false
        try {
          return scroller.matches(sel.replace(/:focus-visible/g, ''))
        } catch {
          return false
        }
      }),
    )
    expect(ringing).toEqual([])
  })
})
