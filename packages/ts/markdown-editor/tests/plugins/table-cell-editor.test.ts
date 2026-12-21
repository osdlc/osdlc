/**
 * The nested table cell editor: keyboard routing, read-only views,
 * and how an open cell handles typing, pastes, outer edits and widget rebuilds.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { afterEach, describe, expect, test } = await import('vitest')
const { EditorView, keymap, runScopeHandlers } = await import('@codemirror/view')
const { Compartment, EditorSelection, EditorState, StateEffect } = await import('@codemirror/state')
const { cellRangeSpec, tableAt } = await import('../../src/plugins/table-range.ts')
const { commandScope, commandStates, findCommand, runCommand } =
  await import('../../src/commands/catalogue.ts')
const { anchorContext } = await import('../../src/anchors.ts')
const { activeCellEditor, cellEditorOpen, closeCellEditor, normalizeKey } =
  await import('../../src/plugins/table-cell-editor.ts')
const { redrawEffect } = await import('../../src/state.ts')
const { tableHtmlCache } = await import('../../src/plugins/table-model.ts')
const { makeState } = await import('../helpers.ts')

type EditorStateType = import('@codemirror/state').EditorState
type EditorViewType = import('@codemirror/view').EditorView
type MakeStateOptions = import('../helpers.ts').MakeStateOptions

const DOC = 'before\n\n| a | b |\n| --- | --- |\n| c | d |\n\nafter'
const IN_D = DOC.indexOf('d |')
const AFTER_TABLE = DOC.indexOf('\n\nafter') + 1

/**
 * Whether CodeMirror reads `Mod` as Meta. Probed, not read off `navigator`:
 * CodeMirror fixed its platform when first imported, which in a full run may
 * precede this file's happy-dom.
 */
const MAC = (() => {
  let hit = false
  const probe = new EditorView({
    extensions: keymap.of([{ key: 'Mod-q', run: () => (hit = true) }]),
  })
  runScopeHandlers(probe, new KeyboardEvent('keydown', { key: 'q', metaKey: true }), 'editor')
  probe.destroy()
  return hit
})()
const PLATFORM = MAC ? 'mac' : 'linux'

const views: EditorViewType[] = []

afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
})

function mount(state: EditorStateType): EditorViewType {
  const view = new EditorView({ state, parent: document.body })
  views.push(view)
  view.dispatch({ effects: redrawEffect.of(null) })
  return view
}

/** Mount `DOC` in cell editing and open the cell editor on the rendered cell `text`. */
function openCell(text: string, overrides: MakeStateOptions['overrides'] = {}) {
  const view = mount(
    makeState(DOC, { selection: 0, overrides: { tableEditing: 'cell', ...overrides } }),
  )
  const target = Array.from(
    view.dom.querySelectorAll('.cm-table-widget th, .cm-table-widget td'),
  ).find((cell) => cell.textContent === text)!
  target.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }))
  const inner = activeCellEditor(view)
  if (!inner) throw new Error(`no cell editor on ${text}`)
  // No layout: the click lands at 0. Start at the text end, as a real click past it does.
  inner.dispatch({ selection: EditorSelection.cursor(inner.state.doc.length) })
  return { view, inner }
}

/**
 * Set the cell selection. Blurred first: happy-dom fires `selectionchange`
 * synchronously when a focused view writes a range, re-entering its update.
 */
function select(inner: EditorViewType, from: number, to: number): void {
  inner.contentDOM.blur()
  inner.dispatch({ selection: EditorSelection.single(from, to) })
}

/** A keydown for `key` with the platform's Mod modifier when `mod`. */
function keydown(key: string, mod = false, shift = false): KeyboardEvent {
  return new KeyboardEvent('keydown', {
    key,
    metaKey: mod && MAC,
    ctrlKey: mod && !MAC,
    shiftKey: shift,
    bubbles: true,
    cancelable: true,
  })
}

function press(view: EditorViewType, key: string, mod = false, shift = false): boolean {
  return runScopeHandlers(view, keydown(key, mod, shift), 'editor')
}

/** Bindings in `view`'s keymap claiming `key`. */
function bindingsFor(view: EditorViewType, key: string) {
  const want = normalizeKey(key, PLATFORM)
  return view.state
    .facet(keymap)
    .flat()
    .filter((binding) => {
      const name = binding[PLATFORM] || binding.key
      return name !== undefined && binding.run && normalizeKey(name, PLATFORM) === want
    })
}

describe('command scope', () => {
  test("an absent scope reads as 'document'", () => {
    expect(commandScope({ id: 'x', label: 'X', group: 'editor', run: () => true })).toBe('document')
  })

  test('built-in commands carry their scope', () => {
    const state = makeState('')
    const scopes = Object.fromEntries(
      [
        'format.bold',
        'link.insert',
        'heading.1',
        'insert.table',
        'editor.save',
        'table.row.delete',
      ].map((id) => [id, commandScope(findCommand(state, id)!)]),
    )
    expect(scopes).toEqual({
      'format.bold': 'inline',
      'link.insert': 'inline',
      'heading.1': 'block',
      'insert.table': 'block',
      'editor.save': 'document',
      'table.row.delete': 'document',
    })
  })
})

describe('derived inner keymap', () => {
  test('outer-only keys are forwarded; navigation and inline keys are not', () => {
    const { inner } = openCell('d')
    // One forwarder each, from the outer view.
    expect(bindingsFor(inner, 'Mod-s')).toHaveLength(1)
    expect(bindingsFor(inner, 'Mod-f')).toHaveLength(1)
    // Owned by the cell: navigation alone, the inline chord alone.
    expect(bindingsFor(inner, 'Tab')).toHaveLength(1)
    expect(bindingsFor(inner, 'Mod-b')).toHaveLength(1)
    // Italic, then editorDefaultKeymap's selectParentSyntax; neither outer binding.
    expect(bindingsFor(inner, 'Mod-i')).toHaveLength(2)
    // Text editing comes from editorDefaultKeymap, never the outer view.
    expect(bindingsFor(inner, 'Backspace')).toHaveLength(1)
    expect(bindingsFor(inner, 'Ctrl-Space')).toHaveLength(0)
  })

  test('Mod-/ is bound in neither the cell nor the outer view, so it reaches the app', () => {
    const { view, inner } = openCell('d')
    expect(bindingsFor(view, 'Mod-/')).toHaveLength(0)
    expect(bindingsFor(inner, 'Mod-/')).toHaveLength(0)
    expect(press(inner, '/', true)).toBe(false)
  })

  test('Mod-s in a cell runs the outer save', () => {
    const saved: string[] = []
    const { inner } = openCell('d', { onSave: (text) => saved.push(text) })
    expect(press(inner, 's', true)).toBe(true)
    expect(saved).toEqual([DOC])
  })

  test('Mod-b in a cell wraps the cell selection', () => {
    const { view, inner } = openCell('d')
    select(inner, 0, 1)
    expect(press(inner, 'b', true)).toBe(true)
    expect(inner.state.doc.toString()).toBe('**d**')
    expect(view.state.doc.toString()).toBe(DOC.replace('| d |', '| **d** |'))
  })

  test('Mod-z in a cell undoes on the outer view', () => {
    const { view, inner } = openCell('d')
    inner.dispatch({ changes: { from: 1, insert: 'x' }, userEvent: 'input.type' })
    expect(view.state.doc.toString()).toBe(DOC.replace('| d |', '| dx |'))
    expect(press(inner, 'z', true)).toBe(true)
    expect(view.state.doc.toString()).toBe(DOC)
    expect(inner.state.doc.toString()).toBe('d')
  })

  test('a keydown in a cell bubbles to the document', () => {
    const { inner } = openCell('d')
    const seen: string[] = []
    const listener = (event: KeyboardEvent) => seen.push(event.key)
    document.addEventListener('keydown', listener)
    try {
      inner.contentDOM.dispatchEvent(keydown('s', true))
      inner.contentDOM.dispatchEvent(keydown('x'))
    } finally {
      document.removeEventListener('keydown', listener)
    }
    expect(seen).toEqual(['s', 'x'])
  })
})

describe('commands while a cell is open', () => {
  test('block commands are disabled; inline, save and table commands stay enabled', () => {
    const { view } = openCell('d', { onSave: () => {} })
    expect(cellEditorOpen(view.state)).toBe(true)
    const states = commandStates(view.state)
    expect(states['heading.1']!.enabled).toBe(false)
    expect(states['list.bullet']!.enabled).toBe(false)
    expect(states['insert.table']!.enabled).toBe(false)
    expect(states['format.bold']!.enabled).toBe(true)
    expect(states['editor.save']!.enabled).toBe(true)
    expect(states['table.row.delete']!.enabled).toBe(true)
    expect(runCommand(view, 'list.bullet')).toBe(false)
    expect(view.state.doc.toString()).toBe(DOC)

    closeCellEditor(view)
    expect(cellEditorOpen(view.state)).toBe(false)
    expect(commandStates(view.state)['heading.1']!.enabled).toBe(true)
  })

  test('an inline command run by id acts on the cell selection', () => {
    const { view, inner } = openCell('d')
    select(inner, 0, 1)
    expect(runCommand(view, 'format.italic')).toBe(true)
    expect(view.state.doc.toString()).toBe(DOC.replace('| d |', '| *d* |'))
  })

  test('the outer selection mirrors the cell selection', () => {
    const { view, inner } = openCell('d')
    select(inner, 0, 1)
    expect(view.state.selection.main.from).toBe(IN_D)
    expect(view.state.selection.main.to).toBe(IN_D + 1)
    expect(anchorContext(view.state).selection).toEqual({ from: IN_D, to: IN_D + 1 })
  })

  test('a structural command keeps the cell editor on its cell', () => {
    const { view } = openCell('d')
    expect(runCommand(view, 'table.col.insert-left')).toBe(true)
    expect(activeCellEditor(view)?.state.doc.toString()).toBe('d')
  })
})

describe('arrow-key cell navigation', () => {
  test('ArrowRight at the cell end moves to the next cell start', () => {
    const { view, inner } = openCell('c')
    expect(press(inner, 'ArrowRight')).toBe(true)
    const next = activeCellEditor(view)!
    expect(next.state.doc.toString()).toBe('d')
    expect(next.state.selection.main.head).toBe(0)
  })

  test('ArrowLeft inside the text moves the cursor, not the cell', () => {
    const { view, inner } = openCell('d')
    expect(press(inner, 'ArrowLeft')).toBe(true)
    expect(activeCellEditor(view)).toBe(inner)
    expect(inner.state.selection.main.head).toBe(0)
    expect(press(inner, 'ArrowLeft')).toBe(true)
    expect(activeCellEditor(view)!.state.doc.toString()).toBe('c')
  })

  test('ArrowDown and ArrowUp keep the column', () => {
    const { view, inner } = openCell('b')
    expect(press(inner, 'ArrowDown')).toBe(true)
    expect(activeCellEditor(view)!.state.doc.toString()).toBe('d')
    expect(press(activeCellEditor(view)!, 'ArrowUp')).toBe(true)
    expect(activeCellEditor(view)!.state.doc.toString()).toBe('b')
  })

  test('ArrowDown on the last row leaves the table below', () => {
    const { view, inner } = openCell('d')
    expect(press(inner, 'ArrowDown')).toBe(true)
    expect(activeCellEditor(view)).toBeNull()
    expect(view.state.selection.main.head).toBe(AFTER_TABLE)
  })

  test('ArrowUp on the header leaves the table above', () => {
    const { view, inner } = openCell('a')
    expect(press(inner, 'ArrowUp')).toBe(true)
    expect(activeCellEditor(view)).toBeNull()
    expect(view.state.selection.main.head).toBe('before\n'.length)
  })
})

describe('arrow-key navigation past a row longer than the header', () => {
  const LONG = 'x\n\n| a | b |\n| --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 |\n\ny'

  function openOn(text: string, at: 'start' | 'end') {
    const view = mount(makeState(LONG, { selection: 0, overrides: { tableEditing: 'cell' } }))
    const target = Array.from(
      view.dom.querySelectorAll('.cm-table-widget th, .cm-table-widget td'),
    ).find((cell) => cell.textContent === text)!
    target.dispatchEvent(
      new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }),
    )
    const inner = activeCellEditor(view)!
    inner.dispatch({
      selection: EditorSelection.cursor(at === 'start' ? 0 : inner.state.doc.length),
    })
    return { view, inner }
  }

  test("ArrowLeft from a row's first cell lands on the previous row's last rendered cell", () => {
    const { view, inner } = openOn('4', 'start')
    expect(press(inner, 'ArrowLeft')).toBe(true)
    expect(cellEditorOpen(view.state)).toBe(true)
    expect(activeCellEditor(view)!.state.doc.toString()).toBe('2')
  })

  test('ArrowRight from the last rendered cell moves to the next row', () => {
    const { view, inner } = openOn('2', 'end')
    expect(press(inner, 'ArrowRight')).toBe(true)
    expect(cellEditorOpen(view.state)).toBe(true)
    expect(activeCellEditor(view)!.state.doc.toString()).toBe('4')
  })
})

describe('emptying the first cell of a row with no opening pipe', () => {
  const PIPELESS = 'before\n\na | b\n--- | ---\nc | d\n\nafter'

  function mountPipeless() {
    return mount(makeState(PIPELESS, { selection: 0, overrides: { tableEditing: 'cell' } }))
  }

  test('Delete over the cell range keeps the row in its columns', () => {
    const view = mountPipeless()
    view.dispatch(
      cellRangeSpec(
        view.state,
        tableAt(view.state, PIPELESS.indexOf('a |'))!,
        { row: 1, col: 0 },
        { row: 1, col: 0 },
      ),
    )
    expect(press(view, 'Delete')).toBe(true)
    expect(view.state.doc.toString()).toBe('before\n\na | b\n--- | ---\n| | d\n\nafter')
    const cells = view.dom.querySelectorAll('.cm-table-widget tr')[1]!.children
    expect(Array.from(cells, (cell) => cell.textContent)).toEqual(['', 'd'])
  })

  test('deleting the text in the cell editor keeps the row and the editor', () => {
    const view = mountPipeless()
    const target = Array.from(view.dom.querySelectorAll('.cm-table-widget td')).find(
      (cell) => cell.textContent === 'c',
    )!
    target.dispatchEvent(
      new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }),
    )
    const inner = activeCellEditor(view)!
    inner.dispatch({ changes: { from: 0, to: inner.state.doc.length }, userEvent: 'delete' })
    expect(view.state.doc.toString()).toBe('before\n\na | b\n--- | ---\n| | d\n\nafter')
    expect(cellEditorOpen(view.state)).toBe(true)
    expect(activeCellEditor(view)).toBe(inner)
    inner.dispatch({
      changes: { from: 0, insert: 'x' },
      selection: EditorSelection.cursor(1),
      userEvent: 'input.type',
    })
    // The typed text lands in that cell, whichever side of its pad space.
    expect(view.state.doc.toString()).toMatch(/\n--- \| ---\n\| ?x ?\| d\n/)
  })
})

describe('vim', () => {
  test('Escape from a cell leaves the outer view in normal mode', async () => {
    const { Vim, getCM } = await import('@replit/codemirror-vim')
    const { view, inner } = openCell('d', { vim: true })
    const cm = getCM(view)!
    Vim.handleKey(cm, 'i', 'test')
    expect(cm.state.vim!.insertMode).toBe(true)
    expect(press(inner, 'Escape')).toBe(true)
    expect(activeCellEditor(view)).toBeNull()
    expect(cm.state.vim!.insertMode).toBe(false)
  })
})

describe('read-only views', () => {
  function cellEl(view: EditorViewType, text: string): Element {
    return Array.from(view.dom.querySelectorAll('.cm-table-widget th, .cm-table-widget td')).find(
      (cell) => cell.textContent === text,
    )!
  }

  function click(target: Element): void {
    target.dispatchEvent(
      new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }),
    )
    target.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true, cancelable: true }))
  }

  test('a click opens no cell editor and changes nothing', () => {
    const view = mount(
      makeState(DOC, { selection: 0, overrides: { tableEditing: 'cell', readOnly: true } }),
    )
    click(cellEl(view, 'd'))
    expect(activeCellEditor(view)).toBeNull()
    expect(cellEditorOpen(view.state)).toBe(false)
    expect(view.state.selection.main.head).toBe(0)
    expect(view.state.doc.toString()).toBe(DOC)
  })

  test('a view made read-only closes its open cell editor', async () => {
    const lock = new Compartment()
    const { view } = openCell('d')
    view.dispatch({ effects: StateEffect.appendConfig.of(lock.of([])) })
    expect(activeCellEditor(view)).not.toBeNull()
    view.dispatch({ effects: lock.reconfigure(EditorState.readOnly.of(true)) })
    expect(activeCellEditor(view)).toBeNull()
    await Promise.resolve()
    expect(cellEditorOpen(view.state)).toBe(false)
  })

  test('a non-editable view opens no editor from the head either', () => {
    const lock = new Compartment()
    const view = mount(makeState(DOC, { selection: IN_D, overrides: { tableEditing: 'cell' } }))
    view.dispatch({ effects: StateEffect.appendConfig.of(lock.of(EditorView.editable.of(false))) })
    click(cellEl(view, 'd'))
    expect(activeCellEditor(view)).toBeNull()
  })

  test('a range in a read-only view copies but never deletes, pastes or types over', () => {
    const view = mount(
      makeState(DOC, { selection: 0, overrides: { tableEditing: 'cell', readOnly: true } }),
    )
    const state = view.state
    view.dispatch(
      cellRangeSpec(
        state,
        tableAt(state, DOC.indexOf('| a'))!,
        { row: 0, col: 0 },
        { row: 1, col: 1 },
      ),
    )
    expect(press(view, 'Delete')).toBe(true)
    expect(press(view, 'Backspace')).toBe(true)
    const paste = new DataTransfer()
    paste.setData('text/plain', 'x\ty')
    view.contentDOM.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: paste, bubbles: true, cancelable: true }),
    )
    const cut = new DataTransfer()
    view.contentDOM.dispatchEvent(
      new ClipboardEvent('cut', { clipboardData: cut, bubbles: true, cancelable: true }),
    )
    expect(cut.getData('text/plain')).toBe('a\tb\nc\td')
    expect(view.state.doc.toString()).toBe(DOC)
  })
})

describe('a trailing backslash in a cell', () => {
  /** Mount `doc` in cell editing and open the cell showing `text`, cursor at its end. */
  function openIn(doc: string, text: string) {
    const view = mount(makeState(doc, { selection: 0, overrides: { tableEditing: 'cell' } }))
    const target = Array.from(
      view.dom.querySelectorAll('.cm-table-widget th, .cm-table-widget td'),
    ).find((cell) => cell.textContent === text)!
    target.dispatchEvent(
      new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }),
    )
    const inner = activeCellEditor(view)!
    inner.dispatch({ selection: EditorSelection.cursor(inner.state.doc.length) })
    return { view, inner }
  }

  function type(inner: EditorViewType, text: string): void {
    const at = inner.state.selection.main.head
    inner.dispatch({
      changes: { from: at, insert: text },
      selection: EditorSelection.cursor(at + text.length),
      userEvent: 'input.type',
    })
  }

  test('typed before a tight closing pipe, it gets a pad space and the cells stay apart', () => {
    const doc = 'x\n\n|a|b|\n|-|-|\n|c|d|\n\ny'
    const { view, inner } = openIn(doc, 'c')
    type(inner, '\\')
    expect(view.state.doc.toString()).toBe(doc.replace('|c|d|', '|c\\ |d|'))
    expect(inner.state.doc.toString()).toBe('c\\')
    expect(view.dom.querySelectorAll('.cm-table-widget tr')[1]!.children).toHaveLength(2)
    type(inner, 'z')
    expect(view.state.doc.toString()).toBe(doc.replace('|c|d|', '|c\\z |d|'))
    expect(inner.state.doc.toString()).toBe('c\\z')
  })

  test('typed at the end of a cell with a space only on the left', () => {
    const doc = 'x\n\n| a | b|\n| --- | ---|\n| c | d|\n\ny'
    const { view, inner } = openIn(doc, 'd')
    type(inner, '\\')
    expect(view.state.doc.toString()).toBe(doc.replace('| d|', '| d\\ |'))
    expect(inner.state.doc.toString()).toBe('d\\')
  })

  test('a cell with a pad already needs none', () => {
    const { view, inner } = openIn(DOC, 'c')
    type(inner, '\\')
    expect(view.state.doc.toString()).toBe(DOC.replace('| c |', '| c\\ |'))
  })
})

describe('a widget rebuilt without a doc change', () => {
  test('an option that rebuilds the widget keeps the cell editor in its cell', async () => {
    const { setOptions } = await import('../../src/options.ts')
    const { view, inner } = openCell('d')
    const before = view.dom.querySelector('.cm-table-widget')
    setOptions(view, { tableControls: false })
    const after = view.dom.querySelector('.cm-table-widget')!
    expect(after).not.toBe(before)
    expect(activeCellEditor(view)).toBe(inner)
    expect(inner.dom.isConnected).toBe(true)
    expect(inner.dom.closest('td') as Element | null).toBe(
      after.querySelectorAll('tr')[1]!.children[1]!,
    )
    expect(cellEditorOpen(view.state)).toBe(true)
    inner.dispatch({ changes: { from: 1, insert: 'x' }, userEvent: 'input.type' })
    expect(view.state.doc.toString()).toBe(DOC.replace('| d |', '| dx |'))
  })
})

describe('a same-shape change around the open cell', () => {
  test('a row deleted above and one added below move the editor with its cell', () => {
    const doc = 'before\n\n| a | b |\n| --- | --- |\n| c | d |\n| e | f |\n\nafter'
    const view = mount(makeState(doc, { selection: 0, overrides: { tableEditing: 'cell' } }))
    const target = Array.from(view.dom.querySelectorAll('.cm-table-widget td')).find(
      (cell) => cell.textContent === 'f',
    )!
    target.dispatchEvent(
      new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }),
    )
    const inner = activeCellEditor(view)!
    const widget = view.dom.querySelector('.cm-table-widget')!
    const rowC = doc.indexOf('| c | d |\n')
    const endE = doc.indexOf('| e | f |') + '| e | f |'.length
    view.dispatch({
      changes: [
        { from: rowC, to: rowC + '| c | d |\n'.length },
        { from: endE, insert: '\n| g | h |' },
      ],
    })
    expect(view.dom.querySelector('.cm-table-widget')).toBe(widget)
    const rows = widget.querySelectorAll('tr')
    expect(activeCellEditor(view)).toBe(inner)
    expect(inner.dom.closest('td') as Element | null).toBe(rows[1]!.children[1]!)
    expect(rows[1]!.children[1]!.classList.contains('cm-table-cell-editing')).toBe(true)
    expect(rows[2]!.children[1]!.classList.contains('cm-table-cell-editing')).toBe(false)
    expect(Array.from(rows[2]!.children, (cell) => cell.textContent)).toEqual(['g', 'h'])
    expect(rows[1]!.children[0]!.textContent).toBe('e')
    inner.dispatch({ changes: { from: 1, insert: 'x' }, userEvent: 'input.type' })
    expect(view.state.doc.toString()).toContain('| e | fx |\n| g | h |')
  })
})

describe('pasting non-tabular text into a cell', () => {
  const cases: [string, string][] = [
    ['\tfoo()\n\tbar()', '| c\tfoo() \tbar() | d |'],
    ['ls | grep a\ncat b | wc', '| cls \\| grep a cat b \\| wc | d |'],
  ]
  for (const [text, row] of cases) {
    test(`${JSON.stringify(text)} is cell text and touches no neighbour`, () => {
      const { view, inner } = openCell('c')
      const data = new DataTransfer()
      data.setData('text/plain', text)
      inner.contentDOM.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
      expect(view.state.doc.toString()).toBe(DOC.replace('| c | d |', row))
      expect(activeCellEditor(view)).toBe(inner)
    })
  }
})

describe('rendering while a cell is typed in', () => {
  test('a keystroke renders no table; closing the cell renders it once', () => {
    const { view, inner } = openCell('c')
    const widget = view.dom.querySelector('.cm-table-widget')!
    const other = widget.querySelectorAll('tr')[1]!.children[1]!
    tableHtmlCache.clear()
    for (const ch of 'xyz') {
      const end = inner.state.doc.length
      inner.dispatch({ changes: { from: end, insert: ch }, userEvent: 'input.type' })
    }
    expect(view.state.doc.toString()).toBe(DOC.replace('| c |', '| cxyz |'))
    expect(tableHtmlCache.size).toBe(0)
    expect(view.dom.querySelector('.cm-table-widget')).toBe(widget)
    expect(widget.querySelectorAll('tr')[1]!.children[1]).toBe(other)
    closeCellEditor(view)
    expect(tableHtmlCache.size).toBe(1)
    expect(widget.querySelectorAll('tr')[1]!.children[0]!.textContent).toBe('cxyz')
  })

  test('an outer edit to another cell still renders while a cell is open', () => {
    const { view } = openCell('c')
    const at = DOC.indexOf('b |')
    view.dispatch({ changes: { from: at, to: at + 1, insert: 'B' } })
    const widget = view.dom.querySelector('.cm-table-widget')!
    expect(widget.querySelectorAll('tr')[0]!.children[1]!.textContent).toBe('B')
  })
})

describe('the outer selection inside a table with no cell editor', () => {
  /** Let a microtask-deferred dispatch run. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  const rendered = (view: EditorViewType) => view.dom.querySelector('.cm-table-widget') !== null

  test('a vim motion into the table shows its source, so a change is visible', async () => {
    const { Vim, getCM } = await import('@replit/codemirror-vim')
    const view = mount(
      makeState(DOC, { selection: 0, overrides: { tableEditing: 'cell', vim: true } }),
    )
    const cm = getCM(view)!
    Vim.handleKey(cm, 'w', 'test')
    Vim.handleKey(cm, 'w', 'test')
    await settle()
    expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe('| a | b |')
    expect(activeCellEditor(view)).toBeNull()
    expect(cm.state.vim!.insertMode).toBe(false)
    expect(rendered(view)).toBe(false)
    expect(view.dom.querySelector('.cm-table-line')).not.toBeNull()
  })

  test('undo that puts the head back in a cell shows the source', async () => {
    const { undo } = await import('@codemirror/commands')
    const { view, inner } = openCell('d')
    inner.dispatch({ changes: { from: 1, insert: 'x' }, userEvent: 'input.type' })
    expect(press(inner, 'Escape')).toBe(true)
    await settle()
    expect(rendered(view)).toBe(true)
    undo(view)
    await settle()
    expect(view.state.doc.toString()).toBe(DOC)
    expect(activeCellEditor(view)).toBeNull()
    expect(rendered(view)).toBe(false)
  })

  test('Tab from an outer cursor in the table shows the source', async () => {
    const view = mount(makeState(DOC, { selection: IN_D - 4, overrides: { tableEditing: 'cell' } }))
    expect(press(view, 'Tab')).toBe(true)
    await settle()
    expect(view.state.selection.main.head).toBe(IN_D)
    expect(activeCellEditor(view)).toBeNull()
    expect(rendered(view)).toBe(false)
  })

  test('leaving the table renders it again; a click then opens a cell editor', async () => {
    const view = mount(makeState(DOC, { selection: IN_D, overrides: { tableEditing: 'cell' } }))
    view.dispatch({ selection: EditorSelection.cursor(IN_D - 4) })
    await settle()
    expect(rendered(view)).toBe(false)
    view.dispatch({ selection: EditorSelection.cursor(0) })
    await settle()
    expect(rendered(view)).toBe(true)
    const target = Array.from(view.dom.querySelectorAll('.cm-table-widget td')).find(
      (cell) => cell.textContent === 'd',
    )!
    target.dispatchEvent(
      new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }),
    )
    await settle()
    expect(activeCellEditor(view)?.state.doc.toString()).toBe('d')
    expect(rendered(view)).toBe(true)
  })

  test('cell-to-cell navigation keeps the table rendered', async () => {
    const { view, inner } = openCell('c')
    expect(press(inner, 'Tab')).toBe(true)
    await settle()
    expect(activeCellEditor(view)?.state.doc.toString()).toBe('d')
    expect(press(activeCellEditor(view)!, 'ArrowUp')).toBe(true)
    await settle()
    expect(activeCellEditor(view)?.state.doc.toString()).toBe('b')
    expect(rendered(view)).toBe(true)
  })
})
