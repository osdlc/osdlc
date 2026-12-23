/**
 * Vue wrapper tests against happy-dom with a real EditorView: mount
 * lifecycle, two-way doc sync in both directions (loop-free), mode
 * following, outline, cursor line, and disposal.
 */

import assert from 'node:assert/strict'
import { describe, expect, test, vi } from 'vitest'
import { editorCore, editorVue, helpers, vue } from './setup-dom.ts'
import type { EditorPlugin } from '../src/plugin.ts'
import type { EditorMode } from '../src/types.ts'

const { useMarkdownEditor } = editorVue
const { extractOutline, getMode, setMode } = editorCore
const { stubProvider } = helpers
// Dynamic, after `setup-dom.ts`'s registration has landed — see `vim.test.ts`
// for why a static import of a CodeMirror package here would race it.
const { Vim, getCM } = await import('@replit/codemirror-vim')
const { EditorState } = await import('@codemirror/state')
const { markdown, markdownLanguage } = await import('@codemirror/lang-markdown')
const { ensureSyntaxTree, forceParsing, syntaxTree } = await import('@codemirror/language')
const { EditorView } = await import('@codemirror/view')

function mount(initial: string, initialMode: EditorMode = 'live') {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const doc = vue.ref(initial)
  const mode = vue.ref<EditorMode>(initialMode)
  const scope = vue.effectScope()
  const editor = scope.run(() =>
    useMarkdownEditor(vue.ref(host), {
      doc,
      mode,
      options: { provider: stubProvider() },
    }),
  )
  // `run` returns undefined only on a stopped scope; this one was just made.
  assert.ok(editor, 'a fresh effect scope must run its setup')
  return { host, doc, mode, scope, editor }
}

/**
 * The mounted view, narrowed. Most callers below act on it — dispatching a
 * transaction — where optional chaining would silently skip the action and
 * leave a later expectation to fail for the wrong reason.
 */
function viewOf<T>(editor: { view: { value: T | null } }): T {
  const view = editor.view.value
  assert.ok(view, 'mounting must create an EditorView')
  return view
}

describe('useMarkdownEditor', () => {
  test('mounts into the host with the initial document', () => {
    const { editor, scope, host } = mount('# Hello\n\nworld')
    const view = viewOf(editor)
    expect(view.state.doc.toString()).toBe('# Hello\n\nworld')
    expect(host.contains(view.dom)).toBe(true)
    scope.stop()
  })

  test('external doc writes replace the content', async () => {
    const { editor, doc, scope } = mount('one')
    doc.value = 'two'
    await vue.nextTick()
    expect(editor.view.value?.state.doc.toString()).toBe('two')
    scope.stop()
  })

  test('user edits write back to the ref', () => {
    const { editor, doc, scope } = mount('abc')
    viewOf(editor).dispatch({ changes: { from: 3, insert: 'd' } })
    expect(doc.value).toBe('abcd')
    scope.stop()
  })

  test('no update loop: same-value writes never dispatch', async () => {
    const { editor, doc, scope } = mount('stable')
    const view = viewOf(editor)
    let dispatches = 0
    const original = view.dispatch.bind(view)
    ;(view as { dispatch: typeof view.dispatch }).dispatch = (...args) => {
      dispatches++
      original(...(args as Parameters<typeof view.dispatch>))
    }
    doc.value = 'stable'
    await vue.nextTick()
    expect(dispatches).toBe(0)
    // A real change dispatches exactly once — no echo afterwards.
    doc.value = 'changed'
    await vue.nextTick()
    await vue.nextTick()
    expect(dispatches).toBe(1)
    expect(doc.value).toBe('changed')
    scope.stop()
  })

  test('mode ref switches the editor; setMode preserves doc and cursor', async () => {
    const { editor, mode, scope } = mount('# T\n\n**b**')
    const view = viewOf(editor)
    view.dispatch({ selection: { anchor: 4 } })
    expect(getMode(view.state)).toBe('live')

    mode.value = 'source'
    await vue.nextTick()
    expect(getMode(view.state)).toBe('source')
    expect(view.state.doc.toString()).toBe('# T\n\n**b**')
    expect(view.state.selection.main.head).toBe(4)

    setMode(view, 'live')
    expect(getMode(view.state)).toBe('live')
    scope.stop()
  })

  test('vim option reconfigures a live view: a late-arriving true attaches, a later false detaches', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const doc = vue.ref('abc')
    const mode = vue.ref<EditorMode>('live')
    const vimOn = vue.ref(false)
    const scope = vue.effectScope()
    const editor = scope.run(() =>
      useMarkdownEditor(vue.ref(host), {
        doc,
        mode,
        options: {
          provider: stubProvider(),
          get vim() {
            return vimOn.value
          },
        },
      }),
    )
    assert.ok(editor, 'a fresh effect scope must run its setup')
    const view = viewOf(editor)
    // Mounted before the option ever loaded true — the bug this guards
    // against (a saved `vimMode: true` that settings load in after mount).
    expect(editor.vimMode.value).toBeNull()
    expect(getCM(view)).toBeNull()

    vimOn.value = true
    await vue.nextTick()
    expect(editor.vimMode.value).toBe('normal')
    const cm = getCM(view)
    expect(cm).not.toBeNull()
    // Not just the ref: a real, working vim extension on the live view.
    Vim.handleKey(cm!, 'i', 'test')
    expect(cm!.state.vim!.mode).toBe('insert')
    Vim.handleKey(cm!, '<Esc>', 'test')
    expect(cm!.state.vim!.mode).toBe('normal')

    vimOn.value = false
    await vue.nextTick()
    expect(editor.vimMode.value).toBeNull()
    expect(getCM(view)).toBeNull()

    scope.stop()
  })

  test('getOutline walks the tree, cursorLine tracks the selection', () => {
    const { editor, scope } = mount('# One\n\n## Two\n\ntext')
    expect(editor.getOutline()).toEqual([
      { depth: 1, text: 'One', line: 1 },
      { depth: 2, text: 'Two', line: 3 },
    ])
    expect(editor.cursorLine.value).toBe(1)
    viewOf(editor).dispatch({ selection: { anchor: 15 } })
    expect(editor.cursorLine.value).toBe(5)
    scope.stop()
  })

  test('scope disposal destroys the view', () => {
    const { editor, scope } = mount('bye')
    expect(editor.view.value).not.toBeNull()
    scope.stop()
    expect(editor.view.value).toBeNull()
  })

  test('the returned surface is inert after disposal', () => {
    const { editor, scope } = mount('# H\n\ntext')
    scope.stop()
    expect(editor.getOutline()).toEqual([])
    // No view left to focus; the call must be a no-op, not a crash.
    expect(() => editor.focus()).not.toThrow()
  })

  test('an external write does not wedge the sync: a later user edit still writes back', async () => {
    const { editor, doc, scope } = mount('start')
    doc.value = 'replaced'
    await vue.nextTick()
    const view = viewOf(editor)
    expect(view.state.doc.toString()).toBe('replaced')
    view.dispatch({ changes: { from: 8, insert: '!' } })
    expect(doc.value).toBe('replaced!')
    scope.stop()
  })

  test('commands populate on mount and empty on unmount', () => {
    const { editor, scope } = mount('text')
    expect(editor.commands.value.length).toBeGreaterThan(0)
    expect(editor.commands.value.some((command) => command.id === 'format.bold')).toBe(true)
    scope.stop()
    expect(editor.commands.value).toEqual([])
  })

  test('commandStates follow the selection', () => {
    const { editor, scope } = mount('plain **bold** tail')
    const view = viewOf(editor)
    view.dispatch({ selection: { anchor: 10 } })
    expect(editor.commandStates.value['format.bold']?.active).toBe(true)
    view.dispatch({ selection: { anchor: 0 } })
    expect(editor.commandStates.value['format.bold']?.active).toBe(false)
    scope.stop()
    expect(editor.commandStates.value).toEqual({})
    expect(editor.anchors.value).toBeNull()
  })

  test('runCommand edits the doc and syncs the ref; false when unmounted', () => {
    const { editor, doc, scope } = mount('word')
    viewOf(editor).dispatch({ selection: { anchor: 0, head: 4 } })
    expect(editor.runCommand('format.bold')).toBe(true)
    expect(doc.value).toBe('**word**')
    scope.stop()
    expect(editor.runCommand('format.bold')).toBe(false)
  })

  test('outline ref follows document edits', () => {
    const { editor, scope } = mount('# One\n\ntext')
    expect(editor.outline.value).toEqual([{ depth: 1, text: 'One', line: 1 }])
    const view = viewOf(editor)
    view.dispatch({ changes: { from: view.state.doc.length, insert: '\n\n## Two' } })
    expect(editor.outline.value).toEqual([
      { depth: 1, text: 'One', line: 1 },
      { depth: 2, text: 'Two', line: 5 },
    ])
    scope.stop()
    expect(editor.outline.value).toEqual([])
  })

  test('anchors populate on mount with pure context fields', () => {
    const { editor, scope } = mount('a [[Alpha]] b')
    // Seeded at create, before any update fires.
    expect(editor.anchors.value).not.toBeNull()
    viewOf(editor).dispatch({ selection: { anchor: 6 } })
    const anchors = editor.anchors.value
    assert.ok(anchors, 'anchors must be live while mounted')
    expect(anchors.cursor).toEqual({ pos: 6, line: 1 })
    expect(anchors.link?.kind).toBe('wikilink')
    expect(anchors.link?.target).toBe('Alpha')
    scope.stop()
    expect(editor.anchors.value).toBeNull()
  })

  test('modeForced starts null; setOptions and insertAttachments are inert when unmounted', () => {
    const { editor, scope } = mount('small doc')
    expect(editor.modeForced.value).toBeNull()
    expect(() => editor.setOptions({ mermaidTheme: 'dark' })).not.toThrow()
    scope.stop()
    expect(() => editor.setOptions({ mermaidTheme: 'dark' })).not.toThrow()
    expect(() => editor.insertAttachments([])).not.toThrow()
    expect(editor.modeForced.value).toBeNull()
  })
})

describe('the outline of a long note', () => {
  /** Headings well past the 100 000 characters CodeMirror parses ahead of the viewport. */
  const long = (count: number) =>
    Array.from({ length: count }, (_, i) => `# H${i}\n\n${'some text '.repeat(10)}\n`).join('\n')

  test('catches up with every heading, on mount and after an external write', async () => {
    const { editor, doc, scope } = mount(long(2500))
    expect(doc.value.length).toBeGreaterThan(250_000)
    // The first parse covers only the start.
    expect(editor.outline.value.length).toBeLessThan(2500)
    await vi.waitFor(() => expect(editor.outline.value).toHaveLength(2500), 10_000)
    expect(editor.getOutline()).toHaveLength(2500)
    // An edit near the top moves the later headings at once, and keeps them all.
    const view = viewOf(editor)
    view.dispatch({ changes: { from: 0, insert: '# New\n\n' } })
    expect(editor.outline.value).toHaveLength(2501)
    expect(editor.outline.value.at(-1)).toEqual({ depth: 1, text: 'H2499', line: 2499 * 4 + 3 })
    // A deleted heading past the parsed part goes at once.
    const h2000 = view.state.doc.toString().indexOf('# H2000')
    view.dispatch({ changes: { from: h2000, to: h2000 + '# H2000\n'.length } })
    expect(editor.outline.value).toHaveLength(2500)
    expect(editor.outline.value.some(({ text }) => text === 'H2000')).toBe(false)
    // The state itself is not parsed to the end, which would slow each edit.
    expect(syntaxTree(view.state).length).toBeLessThan(view.state.doc.length)
    // Another note takes the place of the first: none of the old headings stay.
    doc.value = long(3000).replaceAll('# H', '# G')
    await vue.nextTick()
    expect(editor.outline.value.every(({ text }) => text.startsWith('G'))).toBe(true)
    await vi.waitFor(() => expect(editor.outline.value).toHaveLength(3000), 10_000)
    scope.stop()
  }, 30_000)

  test('a parse that only advances the tree adds the headings it reached, until all are known', async () => {
    const { editor, scope } = mount(long(2500))
    const view = viewOf(editor)
    const before = editor.outline.value.length
    forceParsing(view, 60_000, 5000)
    expect(editor.outline.value.length).toBeGreaterThan(before)
    await vi.waitFor(() => expect(editor.outline.value).toHaveLength(2500), 10_000)
    // Once complete, more parsing has nothing to add.
    const complete = editor.outline.value
    forceParsing(view, 120_000, 5000)
    expect(editor.outline.value).toBe(complete)
    scope.stop()
  }, 30_000)

  test('stays right through edits that change what is a heading far down', async () => {
    const { editor, scope } = mount(long(2500))
    const view = viewOf(editor)
    /** The outline of the whole document, parsed from scratch. */
    const fresh = () => {
      const { doc } = view.state
      const state = EditorState.create({ doc, extensions: markdown({ base: markdownLanguage }) })
      ensureSyntaxTree(state, doc.length, 10_000)
      return extractOutline(state.update({}).state)
    }
    const settled = async () => {
      // Longer than the pause before a parse, so any stale one would have run.
      await new Promise((resolve) => setTimeout(resolve, 600))
      await vi.waitFor(() => expect(editor.outline.value).toEqual(fresh()), {
        timeout: 10_000,
        interval: 200,
      })
    }
    await vi.waitFor(() => expect(editor.outline.value).toHaveLength(2500), 10_000)
    const at = view.state.doc.toString().indexOf('# H2000')
    // An open fence turns every later heading into code.
    view.dispatch({ changes: { from: at, insert: '```\n' } })
    await settled()
    expect(editor.outline.value).toHaveLength(2000)
    view.dispatch({ changes: { from: at, to: at + 4 } })
    // A second edit while the parse for the first one is due.
    await new Promise((resolve) => setTimeout(resolve, 100))
    view.dispatch({ changes: { from: at, insert: '# Late\n\n' } })
    await settled()
    expect(editor.outline.value).toHaveLength(2501)
    scope.stop()
  }, 30_000)

  test('getOutline is current inside a sync watcher and a host listener', () => {
    const doc = vue.ref('# a')
    const seen: string[] = []
    const scope = vue.effectScope()
    const host = document.createElement('div')
    document.body.append(host)
    const read = () =>
      seen.push(
        editor
          .getOutline()
          .map(({ text }) => text)
          .join(),
      )
    const listener = EditorView.updateListener.of((update) => {
      if (update.docChanged) read()
    })
    const editor = scope.run(() =>
      useMarkdownEditor(vue.ref(host), {
        doc,
        mode: vue.ref<EditorMode>('live'),
        options: {
          provider: stubProvider(),
          plugins: [{ id: 'test.listener', extensions: listener }],
        },
      }),
    )!
    let docSeen = ''
    scope.run(() => {
      vue.watch(doc, read, { flush: 'sync' })
      vue.watch(editor.outline, () => (docSeen = doc.value), { flush: 'sync' })
    })
    viewOf(editor).dispatch({ changes: { from: 3, insert: '\n\n# b' } })
    expect(seen).toEqual(['a,b', 'a,b'])
    // A sync watcher on the outline finds `doc` written already.
    expect(docSeen).toBe('# a\n\n# b')
    scope.stop()
  })

  test.each([
    ['an edit', { changes: { from: 0, insert: '# Auto\n\n' } }, ['Auto', 'a', 'b'], 5],
    ['a cursor move', { selection: { anchor: 7 } }, ['a', 'b'], 3],
    ['nothing', {}, ['a', 'b'], 3],
  ])('a sync `doc` watcher that dispatches %s', (_name, spec, headings, line) => {
    const { editor, doc, scope } = mount('# a')
    const view = viewOf(editor)
    let done = false
    const dispatchOnce = () => {
      if (done) return
      done = true
      view.dispatch(spec)
    }
    scope.run(() => vue.watch(doc, dispatchOnce, { flush: 'sync' }))
    view.dispatch({ changes: { from: 3, insert: '\n\n# b' }, selection: { anchor: 8 } })
    expect(editor.outline.value.map(({ text }) => text)).toEqual(headings)
    expect(editor.outline.value).toEqual(editor.getOutline())
    expect(editor.cursorLine.value).toBe(line)
    scope.stop()
  })

  test('a sync `doc` watcher that closes the editor leaves its state empty', () => {
    const { editor, doc, scope } = mount('# a')
    const view = viewOf(editor)
    vue.watch(doc, () => scope.stop(), { flush: 'sync' })
    view.dispatch({ changes: { from: 3, insert: '\n\n# b' } })
    expect(editor.outline.value).toEqual([])
    expect(editor.commandStates.value).toEqual({})
    expect(editor.anchors.value).toBeNull()
  })

  test('a sync `outline` watcher that edits leaves the cursor line right', () => {
    const { editor, scope } = mount('# a')
    const view = viewOf(editor)
    let done = false
    const insertOnce = () => {
      if (done) return
      done = true
      view.dispatch({ changes: { from: 0, insert: '# Auto\n\n' } })
    }
    scope.run(() => vue.watch(editor.outline, insertOnce, { flush: 'sync' }))
    view.dispatch({ changes: { from: 3, insert: '\n\n# b' }, selection: { anchor: 8 } })
    expect(editor.cursorLine.value).toBe(5)
    expect(editor.outline.value.map(({ text }) => text)).toEqual(['Auto', 'a', 'b'])
    scope.stop()
  })

  /** Mount onto a host element set later, after `watchers` are in place. */
  async function mountWith(
    text: string,
    watchers: (editor: ReturnType<typeof useMarkdownEditor>, stop: () => void) => void,
    plugins: EditorPlugin[] = [],
  ) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const target = vue.shallowRef<HTMLElement | null>(null)
    const doc = vue.ref(text)
    const scope = vue.effectScope()
    const editor = scope.run(() => {
      const mode = vue.ref<EditorMode>('live')
      const made = useMarkdownEditor(target, {
        doc,
        mode,
        options: { provider: stubProvider(), plugins },
      })
      watchers(made, () => scope.stop())
      return made
    })
    assert.ok(editor, 'a fresh effect scope must run its setup')
    target.value = host
    await vue.nextTick()
    return { host, doc, scope, editor }
  }

  test('a sync `view` watcher that edits on mount is followed', async () => {
    const { doc, editor, scope } = await mountWith('# a\n\n# bbbbbbbbbb', (made) => {
      const shorten = () => {
        const view = made.view.value
        view?.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '# x' } })
      }
      vue.watch(made.view, shorten, { flush: 'sync' })
    })
    viewOf(editor).dispatch({ changes: { from: 3, insert: 'abc' } })
    expect(doc.value).toBe('# xabc')
    expect(editor.outline.value.map(({ text }) => text)).toEqual(['xabc'])
    scope.stop()
  })

  test.each(['view', 'commands', 'outline', 'anchors'] as const)(
    'a sync `%s` watcher that closes the editor on mount closes it for good',
    async (name) => {
      const { host, editor } = await mountWith('# a', (made, stop) => {
        const stopOnceOpen = () => {
          if (made.view.value) stop()
        }
        vue.watch(made[name], stopOnceOpen, { flush: 'sync' })
      })
      expect(host.querySelector('.cm-editor')).toBeNull()
      expect(editor.view.value).toBeNull()
      expect(editor.commandStates.value).toEqual({})
      expect(editor.outline.value).toEqual([])
      expect(editor.anchors.value).toBeNull()
    },
  )

  test('a sync `outline` watcher can use the editor on mount', async () => {
    const seen: string[][] = []
    const { scope } = await mountWith('# a\n\n# b', (made) => {
      const read = () => {
        if (made.view.value) seen.push(made.getOutline().map(({ text }) => text))
      }
      vue.watch(made.outline, read, { flush: 'sync' })
    })
    expect(seen).toEqual([['a', 'b']])
    scope.stop()
  })

  test("a host's own listener that edits: `doc` and the outline follow the view", async () => {
    const clearOnCommand = EditorView.updateListener.of(({ view }) => {
      if (!view.state.sliceDoc().includes('/clear')) return
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '# x' } })
    })
    const plugins = [{ id: 'clear', extensions: clearOnCommand }]
    const { doc, editor, scope } = await mountWith('# one\n\n# two', () => {}, plugins)
    const view = viewOf(editor)
    view.dispatch({ changes: { from: view.state.doc.length, insert: '\n/clear' } })
    await vue.nextTick()
    expect(view.state.sliceDoc()).toBe('# x')
    expect(doc.value).toBe('# x')
    view.dispatch({ changes: { from: 3, insert: 'abc' } })
    expect(doc.value).toBe('# xabc')
    expect(editor.outline.value.map(({ text }) => text)).toEqual(['xabc'])
    scope.stop()
  })

  test("a host's own listener that moves the cursor keeps the outline complete", async () => {
    const toStart = EditorView.updateListener.of(({ docChanged, view }) => {
      if (docChanged) view.dispatch({ selection: { anchor: 0 } })
    })
    const plugins = [{ id: 'to-start', extensions: toStart }]
    const { editor, scope } = await mountWith(long(2500), () => {}, plugins)
    await vi.waitFor(() => expect(editor.outline.value).toHaveLength(2500), 5000)
    viewOf(editor).dispatch({ changes: { from: 0, insert: '# New\n\n' } })
    expect(editor.outline.value).toHaveLength(2501)
    scope.stop()
  })

  test("a host's own listener that closes the editor leaves the outline empty", async () => {
    let close = () => {}
    const onEdit = EditorView.updateListener.of(({ docChanged }) => {
      if (docChanged) close()
    })
    const plugins = [{ id: 'close', extensions: onEdit }]
    const { editor, scope } = await mountWith(long(2500), () => {}, plugins)
    close = () => scope.stop()
    viewOf(editor).dispatch({ changes: { from: 0, insert: 'x' } })
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(editor.outline.value).toEqual([])
  })

  test('stops when the editor goes away before the parse is done', async () => {
    const { editor, scope } = mount(long(2500))
    scope.stop()
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(editor.outline.value).toEqual([])
  })
})
