/**
 * Live-preview decoration tests for the embeds plugin, plus transclusion
 * expansion against a real EditorView under happy-dom.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { beforeEach, describe, expect, test } = await import('vitest')
const { EditorView } = await import('@codemirror/view')
const { blockWidgetField } = await import('../../src/decorations.ts')
const {
  hydrateImages,
  ImageWidget,
  TransclusionBodyWidget,
  TransclusionPillWidget,
  transclusionCache,
  transclusionMeta,
} = await import('../../src/plugins/embeds.ts')
const { saveDocument } = await import('../../src/commands.ts')
const { redrawEffect, requestRedraw } = await import('../../src/state.ts')
const { collect, inlineDecorations, makeState, stubProvider, widgetAt } =
  await import('../helpers.ts')

type EditorIndexProvider = import('../../src/types.ts').EditorIndexProvider
type EditorState = import('@codemirror/state').EditorState

describe('hydrateImages', () => {
  test("image embeds take markdown-render's alt and size rules", () => {
    const root = document.createElement('div')
    root.innerHTML = [
      '<markdown-embed data-embed-kind="image" data-embed-target="a.png" data-embed-display="300"></markdown-embed>',
      '<markdown-embed data-embed-kind="image" data-embed-target="b.png" data-embed-display="Caption|200x100"></markdown-embed>',
      '<markdown-embed data-embed-kind="image" data-embed-target="c.png"></markdown-embed>',
    ].join('')
    hydrateImages(root, [], (target) => `/files/${target}`)
    const [a, b, c] = [...root.querySelectorAll('img')]
    expect([a!.alt, a!.width]).toEqual(['a.png', 300])
    expect([b!.alt, b!.width, b!.height]).toEqual(['Caption', 200, 100])
    expect(c!.alt).toBe('c.png')
  })
})

describe('transclusions', () => {
  test('non-image transclusion renders an inert pill', () => {
    const state = makeState('![[Beta]]\n\nx', { selection: 11 })
    const decos = inlineDecorations(state)
    const pills = decos.filter((deco) => deco.widget instanceof TransclusionPillWidget)
    expect(pills).toEqual([expect.objectContaining({ from: 0, to: 9, kind: 'widget' })])
    expect(widgetAt(pills, 0, TransclusionPillWidget, 'transclusion pill').resolution.display).toBe(
      'Beta',
    )
  })
})

describe('a transclusion pill', () => {
  test('opens the fragment it shows after the fragment is edited', () => {
    const opened: import('../../src/types.ts').LinkResolution[] = []
    const doc = '![[Alpha#One]]\n\nx'
    const view = new EditorView({
      state: makeState(doc, {
        selection: doc.length,
        overrides: { onOpenLink: (resolution) => opened.push(resolution) },
      }),
      parent: document.body,
    })
    const click = () => view.dom.querySelector<HTMLElement>('.cm-transclusion-pill')!.click()
    try {
      // An edit from elsewhere: the cursor stays off the line, so the pill stays drawn.
      view.dispatch({ changes: { from: 9, to: 12, insert: 'Two' } })
      click()
      view.dispatch({ changes: { from: 9, to: 12, insert: '^id' } })
      click()
      view.dispatch({ changes: { from: 9, to: 12, insert: '^xy' } })
      click()
      expect(opened.map(({ heading, blockId }) => heading ?? `^${blockId}`)).toEqual([
        'Two',
        '^id',
        '^xy',
      ])
    } finally {
      view.destroy()
    }
  })
})

describe('image embeds', () => {
  test('resolvable image: inline source hidden, block widget below the line', () => {
    const state = makeState('![[img.png]]\n\nx', { selection: 14 })
    const inline = inlineDecorations(state)
    expect(inline).toContainEqual(expect.objectContaining({ from: 0, to: 12, kind: 'hide' }))
    const block = collect(state.field(blockWidgetField))
    expect(block).toHaveLength(1)
    expect(block[0]).toEqual(expect.objectContaining({ from: 12, to: 12, kind: 'block-widget' }))
    expect(widgetAt(block, 0, ImageWidget, 'block image').src).toBe('/assets/img.png')
  })

  test("an image in a table's last row is drawn by the table only, not below it", () => {
    const doc = 'before\n\n| a | b |\n| --- | --- |\n| x | ![[img.png]] |\n\nafter'
    const redrawn = makeState(doc, { selection: 0 }).update({ effects: redrawEffect.of(null) })
    expect(collect(redrawn.state.field(blockWidgetField))).toHaveLength(0)
  })

  test('an image in a table nothing renders still gets its block preview', () => {
    const doc = 'before\n\n| a | b |\n| --- | --- |\n| x | ![[img.png]] |\n\nafter'
    const state = makeState(doc, { selection: 0, overrides: { omit: ['core.tables'] } })
    const redrawn = state.update({ effects: redrawEffect.of(null) })
    expect(collect(redrawn.state.field(blockWidgetField))).toHaveLength(1)
  })

  test('missing image: no widget, missing styling instead', () => {
    const state = makeState('![[gone.png]]\n\nx', { selection: 15 })
    expect(collect(state.field(blockWidgetField))).toHaveLength(0)
    expect(inlineDecorations(state)).toContainEqual(
      expect.objectContaining({
        from: 0,
        to: 13,
        kind: 'mark',
        class: 'cm-wikilink cm-wikilink-missing',
      }),
    )
  })
})

const ALPHA_BODY = 'intro line\n\n# Heading\n\nHeading content\n\nBlock content ^blk\n'

/** Stub provider plus a `loadNote` serving `bodies` (missing paths load null). */
function loadingProvider(bodies: () => Record<string, string>): EditorIndexProvider {
  const provider = stubProvider()
  provider.loadNote = async (path) => {
    const body = bodies()[path]
    return body === undefined ? null : { body }
  }
  return provider
}

/** Stub provider whose `loadNote` serves only `notes/alpha.md`, with `kind` and `icon`. */
function kindedProvider(kind: string, icon?: string): EditorIndexProvider {
  const provider = stubProvider()
  provider.loadNote = async (path) =>
    path === 'notes/alpha.md' ? { body: ALPHA_BODY, kind, ...(icon ? { icon } : {}) } : null
  return provider
}

/** State for `doc` with the cursor parked on the last line (embeds render). */
function expandedState(doc: string, provider: EditorIndexProvider): EditorState {
  return makeState(doc, { selection: doc.length, overrides: { provider } })
}

function bodyWidgets(state: EditorState) {
  return collect(state.field(blockWidgetField)).filter(
    (deco) => deco.widget instanceof TransclusionBodyWidget,
  )
}

describe('transclusion expansion', () => {
  beforeEach(() => {
    transclusionCache.clear()
    transclusionMeta.clear()
  })

  const provider = loadingProvider(() => ({ 'notes/alpha.md': ALPHA_BODY }))

  test.each([
    ['![[Alpha]]', 'notes/alpha.md#^'],
    ['![[Alpha#Heading]]', 'notes/alpha.md#Heading^'],
    ['![[Alpha#^blk]]', 'notes/alpha.md#^blk'],
  ])('%s places a body widget keyed %s', (embed, key) => {
    const state = expandedState(`${embed}\n\nx`, provider)
    const widgets = bodyWidgets(state)
    expect(widgets).toHaveLength(1)
    expect(widgetAt(widgets, 0, TransclusionBodyWidget, 'body widget').key).toBe(key)
    // The pill stays as the inline representation.
    expect(
      inlineDecorations(state).filter((deco) => deco.widget instanceof TransclusionPillWidget),
    ).toHaveLength(1)
  })

  test('without loadNote: pill only, no body widget', () => {
    const state = makeState('![[Alpha]]\n\nx', { selection: 12 })
    expect(bodyWidgets(state)).toHaveLength(0)
    expect(
      inlineDecorations(state).filter((deco) => deco.widget instanceof TransclusionPillWidget),
    ).toHaveLength(1)
  })

  test('missing resolution: pill only, no body widget', () => {
    const state = expandedState('![[missing]]\n\nx', provider)
    expect(bodyWidgets(state)).toHaveLength(0)
    expect(
      inlineDecorations(state).filter((deco) => deco.widget instanceof TransclusionPillWidget),
    ).toHaveLength(1)
  })

  test('image embeds are untouched by loadNote', () => {
    const state = expandedState('![[img.png]]\n\nx', provider)
    const block = collect(state.field(blockWidgetField))
    expect(block).toHaveLength(1)
    expect(block[0]?.widget).toBeInstanceOf(ImageWidget)
  })

  test('pending shows a loading container, then swaps to rendered content', async () => {
    const view = new EditorView({
      state: expandedState('![[Alpha#Heading]]\n\nx', provider),
      parent: document.body,
    })
    try {
      expect(view.dom.querySelector('.cm-transclusion-loading')).not.toBeNull()
      expect(view.dom.querySelector('.cm-transclusion-embed')).toBeNull()
      await settle()
      expect(transclusionCache.peek('notes/alpha.md#Heading^')?.status).toBe('ready')
      const embed = view.dom.querySelector('.cm-transclusion-embed')
      expect(embed?.innerHTML).toContain('Heading content')
      // Depth 1: a nested embed would arrive as an inert <markdown-embed>.
      expect(view.dom.querySelector('.cm-transclusion-loading')).toBeNull()
    } finally {
      view.destroy()
    }
  })

  test('load miss and fragment miss fall back to an empty container', async () => {
    const gone = loadingProvider(() => ({}))
    const view = new EditorView({
      state: expandedState('![[Alpha]]\n\nx', gone),
      parent: document.body,
    })
    try {
      await settle()
      expect(transclusionCache.peek('notes/alpha.md#^')?.status).toBe('error')
      const fallback = view.dom.querySelector('.cm-transclusion-fallback')
      expect(fallback?.textContent).toBe('')
      // The pill above remains the fallback UI.
      expect(view.dom.querySelector('.cm-transclusion-pill')).not.toBeNull()
    } finally {
      view.destroy()
    }
    expect(transclusionCache.peek('notes/alpha.md#Nope^')).toBeUndefined()
    const sliceMiss = expandedState('![[Alpha#Nope]]\n\nx', provider)
    const view2 = new EditorView({ state: sliceMiss, parent: document.body })
    try {
      await settle()
      expect(transclusionCache.peek('notes/alpha.md#Nope^')?.status).toBe('error')
      expect(view2.dom.querySelector('.cm-transclusion-fallback')).not.toBeNull()
    } finally {
      view2.destroy()
    }
  })

  test('requestRedraw marks the cache stale and a changed body re-renders', async () => {
    let body = ALPHA_BODY
    const mutable = loadingProvider(() => ({ 'notes/alpha.md': body }))
    const view = new EditorView({
      state: expandedState('![[Alpha]]\n\nx', mutable),
      parent: document.body,
    })
    try {
      await settle()
      expect(view.dom.querySelector('.cm-transclusion-embed')?.innerHTML).toContain('intro line')
      body = 'rewritten body\n'
      requestRedraw(view)
      await settle()
      expect(view.dom.querySelector('.cm-transclusion-embed')?.innerHTML).toContain(
        'rewritten body',
      )
    } finally {
      view.destroy()
    }
  })
})

describe('the fold header', () => {
  beforeEach(() => {
    transclusionCache.clear()
    transclusionMeta.clear()
  })

  test('an expanded embed opens under a toggle, and folding hides only its body', async () => {
    const view = new EditorView({
      state: expandedState('![[Alpha]]\n\nx', kindedProvider('skill')),
      parent: document.body,
    })
    try {
      await settle()
      const embed = view.dom.querySelector('.cm-transclusion-embed')
      const fold = embed?.querySelector('.cm-transclusion-fold') as HTMLElement | null
      expect(fold?.getAttribute('aria-expanded')).toBe('true')
      expect(embed?.querySelector('.cm-transclusion-body')?.textContent).toContain('intro line')

      fold?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(embed?.classList.contains('cm-transclusion-collapsed')).toBe(true)
      expect(fold?.getAttribute('aria-expanded')).toBe('false')
      // Folding is a class on the widget: the pill above and the document
      // text are untouched.
      expect(view.dom.querySelector('.cm-transclusion-pill')).not.toBeNull()
      expect(view.state.doc.toString()).toBe('![[Alpha]]\n\nx')
      expect(embed?.querySelector('.cm-transclusion-body')?.textContent).toContain('intro line')

      fold?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(embed?.classList.contains('cm-transclusion-collapsed')).toBe(false)
    } finally {
      view.destroy()
    }
  })

  test('the badge names the kind the loaded note carried', async () => {
    const view = new EditorView({
      state: expandedState('![[Alpha]]\n\nx', kindedProvider('command')),
      parent: document.body,
    })
    try {
      await settle()
      expect(view.dom.querySelector('.cm-transclusion-kind')?.textContent).toBe('command')
    } finally {
      view.destroy()
    }
  })

  test('a note whose loader named no icon badges its kind alone', async () => {
    const seen: string[] = []
    const state = makeState('![[Alpha]]\n\nx', {
      selection: 12,
      overrides: {
        provider: kindedProvider('command'),
        renderIcon(name: string) {
          seen.push(name)
          return document.createElement('i')
        },
      },
    })
    const view = new EditorView({ state, parent: document.body })
    try {
      await settle()
      expect(view.dom.querySelector('.cm-transclusion-kind')?.textContent).toBe('command')
      // No placeholder glyph, and the host is never asked for one.
      expect(view.dom.querySelector('.cm-transclusion-kind i')).toBeNull()
      expect(seen).toEqual([])
    } finally {
      view.destroy()
    }
  })

  test('an icon token is rendered through the host, beside the kind', async () => {
    const seen: string[] = []
    const state = makeState('![[Alpha]]\n\nx', {
      selection: 12,
      overrides: {
        provider: kindedProvider('agent', 'i-lucide-bot'),
        renderIcon(name: string) {
          seen.push(name)
          const el = document.createElement('i')
          el.className = name
          return el
        },
      },
    })
    const view = new EditorView({ state, parent: document.body })
    try {
      await settle()
      expect(seen).toEqual(['i-lucide-bot'])
      expect(view.dom.querySelector('.cm-transclusion-kind .i-lucide-bot')).not.toBeNull()
    } finally {
      view.destroy()
    }
  })

  test('an unedited save of a note with an embed emits the bytes it opened with', async () => {
    const doc = '# Host\n\n![[Alpha]]\n\ntail\n'
    const saved: string[] = []
    const state = makeState(doc, {
      selection: doc.length,
      overrides: { provider: kindedProvider('skill'), onSave: (text: string) => saved.push(text) },
    })
    const view = new EditorView({ state, parent: document.body })
    try {
      await settle()
      // Expanded, then folded, then expanded again: none of it is an edit.
      const fold = view.dom.querySelector('.cm-transclusion-fold') as HTMLElement | null
      expect(fold).not.toBeNull()
      fold?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      fold?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(saveDocument(view)).toBe(true)
      expect(saved).toEqual([doc])
    } finally {
      view.destroy()
    }
  })

  test('a note that named no kind gets a toggle and no badge', async () => {
    const view = new EditorView({
      state: expandedState(
        '![[Alpha]]\n\nx',
        loadingProvider(() => ({ 'notes/alpha.md': ALPHA_BODY })),
      ),
      parent: document.body,
    })
    try {
      await settle()
      expect(view.dom.querySelector('.cm-transclusion-fold')).not.toBeNull()
      expect(view.dom.querySelector('.cm-transclusion-kind')).toBeNull()
    } finally {
      view.destroy()
    }
  })
})

/** Let the loader promise chain settle and any resulting redraw dispatch. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}
