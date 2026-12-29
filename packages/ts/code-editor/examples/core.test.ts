import {
  codeDiffDocument,
  codeDiffHunkHeader,
  codeDiffLines,
  codeDiffPlainDocument,
  codeFileExtension,
  codeHiddenCharacters,
  codeHighlightStyle,
  codeLabelExtension,
  codeLanguageForPath,
  codeReadOnlyExtension,
  codeSaveKeymap,
  codeSurfaceTheme,
  codeVimExtension,
  loadCodeLanguage,
  type CodeDiffHunk,
} from '@osdlc/code-editor'
import { syntaxHighlighting } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, expect, test } from 'vitest'

let view: EditorView | undefined
afterEach(() => {
  view?.destroy()
  view = undefined
})

test('an editor of your own, without Vue', async () => {
  const path = 'config/app.yaml'
  const saved: string[] = []
  view = new EditorView({
    doc: 'port: 8080\n',
    extensions: [
      codeSurfaceTheme,
      await loadCodeLanguage(codeLanguageForPath(path)),
      codeLabelExtension(path),
      codeSaveKeymap((text) => saved.push(text)),
    ],
  })
  expect(codeFileExtension(path)).toBe('yaml')
  expect(view.contentDOM.getAttribute('aria-label')).toBe(path)
})

test('a read-only editor, with vim keys and the syntax colours alone', () => {
  const state = EditorState.create({
    doc: 'one',
    extensions: [
      codeVimExtension(true),
      codeReadOnlyExtension(true),
      syntaxHighlighting(codeHighlightStyle),
    ],
  })
  expect(state.readOnly).toBe(true)
})

test('a unified diff', () => {
  const hunk: CodeDiffHunk = {
    oldStart: 1,
    oldLines: 1,
    newStart: 1,
    newLines: 1,
    header: '',
    lines: [
      { kind: 'del', oldNo: 1, newNo: null, text: 'port: 8080' },
      { kind: 'add', oldNo: null, newNo: 1, text: 'port: 9090' },
    ],
  }
  const { text, rows, digits } = codeDiffDocument([hunk])
  view = new EditorView({
    doc: text,
    extensions: [codeSurfaceTheme, codeReadOnlyExtension(true), codeDiffLines(rows, digits)],
  })
  expect(view.state.doc.line(1).text).toBe(codeDiffHunkHeader(hunk))
  expect(view.dom.querySelectorAll('.cm-line.cm-diff-add')).toHaveLength(1)
})

test('a diff for a person who does not read git', () => {
  const { text, rows } = codeDiffPlainDocument([
    {
      oldStart: 9,
      oldLines: 0,
      newStart: 10,
      newLines: 1,
      header: '',
      lines: [{ kind: 'add', oldNo: null, newNo: 10, text: 'port: 9090' }],
    },
  ])
  expect(text).toBe('9 unchanged lines\nport: 9090')
  expect(rows.map((row) => row.kind)).toEqual(['note', 'add'])
})

test('hidden characters in an editor of your own', () => {
  view = new EditorView({
    doc: 'echo ok\u202e',
    extensions: [codeSurfaceTheme, codeHiddenCharacters()],
  })
  const marker = view.dom.querySelector<HTMLElement>('.cm-specialChar')
  expect(marker?.title).toBe('Hidden character U+202E: right-to-left override')
})
