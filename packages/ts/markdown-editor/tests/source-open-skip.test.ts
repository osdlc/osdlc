/**
 * Source-mode open path: the three widget StateFields (`blockReplaceField`,
 * `htmlBlockField`, `blockWidgetField`) skip their tree walk outside live
 * mode, the large-file guard keeps a 600 KB+ doc on that path even when
 * `mode: 'live'` is configured, and `EditorState.create` never forces a full
 * Lezer parse. All headless and deterministic — no timing assertions.
 */

import { describe, expect, test } from 'vitest'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { WidgetType } from '@codemirror/view'
import type { EditorPlugin } from '../src/index.ts'
import { blockWidgetField } from '../src/decorations.ts'
import { markdownEditorExtensions } from '../src/extensions.ts'
import { defineEditorPlugin } from '../src/plugin.ts'
import { htmlBlockField } from '../src/plugins/html-blocks.ts'
import { blockReplace, blockReplaceField } from '../src/plugins/widget-support.ts'
import {
  docBytesField,
  getMode,
  lineSeparatorFor,
  modeCompartment,
  modeFacet,
  modeForced,
} from '../src/state.ts'
import type { EditorMode } from '../src/types.ts'
import { syntheticNote } from './synthetic.ts'
import { stubProvider } from './helpers.ts'

class StubWidget extends WidgetType {
  toDOM(): HTMLElement {
    throw new Error('never rendered headless')
  }
}

/**
 * A host plugin replacing `HorizontalRule` with a counting `build`. No built-in
 * `blockReplace` handler claims that node (`core.hr` styles it inline).
 */
function spyPlugin(): { plugin: EditorPlugin; calls: () => number } {
  let calls = 0
  const plugin = defineEditorPlugin({
    id: 'host.hr-spy',
    extensions: blockReplace({
      name: 'HorizontalRule',
      build() {
        calls++
        return new StubWidget()
      },
    }),
  })
  return { plugin, calls: () => calls }
}

/** One of each construct the three fields react to. `img.png` resolves in the stub provider. */
const DOC = [
  '# Title',
  '',
  'Intro paragraph.',
  '',
  '---',
  '',
  '<details>',
  '<summary>More</summary>',
  'Hidden body.',
  '</details>',
  '',
  '![[img.png]]',
  '',
  'Closing line.',
].join('\n')

interface Fields {
  replace: number
  html: number
  widget: number
}

const fieldSizes = (state: EditorState): Fields => ({
  replace: state.field(blockReplaceField).size,
  html: state.field(htmlBlockField).size,
  widget: state.field(blockWidgetField).size,
})

const EMPTY: Fields = { replace: 0, html: 0, widget: 0 }

function expectPopulated(state: EditorState): void {
  const sizes = fieldSizes(state)
  expect(sizes.replace).toBeGreaterThan(0)
  expect(sizes.html).toBeGreaterThan(0)
  expect(sizes.widget).toBeGreaterThan(0)
}

/** `EditorState.create` only — no parse beyond CodeMirror's own initial slice. */
function open(
  doc: string,
  mode: EditorMode,
  extra: { plugins?: EditorPlugin[]; sourceModeThreshold?: number } = {},
): EditorState {
  return EditorState.create({
    doc,
    extensions: markdownEditorExtensions({ provider: stubProvider(), mode, ...extra }),
  })
}

/** Parse the whole doc, then re-snapshot so `syntaxTree(state)` sees the full tree. */
function fullyParsed(state: EditorState): EditorState {
  if (ensureSyntaxTree(state, state.doc.length, 5000) === null) {
    throw new Error('parse budget expired')
  }
  return state.update({}).state
}

const switchTo = (state: EditorState, mode: EditorMode): EditorState =>
  state.update({ effects: modeCompartment.reconfigure(modeFacet.of(mode)) }).state

describe('widget fields skip the tree walk in source mode', () => {
  test('blockReplace handler is never built and every field is empty, even on a full tree', () => {
    const { plugin, calls } = spyPlugin()
    const state = fullyParsed(open(DOC, 'source', { plugins: [plugin] }))
    expect(syntaxTree(state).length).toBe(state.doc.length)
    expect(calls()).toBe(0)
    expect(fieldSizes(state)).toEqual(EMPTY)
  })

  test('the same doc in live mode populates all three fields', () => {
    const { plugin, calls } = spyPlugin()
    const state = fullyParsed(open(DOC, 'live', { plugins: [plugin] }))
    expect(calls()).toBeGreaterThan(0)
    expectPopulated(state)
  })

  test('source -> live builds the widgets; live -> source drops them again', () => {
    const { plugin, calls } = spyPlugin()
    const source = fullyParsed(open(DOC, 'source', { plugins: [plugin] }))
    expect(calls()).toBe(0)

    const live = switchTo(source, 'live')
    expect(getMode(live)).toBe('live')
    const afterLive = calls()
    expect(afterLive).toBeGreaterThan(0)
    expectPopulated(live)

    const back = switchTo(live, 'source')
    expect(getMode(back)).toBe('source')
    expect(fieldSizes(back)).toEqual(EMPTY)
    expect(calls()).toBe(afterLive)
  })
})

describe('large synthetic note (32 000 lines)', () => {
  const doc = syntheticNote(32_000)
  const bytes = new TextEncoder().encode(doc).length

  test('is over the default 600 000-byte guard', () => {
    expect(bytes).toBeGreaterThan(600_000)
  })

  test('docBytesField matches the UTF-8 byte count; separator is LF', () => {
    const state = open(doc, 'live')
    expect(state.field(docBytesField)).toBe(bytes)
    expect(lineSeparatorFor(doc)).toBe('\n')
    expect(state.lineBreak).toBe('\n')
  })

  test('EditorState.create leaves the parse to the idle worker in both modes', () => {
    for (const mode of ['source', 'live'] as const) {
      const state = open(doc, mode)
      expect(syntaxTree(state).length).toBeLessThan(state.doc.length)
    }
  })

  // The one slow test here: two full parses of ~707 KB.
  test('the guard forces source over the threshold; raising the threshold restores live', () => {
    const forced = open(doc, 'live')
    expect(forced.facet(modeFacet)).toBe('live')
    expect(modeForced(forced)).toBe('large-file')
    expect(getMode(forced)).toBe('source')
    expect(fieldSizes(fullyParsed(forced))).toEqual(EMPTY)

    const unforced = open(doc, 'live', { sourceModeThreshold: 1_000_000 })
    expect(modeForced(unforced)).toBeNull()
    expect(getMode(unforced)).toBe('live')
    expectPopulated(fullyParsed(unforced))
  })
})
