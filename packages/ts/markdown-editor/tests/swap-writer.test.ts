/**
 * The editor is a swap writer: every command may change
 * only the range the user's edit covers; all other bytes must be untouched.
 *
 * Three suites enforce that here, after a check that `crlf.md` holds real
 * CRLF bytes.
 *
 * Open → sliceDoc identity over the corpus fixtures: creating an editor
 * state from a document and immediately reading it back must reproduce the
 * exact bytes, for both LF and CRLF line endings (the CRLF cases pass because
 * the state is opened with `lineSeparator: lineSeparatorFor(doc)`, so
 * `sliceDoc` rejoins with the document's own separator).
 *
 * The edit-command matrix: every edit command from the catalogue, run at
 * every construct position of every corpus fixture, is certified against a
 * WRITE SCOPE resolved on the test side ({@link writeScope}) from the
 * command id and the pre-edit state:
 *
 *   - default: the full lines the selection intersects (old-document
 *     coordinates; an insertion at the first line's start or the last line's
 *     end counts as inside);
 *   - toggle commands that act on an enclosing construct (`table.*` and
 *     `insert.table` → `Table`; `block.code` → `FencedCode`; `block.callout`
 *     → `Blockquote`; `format.*` → the emphasis or inline-code node;
 *     `link.remove` → `Link` / `Wikilink`) widen the scope to that
 *     construct's full lines when one encloses the selection — the same
 *     `enclosing()` lookup the command itself uses, so scope and command
 *     agree on which node is meant;
 *   - a pure deletion may take one line break bounding the scope with it,
 *     but only when it removes the whole bounded line (how a line is
 *     deleted; never a way to join or rewrite a neighbouring line).
 *
 * {@link assertWritesWithinScope} then checks two things: every changed
 * range of the dispatched transaction lies inside the scope, and the bytes
 * outside the scope are identical between the old document and the new one
 * (scope mapped through `tr.changes`). Comparing against the scope, not the
 * transaction's own changed ranges, is what makes the check real: a command
 * that rewrote the whole document in one transaction has identical bytes
 * around its (single, document-wide) changed range by construction, and
 * would pass a gap-comparison. The last suite proves the oracle has teeth
 * with synthetic commands that do exactly that.
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, expect, test } from 'vitest'
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState, type Transaction } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import {
  allCommands,
  type EditorCommand,
  lineSeparatorFor,
  markdownEditorExtensions,
} from '../src/index.ts'
import { enclosing } from '../src/tree.ts'
import { stubProvider } from './helpers.ts'

const CORPUS_DIR = new URL('./fixtures/corpus/', import.meta.url).pathname

const CORPUS_FIXTURES = [
  'every-feature.md',
  'tables.md',
  'math.md',
  'details.md',
  'crlf.md',
  'whitespace.md',
  'callouts-nested.md',
] as const

async function fixtureText(name: string): Promise<string> {
  return await readFile(CORPUS_DIR + name, 'utf8')
}

/** State with the full extension stack over `doc`, exactly as a host opens a note. */
function openState(doc: string, selection?: { anchor: number; head?: number }): EditorState {
  return EditorState.create({
    doc,
    ...(selection !== undefined ? { selection } : {}),
    extensions: markdownEditorExtensions({
      provider: stubProvider(),
      mode: 'live',
      lineSeparator: lineSeparatorFor(doc),
    }),
  })
}

describe('crlf.md fixture bytes', () => {
  test('every line break is a real CRLF pair (git did not normalize it)', async () => {
    const text = await fixtureText('crlf.md')
    expect(text).toContain('\r\n')
    // No lone \n: every \n must be preceded by \r.
    const loneLf = [...text].filter((ch, i) => ch === '\n' && text[i - 1] !== '\r')
    expect(loneLf).toHaveLength(0)
    // And no lone \r either.
    const loneCr = [...text].filter((ch, i) => ch === '\r' && text[i + 1] !== '\n')
    expect(loneCr).toHaveLength(0)
  })
})

describe('open → sliceDoc identity', () => {
  for (const name of CORPUS_FIXTURES) {
    test(`${name} (LF)`, async () => {
      const doc = (await fixtureText(name)).replaceAll('\r\n', '\n')
      expect(openState(doc).sliceDoc()).toBe(doc)
    })

    test(`${name} (CRLF)`, async () => {
      const lf = (await fixtureText(name)).replaceAll('\r\n', '\n')
      const doc = lf.replaceAll('\n', '\r\n')
      expect(openState(doc).sliceDoc()).toBe(doc)
    })
  }
})

// ---------------------------------------------------------------------------
// Write scopes and the scope oracle.
// ---------------------------------------------------------------------------

/** A closed span `[from, to]` of whole lines, in old-document coordinates. */
interface Span {
  from: number
  to: number
}

/**
 * Commands whose writes legitimately reach the whole construct enclosing the
 * selection, keyed by id pattern → the node names the command resolves (in
 * the order it tries them). Everything else is scoped to the selected lines.
 */
const ENCLOSING_CONSTRUCT: ReadonlyArray<[pattern: RegExp, nodeNames: readonly string[]]> = [
  [/^(table\.|insert\.table$)/, ['Table']],
  [/^block\.code$/, ['FencedCode']],
  [/^block\.callout$/, ['Blockquote']],
  [/^format\.bold$/, ['StrongEmphasis']],
  [/^format\.italic$/, ['Emphasis']],
  [/^format\.strikethrough$/, ['Strikethrough']],
  [/^format\.highlight$/, ['Highlight']],
  [/^format\.code$/, ['InlineCode']],
  [/^link\.remove$/, ['Link', 'Wikilink']],
]

/** Widen `[from, to]` to the full lines it intersects. */
function lineSpan(state: EditorState, from: number, to: number): Span {
  return { from: state.doc.lineAt(from).from, to: state.doc.lineAt(to).to }
}

/** Sort spans and merge any that touch or overlap. */
function mergeSpans(spans: readonly Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a.from - b.from)
  const merged: Span[] = []
  for (const span of sorted) {
    const last = merged[merged.length - 1]
    if (last && span.from <= last.to + 1) last.to = Math.max(last.to, span.to)
    else merged.push({ ...span })
  }
  return merged
}

/**
 * The lines command `id` may write, given the state it runs against: the
 * full lines of each selection range, widened to the enclosing construct's
 * lines for the commands in {@link ENCLOSING_CONSTRUCT}.
 */
function writeScope(id: string, state: EditorState): Span[] {
  const nodeNames = ENCLOSING_CONSTRUCT.find(([pattern]) => pattern.test(id))?.[1] ?? []
  return mergeSpans(
    state.selection.ranges.map((range) => {
      let { from, to } = range
      for (const name of nodeNames) {
        const node = enclosing(state, range.from, range.to, name)
        if (!node) continue
        from = Math.min(from, node.from)
        to = Math.max(to, node.to)
        break
      }
      return lineSpan(state, from, to)
    }),
  )
}

/**
 * True when the old-document change `[fromA, toA]` (replaced by `inserted`
 * characters) lies inside `span`. A pure deletion may extend one line break
 * past either end of the span, provided it removes the whole line at that
 * end.
 */
function changeInsideSpan(
  state: EditorState,
  span: Span,
  fromA: number,
  toA: number,
  insertedLength: number,
): boolean {
  if (fromA >= span.from && toA <= span.to) return true
  if (insertedLength > 0) return false
  if (fromA < span.from - 1 || toA > span.to + 1) return false
  if (fromA === span.from - 1 && toA < state.doc.lineAt(span.from).to) return false
  if (toA === span.to + 1 && fromA > state.doc.lineAt(span.to).from) return false
  return true
}

/**
 * The swap-writer oracle. Every changed range of `tr` must lie inside
 * `scope` (per {@link changeInsideSpan}), and every byte outside the scope —
 * outside its bounding line breaks, since a whole-line deletion may take
 * one — must be identical between `before` and `tr.state`, with the scope
 * edges mapped through `tr.changes`. Content is compared through `sliceDoc`,
 * so CRLF documents compare byte-faithfully.
 */
function assertWritesWithinScope(
  before: EditorState,
  tr: Transaction,
  scope: readonly Span[],
  label: string,
): void {
  const after = tr.state
  if (tr.changes.empty) {
    assert.equal(
      after.sliceDoc(),
      before.sliceDoc(),
      `${label}: doc changed without changed ranges`,
    )
    return
  }
  assert.ok(scope.length > 0, `${label}: a transaction with changes needs a non-empty scope`)

  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    const inside = scope.some((span) => changeInsideSpan(before, span, fromA, toA, inserted.length))
    assert.ok(
      inside,
      `${label}: change [${fromA},${toA}) → ${JSON.stringify(inserted.toString())} is outside its write scope ${JSON.stringify(scope)}`,
    )
  })

  // Guard spans: the scope plus the one line break a whole-line deletion may
  // take on either side. Everything between them is outside the scope.
  const guards = mergeSpans(
    scope.map((span) => ({
      from: Math.max(0, span.from - 1),
      to: Math.min(before.doc.length, span.to + 1),
    })),
  )
  const gaps: Span[] = []
  let cursor = 0
  for (const guard of guards) {
    if (guard.from > cursor) gaps.push({ from: cursor, to: guard.from })
    cursor = guard.to
  }
  if (cursor < before.doc.length) gaps.push({ from: cursor, to: before.doc.length })

  for (const gap of gaps) {
    const mappedFrom = tr.changes.mapPos(gap.from, 1)
    const mappedTo = tr.changes.mapPos(gap.to, -1)
    assert.equal(
      after.sliceDoc(mappedFrom, mappedTo),
      before.sliceDoc(gap.from, gap.to),
      `${label}: bytes outside the write scope at old [${gap.from},${gap.to}) leaked`,
    )
  }
}

// ---------------------------------------------------------------------------
// Edit-command matrix: fixtures × edit commands × construct positions.
// ---------------------------------------------------------------------------

/** Edit commands, derived from the catalogue at runtime (`editor` group excluded). */
const editCommands: readonly EditorCommand[] = allCommands(openState('probe')).filter(
  (command) => command.group !== 'editor',
)

/**
 * The construct node names the matrix places the selection on. Obsidian
 * dialect names (`Wikilink`, `HashTag`, `Highlight`) come from this package's
 * markdown extension; the rest are stock `@codemirror/lang-markdown` names.
 * `Emphasis` and `ATXHeading3`-`6` are in the set whether or not a fixture
 * produces them, so growing a fixture grows the matrix.
 */
const CONSTRUCT_NODE_NAMES = new Set([
  'ATXHeading1',
  'ATXHeading2',
  'ATXHeading3',
  'ATXHeading4',
  'ATXHeading5',
  'ATXHeading6',
  'Paragraph',
  'Emphasis',
  'StrongEmphasis',
  'Highlight',
  'Link',
  'Wikilink',
  'HashTag',
  'ListItem',
  'TaskMarker',
  'FencedCode',
  'TableCell',
  'Blockquote',
])

interface ConstructNode {
  name: string
  from: number
  to: number
}

/** A fixture's fully parsed base state and its construct nodes, built once. */
const baseCache = new Map<string, Promise<{ state: EditorState; nodes: ConstructNode[] }>>()

function fixtureBase(name: string): Promise<{ state: EditorState; nodes: ConstructNode[] }> {
  let cached = baseCache.get(name)
  if (!cached) {
    cached = (async () => {
      const doc = await fixtureText(name)
      const state = openState(doc)
      const tree = ensureSyntaxTree(state, state.doc.length, 10_000)
      assert.ok(tree, `${name}: the syntax tree must parse to the end of the document`)
      const nodes: ConstructNode[] = []
      tree.iterate({
        enter(ref) {
          if (CONSTRUCT_NODE_NAMES.has(ref.name)) {
            nodes.push({ name: ref.name, from: ref.from, to: ref.to })
          }
        },
      })
      assert.ok(nodes.length > 0, `${name}: the corpus fixture must contain construct nodes`)
      return { state, nodes }
    })()
    baseCache.set(name, cached)
  }
  return cached
}

/** Dispatches per command id across the whole matrix, for the final sanity test. */
const dispatchCounts = new Map<string, number>()

/**
 * Run a catalogue command headless, capturing the transaction it dispatches.
 * The built-in `run`s are `StateCommand`s, so a `{ state, dispatch }` pair is
 * the whole `EditorView` surface they touch; `null` when the command declined.
 */
function runCapturing(command: EditorCommand, state: EditorState): Transaction | null {
  let tr: Transaction | null = null
  command.run({ state, dispatch: (t: Transaction) => (tr = t) } as unknown as EditorView)
  return tr
}

describe('swap-writer matrix', () => {
  test('the catalogue contributes edit commands', () => {
    expect(editCommands.length).toBeGreaterThan(0)
  })

  for (const name of CORPUS_FIXTURES) {
    for (const command of editCommands) {
      test(`${name} × ${command.id}`, async () => {
        const { state: base, nodes } = await fixtureBase(name)
        for (const node of nodes) {
          const placements: Array<{ desc: string; anchor: number; head?: number }> = [
            { desc: `cursor@${node.from}`, anchor: node.from },
            { desc: `selection ${node.from}-${node.to}`, anchor: node.from, head: node.to },
          ]
          if (node.to > node.from + 1) {
            placements.push({ desc: `cursor@${node.from + 1}`, anchor: node.from + 1 })
          }
          for (const placement of placements) {
            const placed = base.update({
              selection:
                placement.head === undefined
                  ? { anchor: placement.anchor }
                  : { anchor: placement.anchor, head: placement.head },
            }).state
            // Resolve the scope before running: it is defined over the
            // pre-edit document and tree.
            const scope = writeScope(command.id, placed)
            const tr = runCapturing(command, placed)
            // A false return (no transaction) means the command was inactive
            // at this position — trivially swap-safe.
            if (!tr) continue
            dispatchCounts.set(command.id, (dispatchCounts.get(command.id) ?? 0) + 1)
            assertWritesWithinScope(
              placed,
              tr,
              scope,
              `${name} ${command.id} on ${node.name} [${node.from},${node.to}) ${placement.desc}`,
            )
          }
        }
      })
    }
  }

  test('every edit command dispatched somewhere in the matrix', () => {
    const undispatched = editCommands
      // A `runWith` command's document edits ride its chrome-supplied payload
      // (e.g. insert.attachment's Files); its plain `run` only delegates to
      // the chrome, so headless it dispatches nothing. Its edit path is
      // covered by the owning plugin's own tests.
      .filter((command) => !command.runWith)
      .filter((command) => !(dispatchCounts.get(command.id) ?? 0))
      .map((command) => command.id)
    expect(undispatched).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The oracle has teeth: synthetic commands the matrix must reject.
// ---------------------------------------------------------------------------

/** A synthetic catalogue command whose `run` dispatches one transaction from `changes`. */
function synthetic(
  id: string,
  changes: (state: EditorState) => { from: number; to?: number; insert?: string },
): EditorCommand {
  return {
    id,
    label: id,
    group: 'block',
    run: (view) => {
      view.dispatch(view.state.update({ changes: changes(view.state), userEvent: 'input' }))
      return true
    },
  }
}

/** Run `command` against `state` and certify it against its resolved scope. */
function certify(command: EditorCommand, state: EditorState): void {
  const scope = writeScope(command.id, state)
  const tr = runCapturing(command, state)
  assert.ok(tr, `${command.id}: synthetic commands always dispatch`)
  assertWritesWithinScope(state, tr, scope, command.id)
}

describe('scope oracle', () => {
  // Three-line paragraph, blank line, one-line paragraph.
  const DOC = 'alpha\nbeta\ngamma\n\ndelta'
  const BETA = { from: 6, to: 10 } // line 2
  const onBeta = () => {
    const state = openState(DOC, { anchor: BETA.from + 1 })
    ensureSyntaxTree(state, state.doc.length, 5000)
    return state
  }

  test('rejects a command that rewrites the whole document in one transaction', () => {
    const rewriteAll = synthetic('meta.rewrite-all', (state) => ({
      from: 0,
      to: state.doc.length,
      insert: state.doc.toString().toUpperCase(),
    }))
    expect(() => certify(rewriteAll, onBeta())).toThrow(/outside its write scope/)
  })

  test('rejects a whole-document rewrite even when the bytes come back identical', () => {
    const rewriteSame = synthetic('meta.rewrite-same', (state) => ({
      from: 0,
      to: state.doc.length,
      insert: state.doc.toString(),
    }))
    expect(() => certify(rewriteSame, onBeta())).toThrow(/outside its write scope/)
  })

  test('rejects a rewrite of the enclosing paragraph when one of its lines is selected', () => {
    const rewriteParagraph = synthetic('meta.rewrite-paragraph', (state) => {
      const paragraph = enclosing(state, BETA.from + 1, BETA.from + 1, 'Paragraph')
      assert.ok(paragraph)
      assert.deepEqual([paragraph.from, paragraph.to], [0, 16])
      return {
        from: paragraph.from,
        to: paragraph.to,
        insert: state.sliceDoc(paragraph.from, paragraph.to).toUpperCase(),
      }
    })
    expect(() => certify(rewriteParagraph, onBeta())).toThrow(/outside its write scope/)
  })

  test('rejects an edit on the line after the selection', () => {
    const touchNext = synthetic('meta.touch-next-line', () => ({
      from: BETA.to + 1,
      to: BETA.to + 2,
      insert: 'G',
    }))
    expect(() => certify(touchNext, onBeta())).toThrow(/outside its write scope/)
  })

  test('rejects an insertion at the start of the next line', () => {
    const insertNext = synthetic('meta.insert-next-line', () => ({
      from: BETA.to + 1,
      insert: '> ',
    }))
    expect(() => certify(insertNext, onBeta())).toThrow(/outside its write scope/)
  })

  test('rejects deleting only the bounding line break (joining lines)', () => {
    const join = synthetic('meta.join-lines', () => ({ from: BETA.to, to: BETA.to + 1 }))
    expect(() => certify(join, onBeta())).toThrow(/outside its write scope/)
  })

  test('accepts a marker inserted at the selected line start', () => {
    const prefix = synthetic('meta.prefix-line', () => ({ from: BETA.from, insert: '> ' }))
    expect(() => certify(prefix, onBeta())).not.toThrow()
  })

  test('accepts an insertion at the selected line end', () => {
    const suffix = synthetic('meta.suffix-line', () => ({ from: BETA.to, insert: '\n---' }))
    expect(() => certify(suffix, onBeta())).not.toThrow()
  })

  test('accepts deleting the selected line together with its trailing line break', () => {
    const deleteLine = synthetic('meta.delete-line', () => ({ from: BETA.from, to: BETA.to + 1 }))
    expect(() => certify(deleteLine, onBeta())).not.toThrow()
  })

  test('accepts deleting the selected line together with its leading line break', () => {
    const deleteLine = synthetic('meta.delete-line-leading', () => ({
      from: BETA.from - 1,
      to: BETA.to,
    }))
    expect(() => certify(deleteLine, onBeta())).not.toThrow()
  })

  test('scope widens to the enclosing construct only for the commands that toggle it', () => {
    const fenced = 'intro\n```\ncode\n```\nafter'
    const onOpener = openState(fenced, { anchor: 6 }) // cursor on the ``` line
    ensureSyntaxTree(onOpener, onOpener.doc.length, 5000)
    expect(writeScope('block.code', onOpener)).toEqual([{ from: 6, to: 18 }])
    expect(writeScope('block.quote', onOpener)).toEqual([{ from: 6, to: 9 }])
    expect(writeScope('heading.1', onOpener)).toEqual([{ from: 6, to: 9 }])
  })

  test('a scoped command may not reach past its construct', () => {
    const fenced = 'intro\n```\ncode\n```\nafter'
    const onOpener = openState(fenced, { anchor: 6 })
    ensureSyntaxTree(onOpener, onOpener.doc.length, 5000)
    const unwrapAndMore = synthetic('block.code', () => ({ from: 6, to: 24, insert: 'code' }))
    expect(() => certify(unwrapAndMore, onOpener)).toThrow(/outside its write scope/)
    const unwrap = synthetic('block.code', () => ({ from: 6, to: 19 }))
    expect(() => certify(unwrap, onOpener)).not.toThrow()
  })
})
