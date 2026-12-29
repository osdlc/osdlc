import { afterEach, describe, expect, test } from 'vitest'

import { EditorView, runScopeHandlers } from '@codemirror/view'
import { mount, type VueWrapper } from '@vue/test-utils'

import CodeSurface from '../src/vue/CodeSurface.vue'
import { codeDiffDocument, codeDiffLines } from '../src/diff.ts'
import { codeHiddenCharacters } from '../src/hiddenCharacters.ts'
import { winningValue } from './support/cascade.ts'

let wrapper: VueWrapper | null = null

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

function surface(props: Record<string, unknown>): VueWrapper {
  wrapper = mount(CodeSurface, {
    props: { content: '', label: 'job.yaml', language: 'plain', ...props },
    attachTo: document.body,
  })
  return wrapper
}

const root = () => wrapper!.element as HTMLElement
const markers = () => [...root().querySelectorAll<HTMLElement>('.cm-specialChar')]
const drawn = () => root().querySelector('.cm-content')!.textContent
const viewOf = () => EditorView.findFromDOM(root().querySelector<HTMLElement>('.cm-editor')!)!
const hex = (code: number) => `U+${code.toString(16).toUpperCase().padStart(4, '0')}`

const BIDI = [
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
]
const INVISIBLE = [
  0x0000, 0x001b, 0x00ad, 0x034f, 0x115f, 0x1160, 0x17b4, 0x180e, 0x200b, 0x2060, 0x2064, 0x206a,
  0x3164, 0xfe00, 0xfeff, 0xffa0, 0xfff0, 0x1bca0, 0x1d173, 0xe0001, 0xe0041, 0xe007f, 0xe0100,
]

describe('CodeSurface marks the characters that hide or reorder text', () => {
  test.each([...BIDI, ...INVISIBLE].map((code) => [hex(code), code] as const))(
    '%s is drawn as a named marker, not as itself',
    (_, code) => {
      const char = String.fromCodePoint(code)
      surface({ content: `run a${char}b` })
      expect(markers()).toHaveLength(1)
      expect(markers()[0]!.title).toContain(hex(code))
      expect(markers()[0]!.getAttribute('aria-label')).toBe(markers()[0]!.title)
      expect(drawn()).not.toContain(char)
    },
  )

  test('each hidden character gets its own marker', () => {
    const hidden = [...'curl'].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')
    surface({ content: `echo ok${hidden}` })
    expect(markers()).toHaveLength(4)
  })

  test('the name says what is known of the character', () => {
    surface({ content: 'a\u202eb\u202ac\u{e0063}' })
    expect(markers().map((el) => el.title)).toEqual([
      'Hidden character U+202E: right-to-left override',
      'Hidden character U+202A: left-to-right embedding',
      'Hidden character U+E0063: tag "c"',
    ])
  })

  test('typing and deleting beside a tag character keep the markers right', () => {
    surface({ content: 'a\u{e0041}\u{e0042}b', readOnly: false })
    const view = viewOf()
    // Each tag character is two code units: they start at 1 and 3.
    view.dispatch({ changes: { from: 3, insert: 'x' } })
    expect(markers()).toHaveLength(2)
    expect(drawn()).toBe('a\u2022x\u2022b')
    view.dispatch({ changes: { from: 1, to: 3 } })
    expect(markers().map((el) => el.title)).toEqual(['Hidden character U+E0042: tag "B"'])
    expect(drawn()).toBe('ax\u2022b')
  })

  test('an editable surface and a diff mark them too', () => {
    surface({ content: 'a\u202eb', readOnly: false })
    expect(markers()).toHaveLength(1)
    wrapper!.unmount()

    const lines = [{ kind: 'add' as const, oldNo: null, newNo: 1, text: 'a\u202eb' }]
    const hunk = { oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, header: '', lines }
    const diff = codeDiffDocument([hunk])
    surface({ content: diff.text, extensions: [codeDiffLines(diff.rows, diff.digits)] })
    expect(markers()).toHaveLength(1)
  })

  test.each([
    ['plain text and a tab', 'run: echo "hi"\n\techo done'],
    ['a joined emoji', '\u{1f469}\u200d\u{1f4bb} \u2764\ufe0f'],
    ['a Persian word', '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645'],
    ['accents and other scripts', 'caf\u00e9 \u05e9\u05dc\u05d5\u05dd \u65e5\u672c\u8a9e'],
  ])('%s gets no marker', (_, content) => {
    surface({ content })
    expect(markers()).toHaveLength(0)
  })

  test('a host that mounts the extension too still gets one marker each', () => {
    surface({ content: 'a\u202eb', extensions: [codeHiddenCharacters()] })
    expect(markers()).toHaveLength(1)
  })

  test('an edit and a save keep the characters', () => {
    const content = 'a\u202eb\u200bc\u{e0041}'
    const emitted: string[] = []
    const saved: string[] = []
    surface({
      content,
      readOnly: false,
      'onUpdate:content': (value: string) => emitted.push(value),
      onSave: (value: string) => saved.push(value),
    })
    const view = viewOf()
    view.dispatch({ changes: { from: 0, insert: 'x' } })
    expect(emitted).toEqual([`x${content}`])
    const mac = /Mac/.test(navigator.platform)
    const save = new KeyboardEvent('keydown', { key: 's', ctrlKey: !mac, metaKey: mac })
    runScopeHandlers(view, save, 'editor')
    expect(saved).toEqual([`x${content}`])
  })

  test('a control keeps its own picture', () => {
    surface({ content: 'a\u001bb' })
    expect(drawn()).toBe('a\u241bb')
  })

  // The known limit that the README states.
  test('a joiner between Latin letters gets no marker', () => {
    surface({ content: 'ad\u200dmin' })
    expect(markers()).toHaveLength(0)
  })

  test('the marker takes its colour from a token, not from CodeMirror', () => {
    surface({ content: 'a\u202eb' })
    expect(winningValue(markers()[0]!, ['color'])).toContain('var(--ds-status-error-ink')
  })
})
