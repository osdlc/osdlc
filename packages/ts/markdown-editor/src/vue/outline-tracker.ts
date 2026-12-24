/**
 * The outline of a live editor, complete for a note of any length.
 *
 * CodeMirror's background parse stops about 100 000 characters past the
 * viewport, so the state's tree holds only the first headings of a longer
 * note. Parsing the state to the end would fix that, but every decoration
 * layer then covers the whole note on each keystroke. This parses the rest
 * apart from the state instead, in short slices once the note is quiet, and
 * reuses what an edit left alone.
 */

import { DocInput, language, syntaxTree } from '@codemirror/language'
import { type EditorState, MapMode, type Text } from '@codemirror/state'
import type { ViewUpdate } from '@codemirror/view'
import { type ChangedRange, type PartialParse, type Tree, TreeFragment } from '@lezer/common'
import { extractOutline, type Heading, headingsIn, outlineEntries } from '../outline.ts'
import { treeAdvanced } from '../tree.ts'
import type { OutlineEntry } from '../types.ts'

/** Quiet time before the parse of the rest starts, in milliseconds. */
const PARSE_DELAY = 200
/**
 * Time after which a slice of that parse stops, in milliseconds. It stops
 * between blocks, so one very long paragraph can take it over.
 */
const PARSE_SLICE = 20
/** Pause between slices, in milliseconds. */
const PARSE_PAUSE = 10

/**
 * Follows one editor at a time. After `start` and `update`, `outlineOf` has the
 * new outline; one that a later parse completes goes to `publish`.
 */
export class OutlineTracker {
  #headings: readonly Heading[] = []
  #entries: readonly OutlineEntry[] = []
  /** The document `#headings` is for. */
  #doc: Text | null = null
  /** `#headings` covers all of `#doc`, not just a parsed prefix. */
  #complete = false
  /** What the next parse can reuse of the last complete one. */
  #fragments: readonly TreeFragment[] = []
  #timer: ReturnType<typeof setTimeout> | null = null
  readonly #publish: (entries: OutlineEntry[]) => void

  constructor(publish: (entries: OutlineEntry[]) => void) {
    this.#publish = publish
  }

  /** Begin with a new editor's state. */
  start(state: EditorState): OutlineEntry[] {
    this.stop()
    return this.#refresh(state)
  }

  /** Follow a view update. False when it leaves the outline as it was. */
  update(update: ViewUpdate): boolean {
    if (update.startState.doc !== this.#doc) {
      // An earlier listener dispatched, so updates come newest first. One that
      // edits nothing can wait for the older one; for an edit, go by the view.
      if (!update.docChanged) return false
      const { state } = update.view
      if (state.doc !== this.#doc) this.start(state)
      return true
    }
    if (update.docChanged) {
      const moved: Heading[] = []
      for (const heading of this.#headings) {
        const from = update.changes.mapPos(heading.from, 1, MapMode.TrackAfter)
        if (from !== null) moved.push({ ...heading, from })
      }
      this.#headings = moved
      this.#complete = false
      const ranges: ChangedRange[] = []
      update.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        ranges.push({ fromA, toA, fromB, toB })
      })
      this.#fragments = TreeFragment.applyChanges(this.#fragments, ranges)
    } else if (this.#complete || !treeAdvanced(update)) return false
    this.#refresh(update.state)
    return true
  }

  /** Forget the editor and cancel its parse. */
  stop(): void {
    this.#cancel()
    this.#headings = []
    this.#entries = []
    this.#doc = null
    this.#complete = false
    this.#fragments = []
  }

  /**
   * The outline of `state`. Inside an update that has not reached this tracker
   * yet, it is what the state has parsed.
   */
  outlineOf(state: EditorState): OutlineEntry[] {
    return state.doc === this.#doc ? [...this.#entries] : extractOutline(state)
  }

  #cancel(): void {
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#timer = null
  }

  /** Read the headings the state has parsed; past them, keep the known ones until a parse says. */
  #refresh(state: EditorState): OutlineEntry[] {
    this.#cancel()
    const tree = syntaxTree(state)
    if (tree.length >= state.doc.length) return this.#finish(state, tree)
    const parser = state.facet(language)?.parser
    if (parser) {
      this.#timer = setTimeout(
        () => this.#parse(state, parser.startParse(new DocInput(state.doc), this.#fragments)),
        PARSE_DELAY,
      )
    }
    const rest = this.#headings.filter((heading) => heading.from >= tree.length)
    return this.#set(state, [...headingsIn(state, tree), ...rest])
  }

  #parse(state: EditorState, parse: PartialParse): void {
    this.#timer = null
    const end = Date.now() + PARSE_SLICE
    while (Date.now() < end) {
      const tree = parse.advance()
      if (tree) {
        this.#publish(this.#finish(state, tree))
        return
      }
    }
    this.#timer = setTimeout(() => this.#parse(state, parse), PARSE_PAUSE)
  }

  /** Take the headings of a parse of the whole document. */
  #finish(state: EditorState, tree: Tree): OutlineEntry[] {
    this.#complete = true
    this.#fragments = TreeFragment.addTree(tree)
    return this.#set(state, headingsIn(state, tree))
  }

  #set(state: EditorState, headings: readonly Heading[]): OutlineEntry[] {
    this.#headings = headings
    this.#doc = state.doc
    const entries = outlineEntries(state, headings)
    this.#entries = entries
    return entries
  }
}
