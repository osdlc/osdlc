/**
 * Find-in-document for a host that draws its own find bar.
 *
 * `@codemirror/search` already ships everything hard about matching — a
 * normalizing, incremental `SearchCursor` behind `SearchQuery` — but its
 * *interface* is a panel: `openSearchPanel` is the only supported way in, the
 * panel is unthemed, it reports no match count, and its highlighter returns
 * `Decoration.none` whenever the panel is closed. A host that wants its own
 * bar therefore needs its own state, its own decorations and its own stepping,
 * over the same matcher. That is the whole of this module.
 *
 * The stock `searchKeymap` is deliberately left installed by
 * `markdownEditorExtensions`: `Mod-d` and goto-line are worth keeping. Only
 * {@link NOTE_FIND_CHORDS} are claimed, and only when the host set `onFind`;
 * with it absent, {@link noteFindKeymap} is never installed.
 */

import { SearchQuery } from '@codemirror/search'
import {
  EditorSelection,
  type EditorState,
  type Extension,
  type Range,
  StateEffect,
  StateField,
} from '@codemirror/state'
import {
  type Command,
  Decoration,
  type DecorationSet,
  EditorView,
  type KeyBinding,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view'
import { toCodeMirrorKey } from './keys.ts'
import { optionsFacet } from './state.ts'

/** What the host's find bar needs to draw `3/12`. */
export interface NoteSearchStatus {
  /** Matches found, never more than the `limit` the host passed. */
  total: number
  /** Zero-based index of the active match; `-1` when there is none. */
  index: number
  /** `total` stopped at the limit, so the real count is higher. */
  capped: boolean
}

/** One match, as the cursor reports it. */
interface NoteMatch {
  from: number
  to: number
}

interface NoteSearchState {
  query: SearchQuery | null
  matches: readonly NoteMatch[]
  index: number
  capped: boolean
  /** Carried so a document edit can recount under the host's own cap. */
  limit: number
}

const EMPTY: NoteSearchState = {
  query: null,
  matches: [],
  index: -1,
  capped: false,
  limit: Number.POSITIVE_INFINITY,
}

const setSearchState = StateEffect.define<NoteSearchState>()

/**
 * Every match of `query`, in document order, stopping at `limit`.
 *
 * `SearchQuery.getCursor` is the public door onto the same cursor the stock
 * panel searches with, so counting and stepping here agree with `findNext`
 * character for character — including its Unicode normalization, which a
 * hand-rolled `indexOf` would not.
 */
function scan(
  state: EditorState,
  query: SearchQuery,
  limit: number,
): { matches: NoteMatch[]; capped: boolean } {
  const matches: NoteMatch[] = []
  const cursor = query.getCursor(state)
  for (;;) {
    const step = cursor.next()
    if (step.done) return { matches, capped: false }
    if (matches.length >= limit) return { matches, capped: true }
    const { from, to } = step.value
    if (from < to) matches.push({ from, to })
  }
}

const matchMark = Decoration.mark({ class: 'cm-note-find-match' })
const activeMark = Decoration.mark({ class: 'cm-note-find-match cm-note-find-active' })

/**
 * Marks for the matches inside the viewport, and only those.
 *
 * Re-running the cursor per visible range rather than filtering the field's
 * match list is what keeps this bounded by the viewport instead of by the
 * document: on a note whose match count is past the host's cap, the matches
 * beyond it still paint, they just stop being counted.
 */
function buildDecorations(view: EditorView): DecorationSet {
  const search = view.state.field(noteSearchField, false)
  if (!search?.query) return Decoration.none
  const active = search.index >= 0 ? search.matches[search.index] : undefined
  const ranges: Range<Decoration>[] = []
  for (const visible of view.visibleRanges) {
    const cursor = search.query.getCursor(view.state, visible.from, visible.to)
    for (;;) {
      const step = cursor.next()
      if (step.done) break
      const { from, to } = step.value
      if (from >= to) continue
      const isActive = active !== undefined && active.from === from && active.to === to
      ranges.push((isActive ? activeMark : matchMark).range(from, to))
    }
  }
  return Decoration.set(ranges, true)
}

/**
 * The query, its matches and which one is active.
 *
 * A document edit recounts rather than mapping the old ranges forward: a
 * mapped range can survive an edit that stopped it being a match, and the
 * number in the host's bar would then be a number nothing in the document
 * backs. Only the active match's start is mapped, to pick the first recounted
 * match at or after it, so an edit before it keeps the same occurrence active.
 */
const noteSearchField = StateField.define<NoteSearchState>({
  create: () => EMPTY,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setSearchState)) return effect.value
    }
    if (!value.query || !tr.docChanged) return value
    const { matches, capped } = scan(tr.state, value.query, value.limit)
    const active = value.index >= 0 ? value.matches[value.index] : undefined
    const at = active ? tr.changes.mapPos(active.from, 1) : -1
    const following = active ? matches.findIndex((match) => match.from >= at) : -1
    const index =
      matches.length === 0
        ? -1
        : following >= 0
          ? following
          : Math.min(Math.max(value.index, 0), matches.length - 1)
    return { ...value, matches, index, capped }
  },
})

const noteSearchPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet

    constructor(view: EditorView) {
      this.decorations = buildDecorations(view)
    }

    update(update: ViewUpdate): void {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.state.field(noteSearchField) !== update.startState.field(noteSearchField)
      ) {
        this.decorations = buildDecorations(update.view)
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

/**
 * The find state and its decorations. Installed unconditionally: with no
 * query set it holds {@link EMPTY} and paints `Decoration.none`, so an editor
 * whose host never calls {@link setNoteSearch} pays nothing for it.
 */
export const noteSearch: Extension = [noteSearchField, noteSearchPlugin]

function statusOf(search: NoteSearchState | undefined): NoteSearchStatus {
  if (!search) return { total: 0, index: -1, capped: false }
  return { total: search.matches.length, index: search.index, capped: search.capped }
}

/** Scroll effects for `match`, or nothing when there is no active match. */
function revealEffects(match: NoteMatch | undefined): StateEffect<unknown>[] {
  if (!match) return []
  return [EditorView.scrollIntoView(EditorSelection.range(match.from, match.to), { y: 'center' })]
}

/**
 * Apply `query` as a case-insensitive literal search, reveal its first match,
 * and report the count. An empty or invalid query clears the search.
 *
 * `limit` caps how many matches are counted, and is required rather than
 * defaulted: how big a number a find bar is willing to show is a host policy,
 * and a library default would be this module quietly having an opinion about
 * one host's UI. Pass `Infinity` to mean uncapped.
 *
 * @experimental
 */
export function setNoteSearch(view: EditorView, query: string, limit: number): NoteSearchStatus {
  if (!query) {
    clearNoteSearch(view)
    return { total: 0, index: -1, capped: false }
  }
  const search = new SearchQuery({ search: query, caseSensitive: false, literal: true })
  if (!search.valid) {
    clearNoteSearch(view)
    return { total: 0, index: -1, capped: false }
  }
  const { matches, capped } = scan(view.state, search, limit)
  const index = matches.length === 0 ? -1 : 0
  const next: NoteSearchState = { query: search, matches, index, capped, limit }
  view.dispatch({ effects: [setSearchState.of(next), ...revealEffects(matches[0])] })
  return statusOf(next)
}

/**
 * Move the active match one step in `direction`, wrapping at either end, and
 * scroll it into view. The selection is deliberately left alone — stepping
 * through matches must not move the caret out from under an edit in progress.
 *
 * @experimental
 */
export function stepNoteSearch(view: EditorView, direction: 1 | -1): NoteSearchStatus {
  const search = view.state.field(noteSearchField, false)
  if (!search?.query || search.matches.length === 0) return statusOf(search)
  const total = search.matches.length
  const index = (search.index + direction + total) % total
  const next: NoteSearchState = { ...search, index }
  view.dispatch({ effects: [setSearchState.of(next), ...revealEffects(search.matches[index])] })
  return statusOf(next)
}

/**
 * The current count and active index, without changing anything.
 *
 * @experimental
 */
export function noteSearchStatus(view: EditorView): NoteSearchStatus {
  return statusOf(view.state.field(noteSearchField, false))
}

/**
 * Drop the query and every highlight it painted.
 *
 * @experimental
 */
export function clearNoteSearch(view: EditorView): void {
  const search = view.state.field(noteSearchField, false)
  if (!search || search.query === null) return
  view.dispatch({ effects: setSearchState.of(EMPTY) })
}

/**
 * Hand the find chord to the host's bar. Reads `onFind` off the options facet
 * — the same route `saveDocument` takes to `onSave` — and returns false when no host
 * supplied one, so the binding falls through to whatever is behind it.
 */
export const openNoteFind: Command = (view) => {
  const options = view.state.facet(optionsFacet)
  if (!options?.onFind) return false
  options.onFind()
  return true
}

/**
 * The five chords a find bar owns, in portable spelling (`mod+f`), all of them opening
 * the host's. Exported so a host can list them; {@link noteFindKeymap} is
 * built from this list.
 *
 * `Mod-g`/`F3` and their shifted forms are here for the same reason `Mod-f`
 * is: left to `searchKeymap` they call `findNext`/`findPrevious`, which open
 * the stock panel.
 *
 * `Shift-Mod-f` is deliberately absent. It is not CodeMirror's — nothing in
 * `searchKeymap` claims it — and in the app this library was written for it
 * is search-the-whole-vault, a shell command that reaches the editor only
 * because this keymap leaves it alone.
 *
 * @experimental
 */
export const NOTE_FIND_CHORDS: readonly string[] = [
  'mod+f',
  'mod+g',
  'mod+shift+g',
  'f3',
  'shift+f3',
]

/** {@link NOTE_FIND_CHORDS} as a keymap. Install it BEFORE `searchKeymap`, where earlier bindings win. */
export const noteFindKeymap: readonly KeyBinding[] = NOTE_FIND_CHORDS.map((chord) => ({
  key: toCodeMirrorKey(chord),
  run: openNoteFind,
  preventDefault: true,
}))
