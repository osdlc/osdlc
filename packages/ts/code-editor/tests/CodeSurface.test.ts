import { afterEach, describe, expect, test, vi } from 'vitest'

import { redo, undo } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { EditorState, type Extension, Prec } from '@codemirror/state'
import { EditorView, keymap, runScopeHandlers } from '@codemirror/view'
import { getCM, Vim } from '@replit/codemirror-vim'
import { mount, type VueWrapper } from '@vue/test-utils'

import CodeSurface from '../src/vue/CodeSurface.vue'
import { loadCodeLanguage } from '../src/languages.ts'
import { winningBackground } from './support/cascade.ts'

// The real loader, wrapped so that one test can decide when a grammar arrives.
vi.mock(import('../src/languages.ts'), async (importOriginal) => {
  const original = await importOriginal()
  return { ...original, loadCodeLanguage: vi.fn(original.loadCodeLanguage) }
})

let wrapper: VueWrapper | null = null

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

/** The `.cm-editor` root of a mounted surface. */
function editorOf(root: VueWrapper): HTMLElement {
  const editor = (root.element as HTMLElement).querySelector<HTMLElement>('.cm-editor')
  if (!editor) throw new Error('CodeSurface mounted no .cm-editor')
  return editor
}

/** The mounted surface's view. */
function viewOf(root: VueWrapper): EditorView {
  return EditorView.findFromDOM(editorOf(root))!
}

/** A CodeSurface in the document, and its `.cm-editor` root. */
function surface(): HTMLElement {
  wrapper = mount(CodeSurface, {
    props: { content: 'foo(bar) foo\nfoo baz', label: 'sample.ts', readOnly: false },
    attachTo: document.body,
  })
  return editorOf(wrapper)
}

/** Mod-s, as the editor's keymap sees it: Ctrl here, Cmd on macOS. */
function pressSave(view: EditorView): void {
  const mac = /Mac/.test(navigator.platform)
  runScopeHandlers(
    view,
    new KeyboardEvent('keydown', { key: 's', ctrlKey: !mac, metaKey: mac }),
    'editor',
  )
}

/** A span with `className` inside the editor's first line, where the decoration would render. */
function mark(editor: HTMLElement, className: string): HTMLElement {
  const line = editor.querySelector('.cm-line')
  if (!line) throw new Error('the editor rendered no .cm-line')
  const span = document.createElement('span')
  span.className = className
  line.appendChild(span)
  return span
}

// Every wash below has a library base theme with a literal colour at the same
// selector; the theme wins on precedence (see `chrome` in src/theme.ts).
describe('CodeSurface washes come from the theme, not CodeMirror literals', () => {
  test('a selection match is the accent wash, not #99ff7780', () => {
    const editor = surface()
    expect(winningBackground(mark(editor, 'cm-selectionMatch'))).toContain('var(--ds-accent')
  })

  test('a focused matching bracket is the accent wash, not #328c8252', () => {
    const editor = surface()
    editor.classList.add('cm-focused')
    expect(winningBackground(mark(editor, 'cm-matchingBracket'))).toContain('var(--ds-accent')
  })

  test('a focused non-matching bracket is the error wash, not #bb555544', () => {
    const editor = surface()
    editor.classList.add('cm-focused')
    expect(winningBackground(mark(editor, 'cm-nonmatchingBracket'))).toContain(
      'var(--ds-status-error',
    )
  })

  test('a fold placeholder is the chip token, not #eee', () => {
    const editor = surface()
    expect(winningBackground(mark(editor, 'cm-foldPlaceholder'))).toContain('var(--ds-bg-chip')
  })
})

describe('CodeSurface keeps the file line break', () => {
  /** A writable surface over `content`, and the texts it emitted. */
  function writable(content: string) {
    const emitted: string[] = []
    wrapper = mount(CodeSurface, {
      props: {
        content,
        label: 'sample.ts',
        readOnly: false,
        'onUpdate:content': (value: string) => emitted.push(value),
      },
      attachTo: document.body,
    })
    const view = viewOf(wrapper)
    return { view, emitted }
  }

  test('an edit to a CRLF file comes back CRLF', () => {
    const { view, emitted } = writable('a,b\r\n1,2\r\n')
    view.dispatch({ changes: { from: 0, insert: 'x' } })
    expect(emitted).toEqual(['xa,b\r\n1,2\r\n'])
  })

  test('an LF file stays LF', () => {
    const { view, emitted } = writable('a\nb\n')
    view.dispatch({ changes: { from: 1, insert: '!' } })
    expect(emitted).toEqual(['a!\nb\n'])
  })

  test('a CRLF CSV with a bare LF inside a quoted field keeps both, byte for byte', () => {
    const file = 'id,note\r\n1,"a\nb"\r\n2,c\r\n'
    const { view, emitted } = writable(file)
    // Edit the last row's value: `c` is on line 4 of the document.
    const at = view.state.doc.line(4).from + 2
    view.dispatch({ changes: { from: at, to: at + 1, insert: 'C' } })
    expect(emitted).toEqual(['id,note\r\n1,"a\nb"\r\n2,C\r\n'])
    // An edit inside the quoted field, after its bare LF.
    const b = view.state.doc.line(3).from
    view.dispatch({ changes: { from: b, insert: 'x' } })
    expect(emitted[1]).toBe('id,note\r\n1,"a\nxb"\r\n2,C\r\n')
  })

  test('in a mixed file, deleting a CRLF removes both bytes; a typed break is the first kind', () => {
    const { view, emitted } = writable('a\r\nb\nc')
    // Join lines 1 and 2: delete the break after `a`.
    view.dispatch({ changes: { from: 1, to: 2 } })
    expect(emitted[0]).toBe('ab\nc')
    const { view: v2, emitted: e2 } = writable('a\r\nb\nc')
    v2.dispatch({ changes: { from: v2.state.doc.length, insert: '\nd' } })
    expect(e2[0]).toBe('a\r\nb\nc\r\nd')
  })

  test('an empty line left between a CR and an LF is not lost', () => {
    const { view, emitted } = writable('a\rb\nc')
    view.dispatch({ changes: { from: 2, to: 3 } })
    expect(emitted[0]).toBe('a\r\rc')
    // The offsets still line up for the next edit.
    view.dispatch({ changes: { from: 3, insert: 'x' } })
    expect(emitted[1]).toBe('a\r\rxc')
  })

  test('undoing a deleted break of the first kind gives back the mixed file', () => {
    const file = 'a\nb\r\nc\r\n'
    const { view, emitted } = writable(file)
    view.dispatch({ changes: { from: 1, to: 2 }, userEvent: 'delete' })
    undo(view)
    expect(emitted).toEqual(['ab\r\nc\r\n', file])
  })

  test('several changes in one edit each keep to their place in a mixed file, undo and redo too', () => {
    const file = 'a\r\nb\rc\nd\r\ne'
    const { view, emitted } = writable(file)
    view.dispatch({
      changes: [
        { from: 0, to: 1, insert: 'AA' },
        { from: 2, to: 3, insert: 'B\nB' },
        { from: 5, to: 7, insert: 'D' },
        { from: 9, insert: '!' },
      ],
      userEvent: 'input.replace.all',
    })
    const after = 'AA\r\nB\r\nB\rcD\r\ne!'
    expect(emitted).toEqual([after])
    undo(view)
    // The undo puts back the `\n` it took out as the file's first kind.
    expect(emitted.at(-1)).toBe('a\r\nb\rc\r\nd\r\ne')
    redo(view)
    expect(emitted.at(-1)).toBe(after)
  })

  test("a new path with the same text drops the last file's line break", async () => {
    const { view, emitted } = writable('a\r\nb')
    view.dispatch({ changes: { from: 0, to: view.state.doc.length } })
    expect(emitted).toEqual([''])
    await wrapper!.setProps({ content: '', path: 'b.txt' })
    expect(emitted).toHaveLength(1)
    view.dispatch({ changes: { from: 0, insert: '\n' } })
    expect(emitted[1]).toBe('\n')
  })

  test('a host listener that edits in answer to an edit does not garble a mixed file', async () => {
    const { view, emitted } = writable('ab\r\ncd\nef')
    const answer = EditorView.updateListener.of((update) => {
      if (!update.transactions.some((tr) => tr.isUserEvent('input'))) return
      update.view.dispatch({ changes: { from: update.state.doc.line(3).from, insert: '!' } })
    })
    await wrapper!.setProps({ extensions: [answer] })
    view.dispatch({ changes: { from: 0, insert: 'XYZ' }, userEvent: 'input.type' })
    expect(emitted.at(-1)).toBe('XYZab\r\ncd\n!ef')
  })

  test("a host's transaction filter does not change the file it opens", async () => {
    const { view, emitted } = writable('a')
    const shout = EditorState.transactionFilter.of((tr) =>
      tr.docChanged ? [tr, { changes: { from: 0, insert: '!' }, sequential: true }] : tr,
    )
    await wrapper!.setProps({ extensions: [shout] })
    await wrapper!.setProps({ content: 'b\r\nc\nd' })
    expect(view.state.doc.toString()).toBe('b\nc\nd')
    expect(emitted).toEqual([])
    view.dispatch({ changes: { from: 1, insert: 'x' } })
    expect(emitted).toEqual(['!bx\r\nc\nd'])
  })

  test('save hands back the mixed file as it is', () => {
    const saved: string[] = []
    wrapper = mount(CodeSurface, {
      props: {
        content: 'x\r\n"y\nz"',
        label: 'sample.csv',
        readOnly: false,
        onSave: (value: string) => saved.push(value),
      },
      attachTo: document.body,
    })
    const view = viewOf(wrapper)
    view.dispatch({ changes: { from: 0, insert: '!' } })
    pressSave(view)
    expect(saved).toEqual(['!x\r\n"y\nz"'])
  })

  test('a new content brings its own line breaks', async () => {
    const { view, emitted } = writable('a\nb')
    await wrapper!.setProps({ content: 'c\r\nd' })
    view.dispatch({ changes: { from: 0, insert: 'x' } })
    await wrapper!.setProps({ content: 'p\r\nq\nr' })
    view.dispatch({ changes: { from: 0, insert: 'y' } })
    await wrapper!.setProps({ content: 's\nt\r\nu' })
    view.dispatch({ changes: { from: 4, insert: 'z' } })
    expect(emitted).toEqual(['xc\r\nd', 'yp\r\nq\nr', 's\nt\r\nzu'])
  })

  test('the CRLF echo of an edit does not replace the document', async () => {
    const { view, emitted } = writable('a\r\nb')
    view.dispatch({ changes: { from: 0, insert: 'x' }, selection: { anchor: 1 } })
    await wrapper!.setProps({ content: emitted[0] })
    expect(view.state.selection.main.head).toBe(1)
    expect(emitted).toHaveLength(1)
  })
})

describe('CodeSurface accessibility', () => {
  test('the content element is named by the label prop', () => {
    surface()
    wrapper!.setProps({ label: 'renamed.ts' })
    return wrapper!.vm.$nextTick().then(() => {
      expect(wrapper!.element.querySelector('.cm-content')?.getAttribute('aria-label')).toBe(
        'renamed.ts',
      )
    })
  })

  test('a read-only surface is focusable so the keyboard can scroll it', async () => {
    surface()
    await wrapper!.setProps({ readOnly: true })
    expect(wrapper!.element.querySelector('.cm-content')?.getAttribute('tabindex')).toBe('0')
  })

  test('an editable surface adds no tabindex of its own', () => {
    surface()
    expect(wrapper!.element.querySelector('.cm-content')?.getAttribute('tabindex')).toBeNull()
  })

  test('an editable surface that scrolls itself has a named, focusable region', async () => {
    surface()
    await wrapper!.setProps({ maxHeight: '22rem' })
    const scroller = () => wrapper!.element.querySelector('.cm-scroller')
    expect(scroller()?.getAttribute('tabindex')).toBe('0')
    expect(scroller()?.getAttribute('role')).toBe('region')
    expect(scroller()?.getAttribute('aria-label')).toBe('sample.ts')
    await wrapper!.setProps({ label: 'renamed.ts' })
    expect(scroller()?.getAttribute('aria-label')).toBe('renamed.ts')
  })

  test('an editable surface with no maxHeight keeps one tab stop', async () => {
    surface()
    const scroller = () => wrapper!.element.querySelector('.cm-scroller')
    expect(scroller()?.getAttribute('tabindex')).toBe('-1')
    expect(scroller()?.getAttribute('role')).toBeNull()
    expect(scroller()?.getAttribute('aria-label')).toBeNull()
    await wrapper!.setProps({ maxHeight: '22rem' })
    expect(scroller()?.getAttribute('tabindex')).toBe('0')
    await wrapper!.setProps({ maxHeight: undefined })
    expect(scroller()?.getAttribute('tabindex')).toBe('-1')
    expect(scroller()?.getAttribute('role')).toBeNull()
  })

  test('a read-only surface keeps one tab stop', async () => {
    surface()
    await wrapper!.setProps({ readOnly: true })
    const scroller = wrapper!.element.querySelector('.cm-scroller')
    expect(scroller?.getAttribute('tabindex')).toBe('-1')
    expect(scroller?.getAttribute('role')).toBeNull()
    expect(scroller?.getAttribute('aria-label')).toBeNull()
  })

  test('a surface that turns read-only gives up its scroll region', async () => {
    surface()
    await wrapper!.setProps({ maxHeight: '22rem' })
    await wrapper!.setProps({ readOnly: true })
    const scroller = wrapper!.element.querySelector('.cm-scroller')
    expect(scroller?.getAttribute('tabindex')).toBe('-1')
    expect(scroller?.getAttribute('role')).toBeNull()
  })

  test('maxHeight bounds the surface', () => {
    wrapper = mount(CodeSurface, {
      props: { content: 'a', label: 'sample.ts', maxHeight: '22rem' },
      attachTo: document.body,
    })
    expect((wrapper.element as HTMLElement).style.maxHeight).toBe('22rem')
  })
})

describe('CodeSurface follows its props', () => {
  function mounted(props: Record<string, unknown> = {}) {
    const emitted: string[] = []
    const saved: string[] = []
    const root = mount(CodeSurface, {
      props: {
        content: 'one',
        label: 'sample.txt',
        readOnly: false,
        'onUpdate:content': (value: string) => emitted.push(value),
        onSave: (value: string) => saved.push(value),
        ...props,
      },
      attachTo: document.body,
    })
    wrapper = root
    return { root, view: viewOf(root), emitted, saved }
  }

  test('a new content replaces the document and emits nothing', async () => {
    const { root, view, emitted } = mounted()
    await root.setProps({ content: 'two' })
    expect(view.state.doc.toString()).toBe('two')
    expect(emitted).toEqual([])
  })

  test('undo and redo never cross a new content', async () => {
    const { root, view, emitted } = mounted()
    view.dispatch({ changes: { from: 0, to: 3 }, userEvent: 'delete' })
    await root.setProps({ content: 'second file' })
    expect(undo(view)).toBe(false)
    expect(redo(view)).toBe(false)
    expect(view.state.doc.toString()).toBe('second file')
    expect(emitted).toEqual([''])
  })

  test('an edit after a new content can be undone', async () => {
    const { root, view, emitted } = mounted()
    await root.setProps({ content: 'two' })
    view.dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input' })
    expect(undo(view)).toBe(true)
    expect(emitted).toEqual(['xtwo', 'two'])
  })

  test('the grammar follows the path, and a language overrides it', async () => {
    const { root, view } = mounted({ content: '{"a": 1}', path: 'a.json' })
    const top = () => syntaxTree(view.state).type.name
    await vi.waitFor(() => expect(top()).toBe('JsonText'))
    await root.setProps({ path: 'a.py' })
    await vi.waitFor(() => expect(top()).toBe('Script'))
    await root.setProps({ language: 'plain' })
    await vi.waitFor(() => expect(top()).toBe(''))
  })

  test('the last path wins when grammars load out of order', async () => {
    const python = await loadCodeLanguage('python')
    let arrive: (grammar: Extension) => void = () => {}
    vi.mocked(loadCodeLanguage).mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)))
    const { root, view } = mounted({ content: '1', path: 'a.py' })
    const top = () => syntaxTree(view.state).type.name
    await root.setProps({ path: 'a.json' })
    await vi.waitFor(() => expect(top()).toBe('JsonText'))
    arrive(python)
    await new Promise((done) => setTimeout(done))
    expect(top()).toBe('JsonText')
  })

  test('undo never crosses a new path, even when both files hold the same text', async () => {
    const { root, view, emitted } = mounted({ content: 'first file', path: 'a.txt' })
    view.dispatch({ changes: { from: 0, to: 10 }, userEvent: 'delete' })
    await root.setProps({ content: '', path: 'b.txt' })
    expect(undo(view)).toBe(false)
    expect(emitted).toEqual([''])
  })

  test('a new path drops an edit that the host did not keep', async () => {
    const { root, view, saved } = mounted({ content: '', path: 'a.txt' })
    view.dispatch({ changes: { from: 0, insert: 'draft of a' } })
    await root.setProps({ path: 'b.txt' })
    pressSave(view)
    expect(saved).toEqual([''])
  })

  test('an edit that comes back through content keeps the undo history', async () => {
    const { root, view, emitted } = mounted()
    view.dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input' })
    await root.setProps({ content: emitted[0]! })
    expect(undo(view)).toBe(true)
  })

  test('a grammar that fails to load leaves plain text and a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(loadCodeLanguage).mockRejectedValueOnce(new Error('offline'))
    const { view } = mounted({ path: 'a.json' })
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce())
    expect(syntaxTree(view.state).type.name).toBe('')
    warn.mockRestore()
  })

  test('a host extension takes Mod-s only at Prec.high', async () => {
    const taken: string[] = []
    const take = (name: string): Extension =>
      keymap.of([{ key: 'Mod-s', run: () => taken.push(name) > 0 }])
    const { root, view, saved } = mounted({ extensions: [take('default')] })
    pressSave(view)
    expect([taken, saved]).toEqual([[], ['one']])
    await root.setProps({ extensions: [Prec.high(take('high'))] })
    pressSave(view)
    expect([taken, saved]).toEqual([['high'], ['one']])
  })

  test('vim turns on and off', async () => {
    const { root, view } = mounted()
    const on = () => view.dom.querySelector('.cm-vimMode, .cm-fat-cursor') !== null
    expect(on()).toBe(false)
    await root.setProps({ vim: true })
    expect(on()).toBe(true)
    await root.setProps({ vim: false })
    expect(on()).toBe(false)
  })

  test('vim :w saves, with the breaks of the file', () => {
    const { view, saved } = mounted({ content: 'a\r\nb', vim: true })
    Vim.handleEx(getCM(view) as Parameters<typeof Vim.handleEx>[0], 'w')
    expect(saved).toEqual(['a\r\nb'])
  })

  test('with vim on, a host keymap does not take keys from normal mode', () => {
    const { view, saved } = mounted({
      vim: true,
      extensions: [keymap.of([{ key: 'Mod-k', run: () => true }])],
    })
    view.dispatch({ selection: { anchor: 2 } })
    const press = (init: KeyboardEventInit) =>
      view.contentDOM.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
      )
    press({ key: 'Backspace', keyCode: 8 })
    expect(view.state.doc.toString()).toBe('one')
    expect(view.state.selection.main.head).toBe(1)
    const mac = /Mac/.test(navigator.platform)
    press({ key: 's', keyCode: 83, ctrlKey: !mac, metaKey: mac })
    expect(saved).toEqual(['one'])
  })

  test('gutter: false draws no gutters', () => {
    const { view } = mounted({ gutter: false })
    expect(view.dom.querySelector('.cm-gutters')).toBeNull()
  })

  test('unmounting destroys the view', () => {
    const { root, view } = mounted()
    const destroy = vi.spyOn(view, 'destroy')
    root.unmount()
    wrapper = null
    expect(destroy).toHaveBeenCalledOnce()
  })
})
