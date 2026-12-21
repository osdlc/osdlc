/**
 * Gated benchmarks for the live-preview editor (bench/README.md in the
 * repository root). Documents are the corpus fixtures under
 * `tests/fixtures/corpus/` plus a deterministic 10k-line synthetic note. Per
 * document there are three cases:
 *
 * - `inline-viewport`: the inline decoration layer over the first ~120 lines,
 *   the shape of a viewport pass.
 * - `block-full`: the block decoration layer over the whole document.
 * - `mode-switch`: reconfigure live to source plus a rebuild of both layers
 *   on the resulting state.
 *
 * Two open cases over a 32 000-line synthetic note (about 707 KB, past the
 * large-file guard), `open-source` and `open-live`, time `EditorState.create`
 * alone. `cell-type` times one keystroke in an open cell of a 300-row table.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { test } from 'vitest'

import { runCases } from '../../../../bench/suite.ts'
import { buildBlockDecorations, buildInlineDecorations } from '../src/decorations.ts'
import { markdownEditorExtensions } from '../src/extensions.ts'
import { activeCellEditor } from '../src/plugins/table-cell-editor.ts'
import { modeCompartment, modeFacet, redrawEffect } from '../src/state.ts'
import type { EditorIndexProvider } from '../src/types.ts'
import { syntheticNote } from '../tests/synthetic.ts'

const corpusDir = fileURLToPath(new URL('../tests/fixtures/corpus/', import.meta.url))

// The decoration builders never touch the index asynchronously, so a minimal
// provider keeps the benchmark about tree walking, not vault lookups.
// `img.png` resolves so the synthetic note's embeds place real block widgets.
const provider: EditorIndexProvider = {
  async searchNotes() {
    return []
  },
  async searchTags() {
    return []
  },
  resolveLink: (target) =>
    target === 'img.png'
      ? { kind: 'attachment', path: 'assets/img.png', display: 'img.png' }
      : { kind: 'missing', display: target },
  assetUrl: (target) => (target === 'img.png' ? '/assets/img.png' : null),
}

const docs = [
  ...readdirSync(corpusDir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => ({ name: f, doc: readFileSync(corpusDir + f, 'utf8') })),
  { name: 'synthetic-10k', doc: syntheticNote(10_000) },
]

/** A state over `doc` with its whole parse done, so the cases time decoration building, not parsing. */
function warmState(name: string, doc: string): EditorState {
  const state = EditorState.create({
    doc,
    extensions: markdownEditorExtensions({ provider, mode: 'live' }),
  })
  if (ensureSyntaxTree(state, state.doc.length, 5000) === null) {
    throw new Error(`parse budget expired warming ${name}`)
  }
  // `syntaxTree(state)` reads a snapshot taken when the state was built, so an
  // empty update re-snapshots the now-complete tree.
  return state.update({}).state
}

test('decorations', ({ bench }) =>
  runCases(
    bench,
    Object.fromEntries(
      docs.flatMap(({ name, doc }) => {
        const state = warmState(name, doc)
        const viewport = { from: 0, to: state.doc.line(Math.min(120, state.doc.lines)).to }
        return [
          [
            `${name} inline-viewport`,
            () => {
              buildInlineDecorations(state, [viewport])
            },
          ],
          [
            `${name} block-full`,
            () => {
              buildBlockDecorations(state)
            },
          ],
          [
            `${name} mode-switch`,
            () => {
              const tr = state.update({
                effects: modeCompartment.reconfigure(modeFacet.of('source')),
              })
              buildInlineDecorations(tr.state, [viewport])
              buildBlockDecorations(tr.state)
            },
          ],
        ]
      }),
    ),
  ))

const large = syntheticNote(32_000)

test('open', ({ bench }) =>
  runCases(bench, {
    source: () => {
      EditorState.create({
        doc: large,
        extensions: markdownEditorExtensions({ provider, mode: 'source' }),
      })
    },
    live: () => {
      EditorState.create({
        doc: large,
        extensions: markdownEditorExtensions({ provider, mode: 'live' }),
      })
    },
  }))

test('table-cell', ({ bench }) => {
  // Needs a DOM, so happy-dom is registered here, after the DOM-free cases are set up.
  if (typeof globalThis.document === 'undefined') GlobalRegistrator.register()
  const rows = Array.from(
    { length: 300 },
    (_, r) => `| r${r} | **b${r}** | \`c${r}\` | [d](https://example.com/${r}) | e ${r} |`,
  )
  const doc = [
    '# Big table',
    '',
    '| A | B | C | D | E |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
  ].join('\n')
  const state = EditorState.create({
    doc,
    extensions: markdownEditorExtensions({ provider, mode: 'live', tableEditing: 'cell' }),
  })
  ensureSyntaxTree(state, state.doc.length, 5000)
  const view = new EditorView({ state, parent: document.body })
  view.dispatch({ effects: redrawEffect.of(null) })
  const target = Array.from(view.dom.querySelectorAll('.cm-table-widget td')).find(
    (cell) => cell.textContent === 'e 150',
  )
  target?.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }))
  const inner = activeCellEditor(view)
  if (!inner) throw new Error('bench: no cell editor opened')
  // Always a new source, so a table render cache never hides the cost.
  return runCases(bench, {
    type: () => {
      inner.dispatch({
        changes: { from: inner.state.doc.length, insert: 'x' },
        userEvent: 'input.type',
      })
    },
  }).finally(() => view.destroy())
})
