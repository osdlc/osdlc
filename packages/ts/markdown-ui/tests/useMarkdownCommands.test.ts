/**
 * Reactivity of the catalogue window against a real headless EditorView
 * (jsdom): states refresh on selection/doc change through the appended
 * update listener, `run` dispatches, and the palette projection keeps the
 * contribution shape.
 */

import { describe, expect, test } from 'vitest'

const { effectScope, shallowRef } = await import('vue')
const { EditorState } = await import('@codemirror/state')
const { EditorView } = await import('@codemirror/view')
const { markdownEditorExtensions } = await import('@osdlc/markdown-editor')
const { projectMarkdownCommands, useMarkdownCommands } =
  await import('../app/composables/useMarkdownCommands')

type LinkResolution = import('@osdlc/markdown-editor').LinkResolution

/** Minimal vault seam; nothing here resolves. */
const provider = {
  searchNotes: async () => [],
  searchTags: async () => [],
  resolveLink: (target: string): LinkResolution => ({ kind: 'missing', display: target }),
  assetUrl: () => null,
}

function mount(doc: string) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: markdownEditorExtensions({ provider }) }),
    parent: host,
  })
  const viewRef = shallowRef<InstanceType<typeof EditorView> | null>(view)
  const scope = effectScope()
  const api = scope.run(() => useMarkdownCommands(viewRef))
  if (!api) throw new Error('a fresh effect scope must run its setup')
  return {
    view,
    viewRef,
    api,
    dispose: () => {
      scope.stop()
      view.destroy()
      host.remove()
    },
  }
}

describe('useMarkdownCommands', () => {
  test('no view: empty commands and states, run refuses', () => {
    const viewRef = shallowRef<InstanceType<typeof EditorView> | null>(null)
    const scope = effectScope()
    const api = scope.run(() => useMarkdownCommands(viewRef))
    if (!api) throw new Error('a fresh effect scope must run its setup')
    expect([...api.commands.value]).toEqual([])
    expect(api.states.value).toEqual({})
    expect(api.run('format.bold')).toBe(false)
    scope.stop()
  })

  test('exposes the catalogue and its states', () => {
    const { api, dispose } = mount('plain text')
    const ids = api.commands.value.map((command) => command.id)
    expect(ids).toContain('format.bold')
    expect(ids).toContain('link.insert')
    expect(api.states.value['format.bold']).toEqual({ active: false, enabled: true })
    // No onSave in options, so the save command reports disabled.
    expect(api.states.value['editor.save']?.enabled).toBe(false)
    dispose()
  })

  test('states refresh on selection movement', () => {
    // Bold away from position 0 — a cursor touching a node's edge counts as inside.
    const { api, view, dispose } = mount('plain **bold** end')
    expect(api.states.value['format.bold']?.active).toBe(false)

    view.dispatch({ selection: { anchor: 10 } })
    expect(api.states.value['format.bold']?.active).toBe(true)

    view.dispatch({ selection: { anchor: 17 } })
    expect(api.states.value['format.bold']?.active).toBe(false)
    dispose()
  })

  test('run dispatches the command and states follow the doc change', () => {
    const { api, view, dispose } = mount('word')
    view.dispatch({ selection: { anchor: 0, head: 4 } })

    expect(api.run('format.bold')).toBe(true)
    expect(view.state.sliceDoc()).toBe('**word**')
    expect(api.states.value['format.bold']?.active).toBe(true)

    expect(api.run('no.such.command')).toBe(false)
    dispose()
  })

  test('a swapped-in view is picked up and listened to', () => {
    const { api, viewRef, dispose } = mount('one')
    const first = viewRef.value
    if (!first) throw new Error('mount must create a view')

    const host = document.createElement('div')
    document.body.appendChild(host)
    const second = new EditorView({
      state: EditorState.create({
        doc: 'x **two**',
        extensions: markdownEditorExtensions({ provider }),
      }),
      parent: host,
    })
    viewRef.value = second

    expect(api.states.value['format.bold']?.active).toBe(false)
    second.dispatch({ selection: { anchor: 5 } })
    expect(api.states.value['format.bold']?.active).toBe(true)

    second.destroy()
    host.remove()
    dispose()
  })
})

describe('projectMarkdownCommands', () => {
  test('projects the contribution shape with prefixed titles', () => {
    const { api, view, dispose } = mount('word')
    view.dispatch({ selection: { anchor: 0, head: 4 } })

    const rows = projectMarkdownCommands([...api.commands.value], api.run)
    const bold = rows.find((row) => row.id === 'format.bold')
    expect(bold?.title).toBe('Markdown: Bold')
    expect(bold?.keybinding).toBe('mod+b')

    bold?.run()
    expect(view.state.sliceDoc()).toBe('**word**')

    const save = rows.find((row) => row.id === 'editor.save')
    // `slash: false` commands still project; palettes filter on their own terms.
    expect(save?.title).toBe('Markdown: Save')
    dispose()
  })

  test('honors a custom title prefix and omits absent keybindings', () => {
    const rows = projectMarkdownCommands(
      [{ id: 'x', label: 'X', group: 'editor', run: () => true }],
      () => true,
      { titlePrefix: 'Doc: ' },
    )
    expect(rows[0]?.title).toBe('Doc: X')
    expect(rows[0] && 'keybinding' in rows[0]).toBe(false)
  })
})
