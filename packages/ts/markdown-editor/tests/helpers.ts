/** Shared test helpers: a stub index provider and headless state builders. */

import assert from 'node:assert/strict'
import { ensureSyntaxTree, ParseContext, syntaxTree } from '@codemirror/language'
import { EditorSelection, EditorState, type StateCommand } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { buildInlineDecorations } from '../src/decorations.ts'
import { markdownEditorExtensions } from '../src/index.ts'
import type {
  EditorIndexProvider,
  EditorMode,
  EditorPlugin,
  LinkResolution,
  MarkdownEditorOptions,
} from '../src/index.ts'

/**
 * CodeMirror parses for at most 20 ms of wall clock per transaction and
 * leaves the rest to a background worker. On a loaded machine a pause can use
 * that up on a tiny document, and a test that reads the tree right after an
 * edit then sees it cut short. The tests get 50 times the budget. The parse
 * still stops where it is told to, so a test can hold a partial tree.
 */
const PARSE_BUDGET_FACTOR = 50
interface ParseWork {
  work(until: number | (() => boolean), upto?: number): boolean
}
const parsing = ParseContext.prototype as unknown as ParseWork
const work = parsing.work
parsing.work = function (until, upto) {
  return work.call(this, typeof until === 'number' ? until * PARSE_BUDGET_FACTOR : until, upto)
}

/**
 * A fixed two-note, three-tag vault: `Alpha` (with aliases), `Beta`, and the
 * attachment `img.png`. Everything else is missing.
 */
export function stubProvider(): EditorIndexProvider {
  const notes = [
    { path: 'notes/alpha.md', title: 'Alpha', aliases: ['Alpha Prime', 'The First'] },
    { path: 'notes/beta.md', title: 'Beta' },
  ]
  const tags = [
    { tag: 'project/alpha', count: 3 },
    { tag: 'project/beta', count: 2 },
    { tag: 'draft', count: 1 },
  ]
  return {
    async searchNotes(q) {
      const query = q.toLowerCase()
      return notes.filter(
        (note) =>
          note.title.toLowerCase().includes(query) ||
          (note.aliases ?? []).some((alias) => alias.toLowerCase().includes(query)),
      )
    },
    async searchTags(q) {
      const query = q.toLowerCase()
      return tags.filter((tag) => tag.tag.includes(query))
    },
    resolveLink(target): LinkResolution {
      if (target === 'Alpha') return { kind: 'note', path: 'notes/alpha.md', display: 'Alpha' }
      if (target === 'Beta') return { kind: 'note', path: 'notes/beta.md', display: 'Beta' }
      if (target === 'img.png') {
        return { kind: 'attachment', path: 'assets/img.png', display: 'img.png' }
      }
      return { kind: 'missing', display: target }
    },
    assetUrl(target) {
      return target === 'img.png' ? '/assets/img.png' : null
    },
  }
}

export interface MakeStateOptions {
  selection?: number | { anchor: number; head: number }
  mode?: EditorMode
  overrides?: Partial<MarkdownEditorOptions>
}

/** A headless editor state with the full extension stack and a parsed tree. */
export function makeState(doc: string, options: MakeStateOptions = {}): EditorState {
  const selection =
    typeof options.selection === 'number'
      ? EditorSelection.cursor(options.selection)
      : options.selection
        ? EditorSelection.single(options.selection.anchor, options.selection.head)
        : undefined
  const state = EditorState.create({
    doc,
    ...(selection !== undefined ? { selection } : {}),
    extensions: markdownEditorExtensions({
      provider: stubProvider(),
      mode: options.mode ?? 'live',
      ...options.overrides,
    }),
  })
  // The state's own tree is a snapshot of the parse at create time, which
  // under load may stop short of the end. Finishing the parse does not update
  // that snapshot; an empty transaction does, and rebuilds the fields on it.
  const tree = ensureSyntaxTree(state, state.doc.length, 5000)
  return tree && syntaxTree(state) !== tree ? state.update({}).state : state
}

/** {@link makeState} with host plugins layered onto the built-ins. */
export function makeStateWithPlugins(
  doc: string,
  plugins: EditorPlugin[],
  options: MakeStateOptions = {},
): EditorState {
  return makeState(doc, { ...options, overrides: { plugins, ...options.overrides } })
}

export interface CollectedDecoration {
  from: number
  to: number
  /** The decoration spec's `obsKind` tag, or `'unknown'` when it has none. */
  kind: string
  class?: string
  widget?: unknown
}

/** Flatten a decoration set for assertions. */
export function collect(set: DecorationSet): CollectedDecoration[] {
  const out: CollectedDecoration[] = []
  const iter = set.iter()
  while (iter.value) {
    const spec = iter.value.spec as Record<string, unknown>
    out.push({
      from: iter.from,
      to: iter.to,
      kind: (spec.obsKind as string) ?? 'unknown',
      ...(spec.class !== undefined ? { class: spec.class as string } : {}),
      widget: spec.widget,
    })
    iter.next()
  }
  return out
}

/** Inline decorations over the whole document. */
export function inlineDecorations(state: EditorState): CollectedDecoration[] {
  return collect(buildInlineDecorations(state, [{ from: 0, to: state.doc.length }]))
}

/** Run a StateCommand headless, returning the resulting state. */
export function run(command: StateCommand, state: EditorState): EditorState {
  let result = state
  command({ state, dispatch: (tr) => (result = tr.state) })
  return result
}

/**
 * The widget carried by a collected decoration, narrowed to `type`.
 *
 * Replaces `decos[i]!.widget as SomeWidget`, which asserted twice over: that
 * the index was in range, and that the widget was of that class. Both are
 * checked here, and a miss says which one failed.
 */
export function widgetAt<T>(
  decos: CollectedDecoration[],
  index: number,
  type: new (...args: never[]) => T,
  label: string,
): T {
  const widget = decos[index]?.widget
  assert.ok(widget instanceof type, `${label}: no ${type.name} at index ${index}`)
  return widget
}
