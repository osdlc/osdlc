import { codeDiffDocument, codeDiffLines } from '@osdlc/code-editor'
import { CodeSurface } from '@osdlc/code-editor/vue'
import { EditorView } from '@codemirror/view'
import { createApp, defineComponent, h, nextTick, ref, type App, type Component } from 'vue'
import { afterEach, expect, test } from 'vitest'

let app: App | undefined
afterEach(() => app?.unmount())

function mount(component: Component): HTMLElement {
  const root = document.createElement('div')
  app = createApp(component)
  app.mount(root)
  return root
}

test('an editable file, bound to a ref', async () => {
  const text = ref('{ "port": 8080 }')
  const root = mount(
    defineComponent(
      () => () =>
        h(CodeSurface, {
          content: text.value,
          'onUpdate:content': (next: string) => (text.value = next),
          label: 'app.json',
          path: 'config/app.json',
          readOnly: false,
        }),
    ),
  )
  const view = EditorView.findFromDOM(root.querySelector<HTMLElement>('.cm-editor')!)!
  view.dispatch({ changes: { from: 10, to: 14, insert: '9090' } })
  expect(text.value).toBe('{ "port": 9090 }')

  text.value = '{}'
  await nextTick()
  expect(view.state.doc.toString()).toBe('{}')
})

test('a diff, read-only', () => {
  const diff = codeDiffDocument([
    {
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: 1,
      header: '',
      lines: [{ kind: 'add', oldNo: null, newNo: 1, text: 'first line' }],
    },
  ])
  // Made once: a new array on each render would replace the extension each time.
  const extensions = [codeDiffLines(diff.rows, diff.digits)]
  const root = mount(() =>
    h(CodeSurface, {
      content: diff.text,
      label: 'Diff of notes.txt',
      language: 'plain',
      gutter: false,
      extensions,
    }),
  )
  expect(root.querySelector('.cm-diff-add')?.textContent).toBe('Added: first line')
})
