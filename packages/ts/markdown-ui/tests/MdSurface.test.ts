/**
 * `MdSurface` mounted for real — the SFC compiled by the Vue plugin in
 * `vitest.config.ts`, a real CodeMirror editor underneath — so the
 * assertions read the editor's own state rather than a recorder's. The only
 * stand-ins are the Nuxt auto-imports the layer supplies at runtime
 * (`useDsOs`, `matchChord`, `useDsTheme`, `isImeKeydown`; the components the
 * find bar and overlay chrome reach by component auto-import), installed
 * exactly as Nuxt installs them.
 *
 * `ClientOnly` is left unregistered on purpose: Vue falls back to rendering
 * the unknown tag as an element and still renders its default slot, which is
 * the client-side branch these tests want.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  allCommands,
  DEFAULT_SOURCE_MODE_THRESHOLD,
  extractOutline,
  getMode,
  getOptions,
  noteSearchStatus,
  type EditorCommand,
  type OutlineEntry,
} from '@osdlc/markdown-editor'
import { EditorSelection, type SelectionRange, type StateEffect } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import {
  createApp,
  defineComponent,
  h,
  reactive,
  ref,
  type App,
  type Component,
  type Ref,
} from 'vue'
import DsIconButton from '@osdlc/ui/app/components/DsIconButton.vue'
import DsInput from '@osdlc/ui/app/components/DsInput.vue'
import { matchChord } from '@osdlc/ui/app/utils/chords'
import { isImeKeydown } from '@osdlc/ui/app/utils/keys'
import { registerMarkdownPlugin } from '../app/composables/useMarkdownPlugins'
import type { MarkdownPlugin, MarkdownProvider, MdSurfaceApi } from '../app/utils/mdTypes'

// No mermaid fence: the theme tests read the option from editor state, and a
// fence would make the editor lazy-load and render mermaid, a module graph
// that takes jsdom ten seconds or more to load and that lands on whichever
// test mounts next.
const BODY = '# Note\n\nSome prose.\n'

const provider: MarkdownProvider = {
  searchNotes: () => Promise.resolve([]),
  searchTags: () => Promise.resolve([]),
  resolveLink: (target) => ({ kind: 'missing', display: target }),
  assetUrl: (target) => target,
}

/** Install the Nuxt auto-imports `MdSurface` reads; returns the undo. */
function stubAutoImports(isDark: Ref<boolean>): () => void {
  const g = globalThis as Record<string, unknown>
  const saved = {
    useDsOs: g.useDsOs,
    matchChord: g.matchChord,
    useDsTheme: g.useDsTheme,
    isImeKeydown: g.isImeKeydown,
  }
  g.isImeKeydown = isImeKeydown
  g.useDsOs = () => ({ os: ref('mac') })
  g.matchChord = () => false
  g.useDsTheme = () => ({ isDark })
  return () => Object.assign(g, saved)
}

/**
 * The editor arrives behind an `import()`, so a fixed number of ticks races
 * the chunk rather than waiting for it. The ceiling fails loudly instead of
 * hanging. The first mount in the file pays the cold start of the editor's
 * whole module graph (seconds on a loaded runner). The ceiling sits well
 * under every mounting test's 20s timeout, so a wait that never ends fails
 * with its own message, cold start included, rather than a bare timeout.
 */
async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

let mounted: { app: App; host: HTMLElement; restore: () => void } | null = null
/** The surface's exposed API from the last `mountSurface`, once it is mounted. */
let surface: MdSurfaceApi | null = null

afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted?.restore()
  mounted = null
  surface = null
})

/** Mount `MdSurface` in `mode` and hand back the editor it created. */
async function mountSurface(
  mode: 'live' | 'source',
  isDark: Ref<boolean>,
  plugins?: MarkdownPlugin[],
  props: Record<string, unknown> = {},
): Promise<EditorView> {
  const restore = stubAutoImports(isDark)
  const MdSurface = (await import('../app/components/MdSurface.vue')).default
  const host = document.createElement('div')
  document.body.appendChild(host)
  let view: EditorView | null = null
  const app = createApp({
    render: () =>
      h(MdSurface, {
        ref: (instance: unknown) => {
          surface = instance as MdSurfaceApi | null
        },
        modelValue: BODY,
        mode,
        provider,
        plugins,
        onReady: (ready: EditorView) => {
          view = ready
        },
        ...props,
      }),
  })
  app.config.warnHandler = () => {}
  app.mount(host)
  mounted = { app, host, restore }
  await until(() => view !== null, 'MdSurface to emit ready')
  if (!view) throw new Error('MdSurface never emitted ready')
  return view
}

describe('MdSurface table editing', () => {
  test('the editor starts in cell mode when the prop is omitted', async () => {
    const view = await mountSurface('live', ref(false))
    expect(getOptions(view.state).tableEditing).toBe('cell')
  }, 20_000)
})

describe('MdSurface outline', () => {
  test('is emitted after `ready` and again when the document changes', async () => {
    const events: string[][] = []
    const view = await mountSurface('source', ref(false), undefined, {
      onOutline: (entries: OutlineEntry[]) => events.push(entries.map(({ text }) => text)),
    })
    await until(() => events.length > 0, 'the first outline')
    expect(events).toEqual([['Note']])
    view.dispatch({ changes: { from: 0, insert: '# New\n\n' } })
    await until(() => events.length > 1, 'the outline of the edit')
    expect(events).toEqual([['Note'], ['New', 'Note']])
  }, 20_000)

  test('lists every heading of a note longer than CodeMirror parses at first', async () => {
    const headings = Array.from({ length: 2500 }, (_, i) => `H${i}`)
    const modelValue = headings.map((text) => `# ${text}\n\n${'word '.repeat(20)}\n`).join('\n')
    let last: OutlineEntry[] = []
    const view = await mountSurface('source', ref(false), undefined, {
      modelValue,
      onOutline: (entries: OutlineEntry[]) => {
        last = entries
      },
    })
    await until(() => last.length === headings.length, 'the whole outline')
    expect(last.map(({ text }) => text)).toEqual(headings)
    expect(extractOutline(view.state).length).toBeLessThan(headings.length)

    const scrolled: number[] = []
    const dispatch = vi.spyOn(view, 'dispatch').mockImplementation((...specs: unknown[]) => {
      for (const { effects } of specs as { effects: StateEffect<{ range: SelectionRange }> }[]) {
        scrolled.push(view.state.doc.lineAt(effects.value.range.head).number)
      }
    })
    surface?.scrollToHeading('h2499')
    dispatch.mockRestore()
    expect(scrolled).toEqual([last.at(-1)?.line])
  }, 20_000)
})

describe('MdSurface mermaid theme', () => {
  test('a dark-mode mount seeds the editor with the dark mermaid theme', async () => {
    const view = await mountSurface('live', ref(true))
    expect(getOptions(view.state).mermaidTheme).toBe('dark')
  }, 20_000)

  test('a dark-mode toggle reaches the running editor', async () => {
    const isDark = ref(false)
    const view = await mountSurface('live', isDark)
    expect(getOptions(view.state).mermaidTheme).toBe('default')

    isDark.value = true
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(getOptions(view.state).mermaidTheme).toBe('dark')
  }, 20_000)
})

describe('MdSurface findings', () => {
  test('setFindings marks the line in the editor and an empty set clears it', async () => {
    const view = await mountSurface('source', ref(false))
    if (!surface) throw new Error('MdSurface exposed no api')
    surface.setFindings([{ line: 1, level: 'error', message: 'boom' }])
    const flagged = () => view.dom.querySelector<HTMLElement>('.cm-line.cm-note-finding')
    await until(() => flagged()?.getAttribute('title') === 'boom', 'the finding marker')
    expect(flagged()?.classList.contains('cm-note-finding-error')).toBe(true)

    surface.setFindings([])
    await until(() => flagged() === null, 'the marker to clear')
  }, 20_000)
})

describe('MdSurface plugin merge', () => {
  test('a plugin in both the environment and the prop compiles once', async () => {
    // Without the dedupe (see `mdMergePlugins`) `compilePlugins` throws on the
    // repeated id, the editor never mounts, and `ready` never fires.
    const command: EditorCommand = {
      id: 'host.dup.thing',
      label: 'Thing',
      group: 'editor',
      run: () => true,
    }
    const plugin: MarkdownPlugin = { id: 'dup', editor: { id: 'e.dup' }, commands: [command] }
    const unregister = registerMarkdownPlugin(plugin)
    try {
      const view = await mountSurface('live', ref(false), [plugin])
      expect(allCommands(view.state).filter((entry) => entry.id === command.id)).toEqual([command])
    } finally {
      unregister()
    }
  }, 20_000)
})

describe('MdSurface provider invalidation', () => {
  test('read mode re-renders when the provider fires onInvalidate', async () => {
    // Without the redraw, a link created since the last render stays painted
    // as missing.
    let resolved = false
    const listeners = new Set<() => void>()
    const invalidating: MarkdownProvider = {
      searchNotes: () => Promise.resolve([]),
      searchTags: () => Promise.resolve([]),
      resolveLink: (target) =>
        resolved
          ? { kind: 'note', path: `${target}.md`, display: target }
          : { kind: 'missing', display: target },
      assetUrl: (target) => (resolved ? `/assets/${target}` : null),
      onInvalidate: (cb) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    }

    const restore = stubAutoImports(ref(false))
    const MdSurface = (await import('../app/components/MdSurface.vue')).default
    const host = document.createElement('div')
    document.body.appendChild(host)
    const app = createApp({
      render: () =>
        h(MdSurface, {
          modelValue: '[[Later Note]]\n\n![[diagram.png]]\n',
          mode: 'read',
          provider: invalidating,
        }),
    })
    app.config.warnHandler = () => {}
    app.mount(host)
    mounted = { app, host, restore }

    await until(() => host.querySelector('a.wikilink-missing') !== null, 'the missing wikilink')

    resolved = true
    for (const cb of listeners) cb()

    const href = () => host.querySelector<HTMLAnchorElement>('a.wikilink')?.getAttribute('href')
    await until(
      () => href() === 'Later Note.md',
      'the reading view to redraw with the resolved link',
    )
    expect(host.querySelector('a.wikilink-missing')).toBeNull()
    expect(host.querySelector<HTMLImageElement>('img')?.getAttribute('src')).toBe(
      '/assets/diagram.png',
    )
  }, 20_000)

  test('read mode re-renders when the provider is swapped', async () => {
    const make = (path: string): MarkdownProvider => ({
      searchNotes: () => Promise.resolve([]),
      searchTags: () => Promise.resolve([]),
      resolveLink: (target) => ({ kind: 'note', path, display: target }),
      assetUrl: () => null,
    })
    const restore = stubAutoImports(ref(false))
    const MdSurface = (await import('../app/components/MdSurface.vue')).default
    const host = document.createElement('div')
    document.body.appendChild(host)
    const state = reactive({ provider: make('one.md') })
    const app = createApp({
      render: () =>
        h(MdSurface, { modelValue: '[[Note]]\n', mode: 'read', provider: state.provider }),
    })
    app.config.warnHandler = () => {}
    app.mount(host)
    mounted = { app, host, restore }
    const href = () => host.querySelector<HTMLAnchorElement>('a.wikilink')?.getAttribute('href')
    await until(() => href() === 'one.md', 'the first provider link')
    const before = host.querySelector('.markdown-render')
    expect(before).not.toBeNull()
    state.provider = make('two.md')
    await until(() => href() === 'two.md', 'the redraw with the new provider')
    // Keyed on the provider: the viewer remounts, so loaded embeds reload.
    expect(host.querySelector('.markdown-render')).not.toBe(before)
  }, 20_000)

  test('a provider swap closes a visible hover card', async () => {
    const make = (path: string): MarkdownProvider => ({
      searchNotes: () => Promise.resolve([]),
      searchTags: () => Promise.resolve([]),
      resolveLink: (target) => ({ kind: 'note', path, display: target }),
      assetUrl: () => null,
      loadNote: () => Promise.resolve({ body: 'hi', frontmatterYaml: '' }),
    })
    const restore = stubAutoImports(ref(false))
    const MdSurface = (await import('../app/components/MdSurface.vue')).default
    const host = document.createElement('div')
    document.body.appendChild(host)
    const state = reactive({ provider: make('one.md') })
    const app = createApp({
      render: () =>
        h(MdSurface, { modelValue: '[[Note]]\n', mode: 'read', provider: state.provider }),
    })
    app.config.warnHandler = () => {}
    app.mount(host)
    mounted = { app, host, restore }
    await until(() => host.querySelector('a.wikilink') !== null, 'the wikilink')
    host
      .querySelector('a.wikilink')!
      .dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
    const card = () => document.querySelector('[data-testid="md-hover-preview"]')
    await until(() => card() !== null, 'the hover card')
    state.provider = make('two.md')
    await until(() => card() === null, 'the hover card to close')
  }, 20_000)

  test('a note switch closes a visible hover card', async () => {
    const p: MarkdownProvider = {
      searchNotes: () => Promise.resolve([]),
      searchTags: () => Promise.resolve([]),
      resolveLink: (target) => ({ kind: 'note', path: 'one.md', display: target }),
      assetUrl: () => null,
      loadNote: () => Promise.resolve({ body: 'hi', frontmatterYaml: '' }),
    }
    const restore = stubAutoImports(ref(false))
    const MdSurface = (await import('../app/components/MdSurface.vue')).default
    const host = document.createElement('div')
    document.body.appendChild(host)
    const state = reactive({ notePath: 'a.md', body: '[[Note]]\n' })
    const app = createApp({
      render: () =>
        h(MdSurface, {
          modelValue: state.body,
          mode: 'read',
          provider: p,
          notePath: state.notePath,
        }),
    })
    app.config.warnHandler = () => {}
    app.mount(host)
    mounted = { app, host, restore }
    await until(() => host.querySelector('a.wikilink') !== null, 'the wikilink')
    host
      .querySelector('a.wikilink')!
      .dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
    const card = () => document.querySelector('[data-testid="md-hover-preview"]')
    await until(() => card() !== null, 'the hover card')
    state.notePath = 'b.md'
    state.body = 'Another note, no links.\n'
    await until(() => card() === null, 'the hover card to close')
  }, 20_000)
})

// Nuxt UI's `UInput`/`UButton` are not registered outside Nuxt; the find bar
// and the overlay chrome reach them through the D-components. Bare stand-ins.
const UInput = defineComponent({
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        value: props.modelValue,
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value),
      })
  },
})
const UButton = defineComponent({
  setup(_, { attrs }) {
    return () => h('button', { type: 'button', ...attrs })
  },
})

/**
 * Mount `MdSurface` over a reactive props object the test can change after
 * mount, and hand back that object plus a getter for the current editor.
 */
async function mountLive(initial: Record<string, unknown>): Promise<{
  props: Record<string, unknown>
  view: () => EditorView | null
}> {
  const restore = stubAutoImports(ref(false))
  const MdSurface = (await import('../app/components/MdSurface.vue')).default
  const host = document.createElement('div')
  document.body.appendChild(host)
  const props = reactive<Record<string, unknown>>({ mode: 'live', provider, ...initial })
  let current: EditorView | null = null
  const app = createApp({
    render: () =>
      // The props are an open record the tests rewrite, not the typed shape.
      h(MdSurface as Component, {
        ...props,
        ref: (instance: unknown) => {
          surface = instance as MdSurfaceApi | null
        },
        'onUpdate:modelValue': (body: string) => {
          props.modelValue = body
        },
        'onUpdate:mode': (next: string) => {
          props.mode = next
        },
        onReady: (ready: EditorView) => {
          current = ready
        },
      }),
  })
  app.component('UInput', UInput)
  app.component('UButton', UButton)
  // `MdFindBar` reaches these through Nuxt's component auto-import.
  app.component('DsInput', DsInput)
  app.component('DsIconButton', DsIconButton)
  app.config.warnHandler = () => {}
  app.mount(host)
  mounted = { app, host, restore }
  await until(() => current !== null, 'MdSurface to emit ready')
  return { props, view: () => current }
}

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const findInput = () =>
  document.querySelector<HTMLInputElement>('input[data-testid="md-find-input"]')
const findCount = () => byId('md-find-count-label')?.textContent?.trim() ?? ''

/** Type `query` into the open find bar and wait for its count to read `label`. */
async function search(query: string, label: string): Promise<void> {
  await until(() => findInput() !== null, 'the find input')
  const input = findInput()!
  input.value = query
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await until(() => findCount() === label, `the find count to read ${label}`)
}

describe('the find chord in the find box', () => {
  test('mod+f is taken from the browser, and mod+shift+f is left alone', async () => {
    await mountLive({ modelValue: 'alpha', notePath: 'a.md', findOpen: true })
    Object.assign(globalThis, { matchChord })
    await until(() => findInput() !== null, 'the find input')
    const mac = /Mac/.test(navigator.platform)
    const press = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      findInput()!.dispatchEvent(event)
      return event.defaultPrevented
    }
    const mod = mac ? { metaKey: true } : { ctrlKey: true }
    expect(press({ key: 'f', code: 'KeyF', ...mod })).toBe(true)
    // The F key of a Russian keyboard.
    expect(press({ key: 'а', code: 'KeyF', ...mod })).toBe(true)
    expect(press({ key: 'F', code: 'KeyF', shiftKey: true, ...mod })).toBe(false)
    expect(press({ key: 'f', code: 'KeyF' })).toBe(false)
  }, 20_000)
})

describe('MdSurface edit-mode find follows the document', () => {
  test('a document edit recounts the bar', async () => {
    const { view } = await mountLive({
      modelValue: 'alpha one\nalpha two\nalpha three\n',
      notePath: 'a.md',
      findOpen: true,
    })
    await search('alpha', '1/3')
    // Appended after the current match, so the count changes and the index does not.
    view()!.dispatch({ changes: { from: view()!.state.doc.length, insert: 'alpha four\n' } })
    expect(noteSearchStatus(view()!).total).toBe(4)
    await until(() => findCount() === '1/4', 'the bar to recount after the edit')
  }, 20_000)

  test('an external body write recounts the bar', async () => {
    const { props, view } = await mountLive({
      modelValue: 'alpha one',
      notePath: 'a.md',
      findOpen: true,
    })
    await search('alpha', '1/1')
    props.modelValue = 'alpha\nalpha\nalpha\n'
    await until(() => noteSearchStatus(view()!).total === 3, 'the engine to recount')
    await until(() => findCount() === '1/3', 'the bar to recount after the write')
  }, 20_000)

  test('a note switch keeps the bar in step with the matches the engine paints', async () => {
    const { props, view } = await mountLive({
      modelValue: 'alpha one',
      notePath: 'a.md',
      findOpen: true,
    })
    await search('alpha', '1/1')
    props.notePath = 'b.md'
    props.modelValue = 'alpha here\nand alpha there'
    await until(
      () => view() !== null && noteSearchStatus(view()!).total === 2,
      'the engine to count the new note',
    )
    await until(() => findCount() === '1/2', 'the bar to count the new note')
    expect(byId('md-find-next')?.hasAttribute('disabled')).toBe(false)
  }, 20_000)
})

describe('MdSurface editor follows provider and notePath', () => {
  test('a later embed resolves against the new provider and note path', async () => {
    const calls: string[] = []
    const recording = (name: string): MarkdownProvider => ({
      ...provider,
      assetUrl: (target, fromPath) => {
        calls.push(`${name}:${target}:${fromPath}`)
        return `/${name}/${target}`
      },
    })
    const { props } = await mountLive({
      modelValue: 'intro\n\n![[a-logo.png]]\n',
      notePath: 'marketplaces/a/a.md',
      provider: recording('P1'),
    })
    await until(() => calls.some((c) => c.startsWith('P1:a-logo.png')), 'the first embed')
    props.provider = recording('P2')
    props.notePath = 'marketplaces/b/b.md'
    props.modelValue = 'intro\n\n![[b-logo.png]]\n'
    await until(
      () => calls.some((c) => c.includes('b-logo.png')),
      'the second embed to resolve at all',
    )
    const second = calls.filter((c) => c.includes('b-logo.png'))
    expect(second).toContain('P2:b-logo.png:marketplaces/b/b.md')
    expect(second.filter((c) => c.startsWith('P1:'))).toEqual([])
  }, 20_000)
})

describe('MdSurface large-file forced source mode', () => {
  // jsdom does no layout, so CodeMirror cannot measure a selection and the
  // strip (which needs `rects.selection`) would never show. A unit rect is
  // enough for it to place itself.
  const saved = {
    rects: Range.prototype.getClientRects,
    rect: Range.prototype.getBoundingClientRect,
  }
  beforeEach(() => {
    Range.prototype.getClientRects = () => [new DOMRect(0, 0, 1, 10)] as unknown as DOMRectList
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 1, 10)
  })
  afterEach(() => {
    Range.prototype.getClientRects = saved.rects
    Range.prototype.getBoundingClientRect = saved.rect
  })

  test('the bubble strip stays out of an editor the engine pinned to source', async () => {
    const prose = 'plain prose line here\n'
    const body = prose.repeat(Math.ceil(DEFAULT_SOURCE_MODE_THRESHOLD / prose.length) + 10)
    const { view } = await mountLive({ modelValue: body })
    const current = view()!
    expect(getMode(current.state)).toBe('source')
    current.dispatch({ selection: EditorSelection.range(0, 10) })
    // A fixed drain: the assertion is that nothing arrives. The next test is
    // the positive control (a small live note does show the strip).
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(byId('md-bubble-menu')).toBeNull()
  }, 20_000)

  test('the mode cycle steps from the source mode the engine forced', async () => {
    // The surface's own mode still reads `live`. Stepping from that would go
    // to `source`, which is already on screen, so the first press would do
    // nothing visible.
    const prose = 'plain prose line here\n'
    const body = prose.repeat(Math.ceil(DEFAULT_SOURCE_MODE_THRESHOLD / prose.length) + 10)
    const { props, view } = await mountLive({ modelValue: body })
    expect(getMode(view()!.state)).toBe('source')
    surface!.cycleMode()
    expect(props.mode).toBe('read')
  }, 20_000)

  test('the mode cycle skips the live mode the engine refuses', async () => {
    const prose = 'plain prose line here\n'
    const body = prose.repeat(Math.ceil(DEFAULT_SOURCE_MODE_THRESHOLD / prose.length) + 10)
    const { props } = await mountLive({
      modelValue: body,
      mode: 'source',
      modes: ['live', 'source'],
    })
    surface!.cycleMode()
    expect(props.mode).toBe('source')
  }, 20_000)

  test('control: a small live note shows the bubble strip over a selection', async () => {
    const { view } = await mountLive({ modelValue: 'plain prose line here\n' })
    view()!.dispatch({ selection: EditorSelection.range(0, 10) })
    await until(() => byId('md-bubble-menu') !== null, 'the bubble strip')
  }, 20_000)
})

describe('MdSurface find in the edit modes', () => {
  /**
   * Mount in `live` with the bar open and `alpha` searched. `body` and
   * `notePath` stay reactive; `controlled` binds `v-model` to `body`.
   */
  async function mountFind(body: Ref<string>, notePath: Ref<string>, controlled: boolean) {
    const restore = stubAutoImports(ref(false))
    const MdSurface = (await import('../app/components/MdSurface.vue')).default
    const host = document.createElement('div')
    document.body.appendChild(host)
    let view: EditorView | null = null
    const app = createApp({
      render: () =>
        h(MdSurface, {
          modelValue: body.value,
          notePath: notePath.value,
          mode: 'live',
          findOpen: true,
          provider,
          ...(controlled ? { 'onUpdate:modelValue': (next: string) => (body.value = next) } : {}),
          onReady: (ready: EditorView) => {
            view = ready
          },
        }),
    })
    // `MdFindBar` reaches `DsInput` as a Nuxt auto-import, which only Nuxt registers.
    app.component(
      'DsInput',
      defineComponent({
        props: { modelValue: { type: String, default: '' } },
        emits: ['update:modelValue'],
        setup:
          (props, { emit }) =>
          () =>
            h('input', {
              value: props.modelValue,
              onInput: (event: Event) =>
                emit('update:modelValue', (event.target as HTMLInputElement).value),
            }),
      }),
    )
    app.config.warnHandler = () => {}
    app.mount(host)
    mounted = { app, host, restore }
    await until(() => view !== null, 'MdSurface to emit ready')
    const input = () => document.querySelector<HTMLInputElement>('[data-testid="md-find-input"]')
    await until(() => input() !== null, 'the find input')
    input()!.value = 'alpha'
    input()!.dispatchEvent(new Event('input'))
    return view as unknown as EditorView
  }

  const label = () =>
    document.querySelector('[data-testid="md-find-count-label"]')?.textContent?.trim()

  test('an edit in the editor updates the count', async () => {
    const view = await mountFind(ref('alpha one\n\nalpha two\n'), ref('a.md'), false)
    await until(() => label() === '1/2', 'the first count')
    view.dispatch({ changes: { from: view.state.doc.length, insert: 'alpha 3\nalpha 4\n' } })
    await until(() => label() === '1/4', 'the count to follow the edit')
  }, 20_000)

  test('a new note in the same editor is counted, and Enter steps it', async () => {
    const body = ref('alpha one\n\nalpha two\n')
    const notePath = ref('a.md')
    await mountFind(body, notePath, true)
    await until(() => label() === '1/2', 'the first count')
    notePath.value = 'b.md'
    body.value = 'alpha x\nalpha y\nalpha z\n'
    await until(() => label() === '1/3', "the new note's count")
    document
      .querySelector('[data-testid="md-find-input"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await until(() => label() === '2/3', 'Enter to step to the second match')
  }, 20_000)
})
