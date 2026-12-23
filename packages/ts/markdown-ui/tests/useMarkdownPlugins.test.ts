/**
 * `provide`/`inject` need a component context, so `useMarkdownPlugins` is
 * exercised through a minimal jsdom mount: a parent that provides, a child
 * that captures the composable's return. The registry is module-level shared
 * state — every test unregisters what it registered.
 */
import { afterEach, describe, expect, test } from 'vitest'

const { createApp, defineComponent, h } = await import('vue')
const {
  mdEditorPlugins,
  mdMergeComponents,
  mdMergePlugins,
  mdMergeRenderOptions,
  provideMarkdownPlugins,
  registerMarkdownPlugin,
  useMarkdownPlugins,
} = await import('../app/composables/useMarkdownPlugins')
const { EditorState } = await import('@codemirror/state')
const { allCommands, markdownEditorExtensions } = await import('@osdlc/markdown-editor')

type MarkdownPlugin = import('../app/utils/mdTypes').MarkdownPlugin
type EditorPlugin = import('@osdlc/markdown-editor').EditorPlugin
type EditorCommand = import('@osdlc/markdown-editor').EditorCommand
type LinkResolution = import('@osdlc/markdown-editor').LinkResolution
type ComputedPlugins = ReturnType<typeof useMarkdownPlugins>

/** Mount a provider parent over a consumer child; returns the child's view. */
function mountWithPlugins(provided: MarkdownPlugin[] | null): {
  plugins: ComputedPlugins
  unmount: () => void
} {
  let captured: ComputedPlugins | null = null
  const Child = defineComponent({
    setup() {
      captured = useMarkdownPlugins()
      return () => h('div')
    },
  })
  const Parent = defineComponent({
    setup() {
      if (provided) provideMarkdownPlugins(provided)
      return () => h(Child)
    },
  })
  const app = createApp(Parent)
  app.config.warnHandler = () => {}
  app.mount(document.createElement('div'))
  if (!captured) throw new Error('child setup did not run')
  return { plugins: captured, unmount: () => app.unmount() }
}

const cleanups: Array<() => void> = []
function register(plugin: MarkdownPlugin): () => void {
  const unregister = registerMarkdownPlugin(plugin)
  cleanups.push(unregister)
  return unregister
}

afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
})

describe('useMarkdownPlugins', () => {
  test('registered plugins appear in order; unregister removes', () => {
    const a: MarkdownPlugin = { id: 'a' }
    const b: MarkdownPlugin = { id: 'b' }
    const unregisterA = register(a)
    register(b)

    const { plugins, unmount } = mountWithPlugins(null)
    expect(plugins.value).toEqual([a, b])

    unregisterA()
    expect(plugins.value).toEqual([b])

    // Second call is a no-op.
    unregisterA()
    expect(plugins.value).toEqual([b])
    unmount()
  })

  test('registration after mount is reactive', () => {
    const { plugins, unmount } = mountWithPlugins(null)
    expect(plugins.value).toEqual([])

    const late: MarkdownPlugin = { id: 'late' }
    register(late)
    expect(plugins.value).toEqual([late])
    unmount()
  })

  test('re-registering an id replaces the entry', () => {
    const v1: MarkdownPlugin = { id: 'dup' }
    const v2: MarkdownPlugin = { id: 'dup', components: { em: undefined } }
    register(v1)
    register(v2)

    const { plugins, unmount } = mountWithPlugins(null)
    expect(plugins.value).toEqual([v2])
    unmount()
  })

  test('injected plugins come first and win an id collision', () => {
    const injectedX: MarkdownPlugin = { id: 'x', components: { em: undefined } }
    const registeredX: MarkdownPlugin = { id: 'x' }
    const registeredY: MarkdownPlugin = { id: 'y' }
    register(registeredX)
    register(registeredY)

    const { plugins, unmount } = mountWithPlugins([injectedX])
    expect(plugins.value.map((p) => p.id)).toEqual(['x', 'y'])
    // The surviving `x` is the injected object, not the registered one.
    expect(plugins.value[0]).toBe(injectedX)
    unmount()
  })

  test('without a provider, only the registry is visible', () => {
    const only: MarkdownPlugin = { id: 'only' }
    register(only)
    const { plugins, unmount } = mountWithPlugins(null)
    expect(plugins.value).toEqual([only])
    unmount()
  })
})

describe('mdMergePlugins', () => {
  test('dedupes by id: the extra list replaces the environment entry in place', () => {
    const envX: MarkdownPlugin = { id: 'x' }
    const envY: MarkdownPlugin = { id: 'y' }
    const propX: MarkdownPlugin = { id: 'x', components: { em: undefined } }
    const propZ: MarkdownPlugin = { id: 'z' }
    expect(mdMergePlugins([envX, envY], [propX, propZ])).toEqual([propX, envY, propZ])
  })

  test('an absent extra list leaves the environment untouched', () => {
    const envX: MarkdownPlugin = { id: 'x' }
    expect(mdMergePlugins([envX])).toEqual([envX])
  })
})

describe('mdMergeComponents', () => {
  test('merges in order, later wins', () => {
    const first = defineComponent({ render: () => h('span') })
    const second = defineComponent({ render: () => h('b') })
    const merged = mdMergeComponents([
      { id: 'a', components: { 'lang:mermaid': first, em: first } },
      { id: 'b', components: { 'lang:mermaid': second } },
      { id: 'c' },
    ])
    expect(merged['lang:mermaid']).toBe(second)
    expect(merged.em).toBe(first)
  })
})

describe('mdEditorPlugins', () => {
  test('flattens single, array, and absent editor entries in order', () => {
    const one: EditorPlugin = { id: 'e.one' }
    const two: EditorPlugin = { id: 'e.two' }
    const three: EditorPlugin = { id: 'e.three' }
    const flat = mdEditorPlugins([
      { id: 'a', editor: one },
      { id: 'b' },
      { id: 'c', editor: [two, three] },
    ])
    expect(flat).toEqual([one, two, three])
  })

  test('a plugin with commands yields a host.<id> EditorPlugin after its editor entries', () => {
    const own: EditorPlugin = { id: 'e.own' }
    const command: EditorCommand = {
      id: 'host.x.thing',
      label: 'Thing',
      group: 'editor',
      run: () => true,
    }
    const flat = mdEditorPlugins([
      { id: 'x', editor: own, commands: [command] },
      { id: 'y', commands: [] },
      { id: 'z' },
    ])
    expect(flat).toEqual([own, { id: 'host.x', commands: [command] }])
  })

  test('the synthesized plugin compiles into the engine catalogue', () => {
    const provider = {
      searchNotes: async () => [],
      searchTags: async () => [],
      resolveLink: (target: string): LinkResolution => ({ kind: 'missing', display: target }),
      assetUrl: () => null,
    }
    const command: EditorCommand = {
      id: 'host.x.thing',
      label: 'Thing',
      group: 'editor',
      keybinding: 'mod+shift+x',
      run: () => true,
    }
    const state = EditorState.create({
      extensions: markdownEditorExtensions({
        provider,
        plugins: mdEditorPlugins([{ id: 'x', commands: [command] }]),
      }),
    })
    expect(allCommands(state).find((entry) => entry.id === 'host.x.thing')).toBe(command)
  })
})

describe('mdMergeRenderOptions', () => {
  test('merges in plugin order, later wins, and skips plugins without the field', () => {
    const merged = mdMergeRenderOptions([
      { id: 'a', renderOptions: { math: true, notePath: 'a.md' } },
      { id: 'b' },
      { id: 'c', renderOptions: { notePath: 'c.md' } },
    ] as MarkdownPlugin[])
    expect(merged).toEqual({ math: true, notePath: 'c.md' })
  })

  test('an empty plugin list merges to an empty object', () => {
    expect(mdMergeRenderOptions([])).toEqual({})
  })
})
