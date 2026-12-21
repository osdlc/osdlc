/**
 * Contract tests for the editor plugin system: compile ordering, duplicate
 * detection, claims, omit, host-vs-builtin handler order, host syntax,
 * keymap/theme installation, and the facet round-trip.
 */

import { describe, expect, test } from 'vitest'
import { syntaxTree } from '@codemirror/language'
import { EditorView, keymap, WidgetType } from '@codemirror/view'
import type { MarkdownConfig } from '@lezer/markdown'
import { insertLink, saveDocument, toggleBold, toggleItalic } from '../src/commands.ts'
import { allCommands } from '../src/commands/catalogue.ts'
import { compilePlugins, defineEditorPlugin, pluginsFacet } from '../src/plugin.ts'
import { BUILTIN_PLUGINS } from '../src/plugins/index.ts'
import { tagsPlugin } from '../src/plugins/tags.ts'
import { inlineDecorations, makeState, makeStateWithPlugins } from './helpers.ts'

const BUILTIN_IDS = [
  'core.headings',
  'core.emphasis',
  'core.inline-code',
  'core.wikilinks',
  'core.embeds',
  'core.links',
  'core.tags',
  'core.tasks',
  'core.lists',
  'core.hr',
  'core.callouts',
  'core.tables',
  'core.math',
  'core.mermaid',
  'core.code-fences',
  'core.html-blocks',
  'core.slash',
  'core.attachments',
  'core.editor',
]

describe('compilePlugins', () => {
  test('orders by prec (highest first) then registration order, stably', () => {
    const compiled = compilePlugins([
      defineEditorPlugin({ id: 'a.default-1' }),
      defineEditorPlugin({ id: 'b.low', prec: 'low' }),
      defineEditorPlugin({ id: 'c.high', prec: 'high' }),
      defineEditorPlugin({ id: 'd.default-2', prec: 'default' }),
      defineEditorPlugin({ id: 'e.highest', prec: 'highest' }),
      defineEditorPlugin({ id: 'f.lowest', prec: 'lowest' }),
      defineEditorPlugin({ id: 'g.high-2', prec: 'high' }),
    ])
    expect(compiled.plugins.map((p) => p.id)).toEqual([
      'e.highest',
      'c.high',
      'g.high-2',
      'a.default-1',
      'd.default-2',
      'b.low',
      'f.lowest',
    ])
  })

  test('a duplicate id throws an Error naming the id', () => {
    const make = () =>
      compilePlugins([
        defineEditorPlugin({ id: 'dup.plugin' }),
        defineEditorPlugin({ id: 'dup.plugin' }),
      ])
    expect(make).toThrow(Error)
    expect(make).toThrow(/dup\.plugin/)
  })

  test('omit drops plugins before the duplicate check', () => {
    const compiled = compilePlugins(
      [defineEditorPlugin({ id: 'dup.plugin' }), defineEditorPlugin({ id: 'dup.plugin' })],
      ['dup.plugin'],
    )
    expect(compiled.plugins).toHaveLength(0)
  })
})

describe('claim/claimed across plugins', () => {
  const claimer = defineEditorPlugin({
    id: 'host.claimer',
    inline: {
      StrongEmphasis: (ref, cx) => {
        cx.claim(ref.from, ref.to)
      },
    },
  })
  const marker = defineEditorPlugin({
    id: 'host.marker',
    inline: {
      Emphasis: (ref, cx) => {
        if (cx.claimed(ref.from, ref.to)) return
        cx.mark(ref.from, ref.to, 'host-claim-probe')
      },
    },
  })

  test("a range claimed by plugin A makes plugin B's handler inside it skip", () => {
    const state = makeStateWithPlugins('**a *b* c**\n\nx', [claimer, marker], { selection: 13 })
    const classes = inlineDecorations(state).map((d) => d.class)
    expect(classes).not.toContain('host-claim-probe')
  })

  test('without the claim the same handler decorates', () => {
    const state = makeStateWithPlugins('**a *b* c**\n\nx', [marker], { selection: 13 })
    const classes = inlineDecorations(state).map((d) => d.class)
    expect(classes).toContain('host-claim-probe')
  })
})

describe('omitting a built-in', () => {
  const doc = '> [!note] Title\n> body\n\nx'

  test('core.callouts decorates a callout by default', () => {
    const state = makeState(doc, { selection: 24 })
    const classes = inlineDecorations(state).map((d) => d.class ?? '')
    expect(classes.some((c) => c.includes('cm-callout'))).toBe(true)
  })

  test("omit: ['core.callouts'] removes the plugin and its decorations", () => {
    const state = makeState(doc, { selection: 24, overrides: { omit: ['core.callouts'] } })
    expect(state.facet(pluginsFacet).plugins.map((p) => p.id)).not.toContain('core.callouts')
    const classes = inlineDecorations(state).map((d) => d.class ?? '')
    expect(classes.some((c) => c.includes('cm-callout'))).toBe(false)
  })
})

describe("omit removes a plugin's commands and their chords together", () => {
  // Chords derive from the command catalogue (keys.ts), so this must hold by
  // construction. Checked by run identity, not key presence: defaultKeymap
  // legitimately binds some of the same keys.
  function boundRuns(state: ReturnType<typeof makeState>) {
    return state
      .facet(keymap)
      .flat()
      .map((binding) => binding.run)
  }

  test('by default core.emphasis contributes format.bold and its Mod-b binding', () => {
    const state = makeState('x')
    expect(state.facet(pluginsFacet).commands.some((c) => c.id === 'format.bold')).toBe(true)
    expect(boundRuns(state)).toContain(toggleBold)
    expect(boundRuns(state)).toContain(toggleItalic)
  })

  test("omit: ['core.emphasis'] drops the commands AND the chords", () => {
    const state = makeState('x', { overrides: { omit: ['core.emphasis'] } })
    const ids = state.facet(pluginsFacet).commands.map((c) => c.id)
    expect(ids).not.toContain('format.bold')
    expect(ids).not.toContain('format.italic')
    expect(boundRuns(state)).not.toContain(toggleBold)
    expect(boundRuns(state)).not.toContain(toggleItalic)
  })
})

describe('host handler order relative to a built-in', () => {
  // The dispatcher runs a node's handlers in compiled-list order (the enter
  // loop in decorations.ts), so the `inline` map's order IS execution order.
  // Decoration order can't stand in for it: equal-range marks come back from
  // the RangeSet in reversed insertion order.
  function handlerIndexes(prec?: 'high') {
    const hostHandler = () => {}
    const host = defineEditorPlugin({
      id: 'host.tag-probe',
      ...(prec ? { prec } : {}),
      inline: { HashTag: hostHandler },
    })
    const state = makeStateWithPlugins('#tag\n\nx', [host], { selection: 6 })
    const handlers = state.facet(pluginsFacet).inline.get('HashTag') ?? []
    const builtinHandler = tagsPlugin.inline.HashTag
    return {
      builtin: handlers.indexOf(builtinHandler),
      host: handlers.indexOf(hostHandler),
    }
  }

  test('at default prec the host handler runs after the built-in', () => {
    const { builtin, host } = handlerIndexes()
    expect(builtin).toBeGreaterThanOrEqual(0)
    expect(host).toBeGreaterThan(builtin)
  })

  test("at prec 'high' the host handler runs before the built-in", () => {
    const { builtin, host } = handlerIndexes('high')
    expect(host).toBeGreaterThanOrEqual(0)
    expect(builtin).toBeGreaterThan(host)
  })

  test('the dispatcher executes same-node handlers in that order', () => {
    const ran: string[] = []
    const first = defineEditorPlugin({
      id: 'host.probe-high',
      prec: 'high',
      inline: {
        HashTag: () => {
          ran.push('high')
        },
      },
    })
    const second = defineEditorPlugin({
      id: 'host.probe-default',
      inline: {
        HashTag: () => {
          ran.push('default')
        },
      },
    })
    const state = makeStateWithPlugins('#tag\n\nx', [second, first], { selection: 6 })
    inlineDecorations(state)
    expect(ran).toEqual(['high', 'default'])
  })
})

describe('host syntax', () => {
  const atAtSyntax: MarkdownConfig = {
    defineNodes: [{ name: 'TestAtAt' }],
    parseInline: [
      {
        name: 'TestAtAt',
        parse(cx, next, pos) {
          if (next !== 64 /* @ */ || cx.char(pos + 1) !== 64) return -1
          return cx.addElement(cx.elt('TestAtAt', pos, pos + 2))
        },
      },
    ],
  }

  test("a host plugin's MarkdownConfig reaches the parser", () => {
    const host = defineEditorPlugin({ id: 'host.syntax', syntax: atAtSyntax })
    const state = makeStateWithPlugins('x @@ y\n', [host])
    const names: string[] = []
    syntaxTree(state).iterate({
      enter(ref) {
        names.push(ref.name)
      },
    })
    expect(names).toContain('TestAtAt')
  })

  test('the node is absent without the plugin', () => {
    const state = makeState('x @@ y\n')
    const names: string[] = []
    syntaxTree(state).iterate({
      enter(ref) {
        names.push(ref.name)
      },
    })
    expect(names).not.toContain('TestAtAt')
  })
})

describe('host keymap and theme', () => {
  test("a host plugin's keymap is installed at default prec", () => {
    const host = defineEditorPlugin({
      id: 'host.keys',
      keymap: [{ key: 'Mod-9', run: () => true }],
    })
    const state = makeStateWithPlugins('x', [host])
    const bindings = state.facet(keymap).flat()
    expect(bindings.some((b) => b.key === 'Mod-9')).toBe(true)
  })

  test("a host plugin's keymap is installed at prec 'high'", () => {
    const host = defineEditorPlugin({
      id: 'host.keys-high',
      prec: 'high',
      keymap: [{ key: 'Mod-8', run: () => true }],
    })
    const state = makeStateWithPlugins('x', [host])
    const bindings = state.facet(keymap).flat()
    expect(bindings.some((b) => b.key === 'Mod-8')).toBe(true)
  })

  test("a host plugin's theme builds into the state without error", () => {
    const host = defineEditorPlugin({
      id: 'host.theme',
      theme: EditorView.theme({ '&': { outlineOffset: '1px' } }),
    })
    const state = makeStateWithPlugins('themed', [host])
    expect(state.doc.toString()).toBe('themed')
    expect(state.facet(pluginsFacet).plugins.map((p) => p.id)).toContain('host.theme')
  })
})

describe('pluginsFacet and BUILTIN_PLUGINS', () => {
  test('the facet reads back the compiled set with the built-in ids in order', () => {
    const state = makeState('x')
    expect(state.facet(pluginsFacet).plugins.map((p) => p.id)).toEqual(BUILTIN_IDS)
  })

  test('BUILTIN_PLUGINS has exactly the fixed ids in order', () => {
    expect(BUILTIN_PLUGINS.map((p) => p.id)).toEqual(BUILTIN_IDS)
  })
})

describe('omit removes chords together with commands', () => {
  // Matched by `run` identity, not by key: `defaultKeymap` legitimately binds
  // some of the same keys (e.g. Mod-i) to unrelated commands at lower
  // precedence, so key presence alone proves nothing either way.
  const runs = (state: ReturnType<typeof makeState>) =>
    state
      .facet(keymap)
      .flat()
      .map((b) => b.run)

  test('the four command chords install from their owning plugins', () => {
    const installed = runs(makeState('x'))
    for (const command of [toggleBold, toggleItalic, insertLink, saveDocument]) {
      expect(installed).toContain(command)
    }
  })

  test('omit core.emphasis removes the bold/italic chords along with the commands', () => {
    const state = makeState('x', { overrides: { omit: ['core.emphasis'] } })
    const installed = runs(state)
    expect(installed).not.toContain(toggleBold)
    expect(installed).not.toContain(toggleItalic)
    const ids = allCommands(state).map((c) => c.id)
    expect(ids).not.toContain('format.bold')
    expect(ids).not.toContain('format.italic')
  })

  test('omit core.links and core.editor removes their chords; structural editing stays', () => {
    const state = makeState('x', { overrides: { omit: ['core.links', 'core.editor'] } })
    const installed = runs(state)
    expect(installed).not.toContain(insertLink)
    expect(installed).not.toContain(saveDocument)
    // The Enter/Backspace/Tab markup editing is tied to no command and no plugin.
    const keys = state
      .facet(keymap)
      .flat()
      .map((b) => b.key)
    expect(keys).toContain('Enter')
    expect(keys).toContain('Backspace')
  })
})

describe('inline ranges spanning lines', () => {
  class ProbeWidget extends WidgetType {
    toDOM(): HTMLElement {
      return document.createElement('span')
    }
  }
  // A two-line paragraph; the cursor sits on the blank line, away from both.
  const doc = 'one\ntwo\n\nx'

  test('a host widget over a range spanning lines is dropped, not emitted', () => {
    const host = defineEditorPlugin({
      id: 'host.multiline-widget',
      inline: { Paragraph: (ref, cx) => cx.widget(ref.from, ref.to, new ProbeWidget()) },
    })
    const state = makeStateWithPlugins(doc, [host], { selection: 8 })
    const widgets = inlineDecorations(state).filter((d) => d.kind === 'widget')
    // CodeMirror rejects a plugin replace decoration over a line break, so
    // emitting [0, 7) would throw when a view draws it.
    expect(widgets.filter((d) => d.from === 0 && d.to === 7)).toEqual([])
    // The one-line paragraph still gets its widget.
    expect(widgets).toContainEqual(expect.objectContaining({ from: 9, to: 10 }))
  })

  test('a host hide over a range spanning lines hides each line and keeps the break', () => {
    const host = defineEditorPlugin({
      id: 'host.multiline-hide',
      inline: { Paragraph: (ref, cx) => cx.hide(ref.from, ref.to) },
    })
    const state = makeStateWithPlugins(doc, [host], { selection: 8 })
    const hides = inlineDecorations(state).filter((d) => d.kind === 'hide')
    expect(hides).toContainEqual(expect.objectContaining({ from: 0, to: 3 }))
    expect(hides).toContainEqual(expect.objectContaining({ from: 4, to: 7 }))
    expect(hides.filter((d) => d.from < 3 && d.to > 3)).toEqual([])
  })
})
