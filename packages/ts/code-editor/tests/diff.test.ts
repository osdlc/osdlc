import { describe, expect, test } from 'vitest'

import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

import {
  codeDiffDecorations,
  codeDiffDocument,
  codeDiffGutterText,
  codeDiffLines,
  type CodeDiffHunk,
} from '../src/diff.ts'
import { codeSurfaceTheme } from '../src/theme.ts'
import { isTranslucentWash, winningBackground } from './support/cascade.ts'

const HUNKS: CodeDiffHunk[] = [
  {
    oldStart: 1,
    oldLines: 3,
    newStart: 1,
    newLines: 3,
    header: '# Plan',
    lines: [
      { kind: 'context', oldNo: 1, newNo: 1, text: 'one' },
      { kind: 'del', oldNo: 2, newNo: null, text: 'two' },
      { kind: 'add', oldNo: null, newNo: 2, text: 'TWO' },
      { kind: 'context', oldNo: 3, newNo: 3, text: 'three' },
    ],
  },
  {
    oldStart: 40,
    oldLines: 1,
    newStart: 40,
    newLines: 2,
    header: '',
    lines: [
      { kind: 'context', oldNo: 40, newNo: 40, text: 'forty' },
      { kind: 'add', oldNo: null, newNo: 41, text: 'forty-one' },
    ],
  },
]

describe('codeDiffDocument', () => {
  test('one header row per hunk, then its lines, numbered by side', () => {
    const doc = codeDiffDocument(HUNKS)
    expect(doc.text.split('\n')).toEqual([
      '@@ -1,3 +1,3 @@ # Plan',
      'one',
      'two',
      'TWO',
      'three',
      '@@ -40 +40,2 @@',
      'forty',
      'forty-one',
    ])
    expect(doc.rows.map((r) => r.kind)).toEqual([
      'hunk',
      'context',
      'del',
      'add',
      'context',
      'hunk',
      'context',
      'add',
    ])
    expect(doc.rows[2]).toEqual({ kind: 'del', oldNo: 2, newNo: null })
    expect(doc.rows[3]).toEqual({ kind: 'add', oldNo: null, newNo: 2 })
    expect(doc.digits).toBe(2)
  })

  test('a missing final newline gets a note after the last line of that side', () => {
    const doc = codeDiffDocument(
      [
        {
          oldStart: 1,
          oldLines: 2,
          newStart: 1,
          newLines: 2,
          header: '',
          lines: [
            { kind: 'context', oldNo: 1, newNo: 1, text: 'a' },
            { kind: 'del', oldNo: 2, newNo: null, text: 'b' },
            { kind: 'add', oldNo: null, newNo: 2, text: 'b' },
          ],
        },
      ],
      { old: true, new: false },
    )
    expect(doc.text.split('\n')).toEqual([
      '@@ -1,2 +1,2 @@',
      'a',
      'b',
      'No newline at end of file',
      'b',
    ])
    expect(doc.rows[3]!.kind).toBe('note')
  })

  test('both sides ending on one shared line get one note', () => {
    const doc = codeDiffDocument(
      [
        {
          oldStart: 1,
          oldLines: 2,
          newStart: 1,
          newLines: 2,
          header: '',
          lines: [
            { kind: 'del', oldNo: 1, newNo: null, text: 'x' },
            { kind: 'add', oldNo: null, newNo: 1, text: 'y' },
            { kind: 'context', oldNo: 2, newNo: 2, text: 'end' },
          ],
        },
      ],
      { old: true, new: true },
    )
    expect(doc.rows.filter((r) => r.kind === 'note')).toHaveLength(1)
    expect(doc.rows.at(-1)!.kind).toBe('note')
  })
})

describe('codeDiffDocument notes', () => {
  test('two sides that end without a newline on different lines get a note each', () => {
    const doc = codeDiffDocument(
      [
        {
          oldStart: 1,
          oldLines: 1,
          newStart: 1,
          newLines: 1,
          header: '',
          lines: [
            { kind: 'del', oldNo: 1, newNo: null, text: 'x' },
            { kind: 'add', oldNo: null, newNo: 1, text: 'y' },
          ],
        },
      ],
      { old: true, new: true },
    )
    expect(doc.rows.map((r) => r.kind)).toEqual(['hunk', 'del', 'note', 'add', 'note'])
    expect(doc.text.split('\n').slice(1)).toEqual([
      'x',
      'No newline at end of file',
      'y',
      'No newline at end of file',
    ])
  })
})

describe('codeDiffDocument carriage returns', () => {
  test('a CRLF line and a lone CR stay one row each, so rows line up with the document', () => {
    const doc = codeDiffDocument([
      {
        oldStart: 1,
        oldLines: 2,
        newStart: 1,
        newLines: 2,
        header: 'Plan\r',
        lines: [
          { kind: 'del', oldNo: 1, newNo: null, text: 'one\r' },
          { kind: 'add', oldNo: null, newNo: 1, text: 'one\rtwo' },
          { kind: 'context', oldNo: 2, newNo: 2, text: 'last\r' },
        ],
      },
    ])
    const state = EditorState.create({ doc: doc.text })
    expect(state.doc.lines).toBe(doc.rows.length)
    expect(state.doc.line(1).text).toBe('@@ -1,2 +1,2 @@ Plan')
    expect(state.doc.line(2).text).toBe('one')
    expect(state.doc.line(3).text).toBe('one\u240dtwo')
    expect(state.doc.line(4).text).toBe('last')
  })
})

describe('codeDiffDecorations', () => {
  const doc = codeDiffDocument(HUNKS)
  const state = EditorState.create({ doc: doc.text })

  function classesIn(from: number, to: number): Map<number, string> {
    const out = new Map<number, string>()
    codeDiffDecorations(state.doc, doc.rows, [{ from, to }]).between(
      from,
      to,
      (start, _end, deco) => {
        const cls = deco.spec.class as string | undefined
        if (cls) out.set(state.doc.lineAt(start).number, cls)
      },
    )
    return out
  }

  test('marks added, removed, header and note lines; context lines carry nothing', () => {
    const marked = classesIn(0, state.doc.length)
    expect(marked.get(1)).toBe('cm-diff-hunk')
    expect(marked.get(2)).toBeUndefined()
    expect(marked.get(3)).toBe('cm-diff-del')
    expect(marked.get(4)).toBe('cm-diff-add')
    expect(marked.get(8)).toBe('cm-diff-add')
  })

  test('builds decorations for the given ranges only', () => {
    const line4 = state.doc.line(4)
    const marked = classesIn(line4.from, line4.to)
    expect([...marked.keys()]).toEqual([4])
  })

  test('two ranges on one line decorate it once', () => {
    const { from, to } = state.doc.line(4)
    const ranges = [
      { from, to: from + 1 },
      { from: from + 2, to },
    ]
    // One line class and one screen-reader label.
    expect(codeDiffDecorations(state.doc, doc.rows, ranges).size).toBe(2)
  })

  test('a 20,000-line document costs only its visible lines', () => {
    const lines = Array.from({ length: 20_000 }, (_, i) => ({
      kind: i % 2 ? ('add' as const) : ('del' as const),
      oldNo: i % 2 ? null : i + 1,
      newNo: i % 2 ? i + 1 : null,
      text: `line ${i}`,
    }))
    const big = codeDiffDocument([
      { oldStart: 1, oldLines: 10_000, newStart: 1, newLines: 10_000, header: '', lines },
    ])
    const bigState = EditorState.create({ doc: big.text })
    const visible = { from: bigState.doc.line(5_000).from, to: bigState.doc.line(5_040).to }
    let count = 0
    codeDiffDecorations(bigState.doc, big.rows, [visible]).between(0, bigState.doc.length, () => {
      count++
    })
    // A line class plus a screen-reader label per changed line.
    expect(count).toBe(41 * 2)
  })
})

describe('codeDiffGutterText', () => {
  test('old and new numbers and a sign, blank where a side has none', () => {
    expect(codeDiffGutterText({ kind: 'add', oldNo: null, newNo: 7 })).toEqual(['', '7', '+'])
    expect(codeDiffGutterText({ kind: 'del', oldNo: 9, newNo: null })).toEqual(['9', '', '−'])
    expect(codeDiffGutterText({ kind: 'context', oldNo: 3, newNo: 4 })).toEqual(['3', '4', ''])
    expect(codeDiffGutterText({ kind: 'hunk', oldNo: null, newNo: null })).toEqual(['', '', ''])
  })
})

// drawSelection paints the selection in a layer BEHIND the lines, so an opaque
// wash on a hunk-header row hides a selection that crosses it.
describe('codeDiffLines washes', () => {
  // Only the header wash is built here; add and del read --ds-diff-*-bg, which
  // @osdlc/ui defines as mixes against transparent.
  test('the hunk-header wash stays translucent whatever the tokens resolve to', () => {
    const doc = codeDiffDocument(HUNKS)
    const view = new EditorView({
      parent: document.body.appendChild(document.createElement('div')),
      state: EditorState.create({ doc: doc.text, extensions: codeDiffLines(doc.rows, doc.digits) }),
    })
    try {
      const line = document.createElement('div')
      line.className = 'cm-line cm-diff-hunk'
      view.contentDOM.appendChild(line)
      expect(isTranslucentWash(winningBackground(line))).toBe(true)
    } finally {
      view.destroy()
      document.body.innerHTML = ''
    }
  })
})

// Guards the `&.cm-focused` twins of `diffTheme` in src/diff.ts. The hunk's twin only keeps
// the three rules consistent, since the wash is translucent over it, so it is not checked here.
describe('codeDiffLines tints under the active-line wash', () => {
  test.each([
    ['cm-diff-add', 'var(--ds-diff-add-bg'],
    ['cm-diff-del', 'var(--ds-diff-del-bg'],
  ])('a focused %s line keeps its tint', (cls, token) => {
    const doc = codeDiffDocument(HUNKS)
    const view = new EditorView({
      parent: document.body.appendChild(document.createElement('div')),
      state: EditorState.create({
        doc: doc.text,
        extensions: [codeDiffLines(doc.rows, doc.digits), codeSurfaceTheme],
      }),
    })
    try {
      view.dom.classList.add('cm-focused')
      const line = document.createElement('div')
      line.className = `cm-line ${cls} cm-activeLine`
      view.contentDOM.appendChild(line)
      expect(winningBackground(line)).toContain(token)
    } finally {
      view.destroy()
      document.body.innerHTML = ''
    }
  })
})

describe('codeDiffLines gutter', () => {
  test('each line has the marker of its own row', () => {
    const doc = codeDiffDocument(HUNKS)
    const view = new EditorView({
      parent: document.body.appendChild(document.createElement('div')),
      state: EditorState.create({ doc: doc.text, extensions: codeDiffLines(doc.rows, doc.digits) }),
    })
    try {
      const markers = [...view.dom.querySelectorAll('.cm-diff-marker')].map((marker) =>
        [...marker.children].map((cell) => cell.textContent).join('|'),
      )
      // The first is the spacer that holds the gutter's width.
      expect(markers).toEqual([
        '99|99|',
        '||',
        '1|1|',
        '2||−',
        '|2|+',
        '3|3|',
        '||',
        '40|40|',
        '|41|+',
      ])
    } finally {
      view.destroy()
      document.body.innerHTML = ''
    }
  })
})

describe('codeDiffLines follows the document', () => {
  test('a line added to the document takes the kind of its row', () => {
    const rows = codeDiffDocument(HUNKS).rows
    const view = new EditorView({
      parent: document.body.appendChild(document.createElement('div')),
      state: EditorState.create({ doc: '@@ -1 +1 @@\none', extensions: codeDiffLines(rows) }),
    })
    try {
      expect(view.dom.querySelector('.cm-line.cm-diff-del')).toBeNull()
      view.dispatch({ changes: { from: view.state.doc.length, insert: '\ntwo' } })
      expect(view.dom.querySelector('.cm-line.cm-diff-del')?.textContent).toBe('Removed: two')
    } finally {
      view.destroy()
      document.body.innerHTML = ''
    }
  })
})
