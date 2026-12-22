/**
 * `MdLinkPopover` mounted for real over a headless EditorView (jsdom). Nuxt
 * UI's `UInput`/`UButton` are not registered outside Nuxt, so two minimal
 * stand-ins are: a bare `<input>` with `v-model`, and a bare `<button>`.
 * Everything else (the D-components, the engine, the edit path) is real.
 */
import { afterEach, describe, expect, test } from 'vitest'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  anchorContext,
  markdownEditorExtensions,
  type EditorAnchors,
  type LinkResolution,
} from '@osdlc/markdown-editor'
import { createApp, defineComponent, h, ref, type App } from 'vue'
import MdLinkPopover from '../app/components/MdLinkPopover.vue'
import type { MarkdownProvider } from '../app/utils/mdTypes'

const provider: MarkdownProvider = {
  searchNotes: () => Promise.resolve([{ path: 'notes/glossary.md', title: 'Glossary' }]),
  searchTags: () => Promise.resolve([]),
  resolveLink: (target) => ({ kind: 'missing', display: target }),
  assetUrl: () => null,
}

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

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const RECT = { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10 }

let mounted: { app: App; host: HTMLElement; view: EditorView } | null = null

afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted?.view.destroy()
  mounted = null
  document.body.innerHTML = ''
})

/** Mount the popover over a view of `doc` with the cursor `offset` into `needle`. */
function mountPopover(
  doc: string,
  needle: string,
  offset: number,
  options: { readOnly?: boolean; readonly?: { value: boolean } } = {},
): { view: EditorView; opened: LinkResolution[] } {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(doc.indexOf(needle) + offset),
      extensions: markdownEditorExtensions({ provider, readOnly: options.readOnly }),
    }),
    parent: document.body,
  })
  const anchors = {
    ...anchorContext(view.state),
    rects: { cursor: RECT, selection: null, link: RECT, table: null, block: null },
  } as EditorAnchors
  const opened: LinkResolution[] = []
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () =>
      h(MdLinkPopover, {
        anchors,
        view,
        provider,
        notePath: 'notes/a.md',
        readonly: options.readonly?.value,
        'onOpen-link': (resolution: LinkResolution) => opened.push(resolution),
      }),
  })
  app.component('UInput', UInput)
  app.component('UButton', UButton)
  app.config.warnHandler = () => {}
  app.mount(host)
  mounted = { app, host, view }
  return { view, opened }
}

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
/** The stand-in `UInput` renders the bare `<input>`, which takes the test id itself. */
const targetInput = () =>
  document.querySelector<HTMLInputElement>('input[data-testid="md-link-popover-target"]')
const aliasInput = () =>
  document.querySelector<HTMLInputElement>('input[data-testid="md-link-popover-alias"]')

describe('MdLinkPopover markdown targets', () => {
  test('a <…> destination is shown and opened without its angle brackets', async () => {
    const { opened } = mountPopover('see [docs](<my file.md>) here', 'docs', 1)
    await until(() => targetInput() !== null, 'the target input')
    expect(targetInput()?.value).toBe('my file.md')
    q('md-link-popover-open')?.click()
    expect(opened).toEqual([{ kind: 'external', path: 'my file.md', display: 'docs' }])
  })

  test.each([
    ['go [x](<a)b>) now', 'go [xY](<a)b>) now'],
    ['go [x](<a(b>) now', 'go [xY](<a(b>) now'],
    ['go [x](<>) now', 'go [xY](<>) now'],
  ])('a label-only edit of %j keeps the <…> destination as written', async (doc, expected) => {
    // The input shows the destination unwrapped. The brackets around it are
    // not only for whitespace: without them `a)b` ends at the `)` and `a(b`
    // never closes, and `<>` is an empty destination that has no bare form.
    const { view } = mountPopover(doc, '[x]', 1)
    await until(() => aliasInput() !== null, 'the label input')
    const alias = aliasInput()!
    alias.value = 'xY'
    alias.dispatchEvent(new Event('input', { bubbles: true }))
    alias.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await until(() => view.state.doc.toString() !== doc, 'the apply to land')
    expect(view.state.doc.toString()).toBe(expected)
  })
})

describe('MdLinkPopover on a read-only document', () => {
  test('offers Open only: no inputs and no Remove', async () => {
    mountPopover('see [[Alpha|Al]] here', 'Alpha', 1, { readOnly: true })
    await until(() => q('md-link-popover') !== null, 'the popover')
    expect(q('md-link-popover-open')).not.toBeNull()
    expect(q('md-link-popover-target')).toBeNull()
    expect(q('md-link-popover-alias')).toBeNull()
    expect(q('md-link-popover-remove')).toBeNull()
  })
})

describe('MdLinkPopover readonly prop', () => {
  test('follows a surface flipped to read-only while it is showing', async () => {
    // The view's own `readOnly` facet is not reactive and the running editor
    // keeps the one it was created with, so the surface's prop is what the
    // popover must follow.
    const readonly = ref(false)
    mountPopover('see [[Alpha|Al]] here', 'Alpha', 1, { readonly })
    await until(() => targetInput() !== null, 'the target input')
    readonly.value = true
    await until(() => targetInput() === null, 'the inputs to go')
    expect(q('md-link-popover-remove')).toBeNull()
    expect(q('md-link-popover-open')).not.toBeNull()
  })
})

describe('MdLinkPopover search results', () => {
  test('pressing a result does not take focus from the target input', async () => {
    // WebKit never focuses a pressed button, so the input's `focusout` comes
    // with no `relatedTarget` and closes the list before the click. The row
    // must swallow `mousedown` so the input is never blurred at all.
    mountPopover('see [[Alpha]] here', 'Alpha', 1)
    await until(() => targetInput() !== null, 'the target input')
    const input = targetInput()!
    input.value = 'glo'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await until(() => q('md-link-popover-result') !== null, 'a search result row')
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    q('md-link-popover-result')!.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
  })
})

describe('MdLinkPopover safety and round trips', () => {
  const type = (input: HTMLInputElement | null, value: string, enter = true) => {
    input!.value = value
    input!.dispatchEvent(new Event('input', { bubbles: true }))
    if (enter) input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  }

  test('Open emits nothing for a javascript: destination', async () => {
    const { opened } = mountPopover('see [click](javascript:alert(1)) here', 'click', 1)
    await until(() => targetInput() !== null, 'the target input')
    q('md-link-popover-open')?.click()
    expect(opened).toEqual([])
  })

  test('changing the URL and then back writes the original URL again', async () => {
    const { view } = mountPopover('see [x](a) here', '[x]', 1)
    await until(() => targetInput() !== null, 'the target input')
    type(targetInput(), 'b')
    await until(() => view.state.doc.toString() === 'see [x](b) here', 'the first apply')
    type(targetInput(), 'a')
    await until(() => view.state.doc.toString() === 'see [x](a) here', 'the second apply')
  })
})

describe('MdLinkPopover missing targets', () => {
  test('Open still emits for a missing wikilink', async () => {
    const { opened } = mountPopover('see [[New note]] here', 'New', 1)
    await until(() => q('md-link-popover-open') !== null, 'the open button')
    q('md-link-popover-open')?.click()
    expect(opened).toHaveLength(1)
    expect(opened[0]?.kind).toBe('missing')
  })
})
