/**
 * In-document find: one bar, one set of counts and one keyboard, over two
 * engines.
 *
 * The editor engine's four search functions arrive through the `editorFind`
 * option (an {@link EditorFindAdapter}) instead of being imported here. This
 * file sits in `MdSurface`'s static import graph, which must stay free of
 * engine values so read mode never loads the editor chunk
 * (`mdSurfaceImportGraph.test.ts`); `MdEditorPane` builds the adapter from the
 * engine and hands it up. The same seam makes the mode-handoff guard
 * unit-testable without a mounted CodeMirror.
 *
 * ## Why two engines and only one of everything else
 *
 * Reading mode renders hast through Vue and has no search of its own, so
 * `mdFindText.ts` provides one. The editing modes are CodeMirror, which
 * already ships a matcher — but behind a panel that is unthemed, reports no
 * count, and whose highlighter is dead while the panel is closed. So the
 * editor half drives `@osdlc/markdown-editor`'s
 * `setNoteSearch`/`stepNoteSearch` instead, and CodeMirror's own panel is
 * never opened. Everything above the two engines — the query, the debounce,
 * the active index, wrapping, the count, the highlight lifecycle, focus — is
 * here, once.
 *
 * The two engines see different TEXT — reading mode never renders frontmatter
 * or markdown syntax, so its counts are genuinely lower — but they agree
 * exactly on what counts as a match, down to Unicode folding. `mdFindText.ts`'s
 * header has how, and why that is not optional.
 *
 * ## The rendered DOM is never mutated
 *
 * Reading-mode matches are painted with the CSS Custom Highlight API over
 * ranges. `mdFindText.ts`'s header has why wrapping matches in elements is not
 * an option; the short version is that Vue owns those text nodes and a host's
 * scroll memory measures the blocks they sit in.
 *
 * `CSS.highlights` is a GLOBAL registry — one per document, not one per
 * component — so both entries are deleted on close, on a document change and
 * on unmount, without exception. A leaked entry is a highlight painted over a
 * document nobody searched.
 *
 * ## Nothing runs while the bar is shut
 *
 * No observers, no text extraction, no fold, and the Escape listener is
 * attached on open and removed on close. Every watcher below tests `open`
 * BEFORE it does anything at all — including dropping state, which while
 * closed is always already dropped. That ordering is load-bearing rather than
 * tidy: these watchers fire on the same mode switch a host's scroll memory
 * may be restoring across, in the same pre-flush batch, and work done there
 * is work done inside somebody else's timing window.
 *
 * ## Folded sections are not searched, and reading mode says so
 *
 * The reading fold does not hide content, it never renders it, so folded text
 * is genuinely absent from the DOM and no DOM-based find can see it.
 * Unfolding to search is not on the table either: a host that persists fold
 * state would have a find permanently rewrite the reader's remembered folds.
 * The bar states the shortfall — in reading mode only, because the editing
 * modes search the source and a fold does not remove a character from it.
 */

import {
  computed,
  onScopeDispose,
  ref,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'
import type { EditorView } from '@codemirror/view'
import type { NoteSearchStatus } from '@osdlc/markdown-editor'
import type { MdMode } from '../utils/mdTypes'
import {
  mdCollectFindText,
  mdFindMatchesIn,
  mdFindRange,
  mdRangeRect,
  MD_FIND_MAX_MATCHES,
  type MdFindText,
} from '../utils/mdFindText'

/**
 * How long the box sits still before the document is searched.
 *
 * The reading engine walks the whole rendered body, folds it, and builds up
 * to {@link MD_FIND_MAX_MATCHES} ranges; run per keystroke on a long document that is
 * a visible stutter in the field being typed into. Short enough that a word
 * typed at speed is one pass.
 *
 * Nothing the reader can ACT on waits for it: Enter, Shift+Enter and the step
 * buttons flush it first (see {@link useMarkdownFind}'s `flush`), so a fast
 * typist who hits Enter before the timer never loses the keystroke.
 *
 * @experimental
 */
export const MD_FIND_DEBOUNCE_MS = 120

/**
 * The two entries this feature registers in the document's global highlight
 * registry. Namespaced, because the registry is shared with anything else on
 * the page that ever paints a highlight. Registering is all this composable
 * does; painting is up to `::highlight(md-find-match)` /
 * `::highlight(md-find-active)` rules in the consuming chrome's CSS.
 *
 * @experimental
 */
export const MD_FIND_MATCH_HIGHLIGHT = 'md-find-match'
/**
 * The highlight name of the active match in reading mode, painted over its
 * {@link MD_FIND_MATCH_HIGHLIGHT} colour. Style it with
 * `::highlight(md-find-active)`; `markdown-ui.css` has a default rule.
 *
 * @experimental
 */
export const MD_FIND_ACTIVE_HIGHLIGHT = 'md-find-active'

/** Keep the active match at least this far from the scroller's edges. */
const SCROLL_MARGIN_PX = 80

/**
 * The editor half's engine, shaped exactly like `@osdlc/markdown-editor`'s
 * four search functions (`setNoteSearch`, `stepNoteSearch`,
 * `noteSearchStatus`, `clearNoteSearch`). Handed in rather than imported so
 * this file carries no engine value — see the header. `null` while no editor
 * chunk is loaded; the edit modes then count nothing, as with no view.
 *
 * @experimental
 */
export interface EditorFindAdapter {
  set(view: EditorView, query: string, limit: number): NoteSearchStatus
  step(view: EditorView, direction: 1 | -1): NoteSearchStatus
  status(view: EditorView): NoteSearchStatus
  clear(view: EditorView): void
}

/**
 * What {@link useMarkdownFind} needs from its host: the current mode, the
 * elements to search and scroll, and the mounted editor. Pass each as a ref or
 * as a getter over reactive state, because find watches some of them.
 *
 * @experimental
 */
export interface MarkdownFindOptions {
  mode: MaybeRefOrGetter<MdMode>
  /**
   * The reading scroller. Two jobs: it is what a match is scrolled into view
   * in, and it is the region the Escape listener binds to while the bar is
   * open — it should contain the bar, the rendered document and the editor.
   */
  container: MaybeRefOrGetter<HTMLElement | null>
  /**
   * The rendered document body, and the ONLY reading-mode search root.
   *
   * The renderer's own root (the `.markdown-render` element), not the box it sits
   * in: that box may also hold loading lines and empty states, and a find
   * pointed at it would count matches in words the document never contained.
   * Null whenever the document did not render, which is the same condition.
   */
  readingRoot: MaybeRefOrGetter<HTMLElement | null>
  editorView: MaybeRefOrGetter<EditorView | null>
  /** The engine's search functions, from whoever loaded the editor. */
  editorFind: MaybeRefOrGetter<EditorFindAdapter | null>
  /** Heading sections plus list items currently folded away. Default 0. */
  foldedCount?: MaybeRefOrGetter<number>
  /**
   * A host's scroll-memory suppression window. A scroll to a match is a
   * scroll the scroll memory did not apply, and without this a find during
   * its restore window kills the restore in flight. Needed in every mode, not
   * just reading: a scroll memory bound to `.cm-scroller` sees CodeMirror's
   * own `scrollIntoView` exactly the way it sees the reading scroller's.
   */
  suppressForeignScroll?: () => void
}

/**
 * The state and actions of one find bar, returned by {@link useMarkdownFind}.
 * Bind the refs to the bar. Find does not watch the document, so the host has
 * two calls to make:
 *
 * - `invalidate` each time a new reading view is in the DOM (the renderer's
 *   `rendered`, or a fold) and after each edit in the editor. With a query
 *   applied, a switch to read mode stays `pending` until this call or the next
 *   search.
 * - `resetForDocument` when another note is shown.
 *
 * @experimental
 */
export interface MarkdownFind {
  open: Ref<boolean>
  query: Ref<string>
  /** Matches found for the applied query, capped at {@link MD_FIND_MAX_MATCHES}. */
  total: Ref<number>
  /** Zero-based index of the active match; `-1` when there is none. */
  index: Ref<number>
  /** The count stopped at the cap, so the real total is higher. */
  capped: Ref<boolean>
  /** The query the counts describe — trails `query` by the debounce. */
  applied: Ref<string>
  /** The counts are mid-handover between engines and mean nothing yet. */
  pending: Ref<boolean>
  /** Bumped whenever the bar should take focus, a repeated chord included. */
  focusTick: Ref<number>
  /** Folded sections the reading engine cannot see. Zero in the other modes. */
  foldedCount: ComputedRef<number>
  /** Open the bar (or refocus it when already open). The host's chord door. */
  openFind(): void
  close(): void
  next(): void
  previous(): void
  /**
   * The surface changed under us. In reading mode: drop the cached text and
   * re-search the rendered body. In the edit modes: the engine recounted on
   * the document edit already, so mirror its fresh counts.
   */
  invalidate(): void
  /** A different document is on screen: drop everything, keep the query. */
  resetForDocument(): void
}

/**
 * Whether this browser can paint highlights at all.
 *
 * The API only reached baseline in March 2026, so a reader without it is a
 * real reader, not a formality. Without support find still counts, cycles and
 * scrolls; it just does not paint. It must never throw, and it must never
 * render a bar whose buttons do nothing.
 */
function highlightsSupported(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    typeof Highlight === 'function' &&
    CSS.highlights !== undefined &&
    CSS.highlights !== null
  )
}

/**
 * Find in the open note, in reading and edit modes, with one query and one set
 * of counts. `MdSurface` uses it for its find bar, and its `find` and
 * `findOpen` props are the usual way in. Call it yourself only to put find
 * over your own viewer or editor, with `MdFindBar` or a bar of your own. Call
 * it in `setup`: its reading-mode highlights and its Escape listener go with
 * the component. An editor that outlives the component keeps its painted
 * matches, so clear them with the adapter's `clear` before the unmount.
 *
 * @experimental
 */
export function useMarkdownFind(options: MarkdownFindOptions): MarkdownFind {
  const suppressForeignScroll = options.suppressForeignScroll ?? (() => {})
  /** The mounted editor and its search functions, or null while either is missing. */
  function editor(): { view: EditorView; find: EditorFindAdapter } | null {
    const view = toValue(options.editorView)
    const find = toValue(options.editorFind)
    return view && find ? { view, find } : null
  }
  const open = ref(false)
  const focusTick = ref(0)
  const query = ref('')
  const applied = ref('')
  const total = ref(0)
  const index = ref(-1)
  const capped = ref(false)
  const pending = ref(false)
  const foldedCount = computed(() =>
    open.value && toValue(options.mode) === 'read' ? toValue(options.foldedCount ?? 0) : 0,
  )

  /**
   * Reading-mode state. Plain variables, not refs: nothing renders them, and
   * making up to {@link MD_FIND_MAX_MATCHES} ranges reactive would be a
   * deep-walk for no reader.
   */
  let ranges: StaticRange[] = []
  let cache: MdFindText | null = null
  let debounce: ReturnType<typeof setTimeout> | null = null
  /** Where focus was when the bar opened, so Escape can put it back. */
  let origin: HTMLElement | null = null
  /** Removes the while-open Escape listener; null when there is none. */
  let detachKeys: (() => void) | null = null

  // ── The four reset primitives ───────────────────────────────────────────
  //
  // Every teardown path below is spelled in terms of these rather than
  // repeating a subset of them, because a subset is how one path quietly
  // stops clearing something the others do.

  function cancelDebounce(): void {
    if (debounce === null) return
    clearTimeout(debounce)
    debounce = null
  }

  /** The registry entries this instance set; another surface's entries are never deleted. */
  const owned = new Map<string, Highlight>()

  function setHighlight(name: string, highlight: Highlight): void {
    CSS.highlights.set(name, highlight)
    owned.set(name, highlight)
  }

  function deleteHighlight(name: string): void {
    const mine = owned.get(name)
    owned.delete(name)
    if (mine && CSS.highlights.get(name) === mine) CSS.highlights.delete(name)
  }

  function clearHighlights(): void {
    if (!highlightsSupported()) return
    deleteHighlight(MD_FIND_MATCH_HIGHLIGHT)
    deleteHighlight(MD_FIND_ACTIVE_HIGHLIGHT)
  }

  /** Forget the rendered document: its highlights, its ranges, its text. */
  function dropReading(): void {
    clearHighlights()
    ranges = []
    cache = null
  }

  /** Forget what was counted, without touching the query that produced it. */
  function clearCounts(): void {
    total.value = 0
    index.value = -1
    capped.value = false
  }

  // ── Painting ────────────────────────────────────────────────────────────

  /** The active range, or undefined when there is no active match. */
  function activeRange(): StaticRange | undefined {
    return index.value >= 0 ? ranges[index.value] : undefined
  }

  /**
   * Register the active entry, and only it.
   *
   * Stepping changes exactly one thing, and the match entry can hold up to
   * {@link MD_FIND_MAX_MATCHES} ranges — re-registering all of them per Enter spreads
   * every one as an argument into a fresh `Highlight` and makes the engine
   * re-resolve every range, which a held-down Enter then does per repeat.
   */
  function paintActive(): void {
    if (!highlightsSupported()) return
    const active = activeRange()
    if (!active) {
      deleteHighlight(MD_FIND_ACTIVE_HIGHLIGHT)
      return
    }
    const highlight = new Highlight(active)
    // Above the match entry it also belongs to; overlapping ranges inside one
    // entry are unioned rather than painted twice, so priority is what decides
    // which of the two entries wins on the character they share.
    highlight.priority = 1
    setHighlight(MD_FIND_ACTIVE_HIGHLIGHT, highlight)
  }

  /** Register both entries, in two calls however many matches there are. */
  function paintAll(): void {
    if (!highlightsSupported()) return
    if (ranges.length === 0) {
      clearHighlights()
      return
    }
    setHighlight(MD_FIND_MATCH_HIGHLIGHT, new Highlight(...ranges))
    paintActive()
  }

  /**
   * Bring the active match into the reading scroller.
   *
   * One `getBoundingClientRect()` — for the active match, never per match —
   * and the suppression window is opened only when a scroll actually happens,
   * so a match already on screen costs the scroll memory nothing.
   */
  function revealReading(): void {
    const active = activeRange()
    const scroller = toValue(options.container)
    if (!active || !scroller) return
    const rect = mdRangeRect(active)
    if (!rect || (rect.height === 0 && rect.width === 0)) return
    const box = scroller.getBoundingClientRect()
    const margin = Math.min(SCROLL_MARGIN_PX, box.height * 0.25)
    if (rect.top >= box.top + margin && rect.bottom <= box.bottom - margin) return
    suppressForeignScroll()
    scroller.scrollTop += rect.top - box.top - (box.height - rect.height) / 2
  }

  // ── The two engines ─────────────────────────────────────────────────────

  function runReading(needle: string, reveal: boolean): void {
    ranges = []
    const root = toValue(options.readingRoot)
    if (root && needle) {
      if (!cache) cache = mdCollectFindText(root)
      // One over the cap, so "exactly the cap" is not reported as "more than
      // the cap" — the same boundary the editor engine draws.
      const matches = mdFindMatchesIn(cache.folded, needle, MD_FIND_MAX_MATCHES + 1)
      capped.value = matches.length > MD_FIND_MAX_MATCHES
      if (capped.value) matches.length = MD_FIND_MAX_MATCHES
      for (const match of matches) {
        const range = mdFindRange(cache, match)
        if (range) ranges.push(range)
      }
    } else {
      capped.value = false
    }
    total.value = ranges.length
    index.value = ranges.length === 0 ? -1 : Math.min(Math.max(index.value, 0), ranges.length - 1)
    paintAll()
    if (reveal) revealReading()
  }

  function applyStatus(status: NoteSearchStatus): void {
    total.value = status.total
    index.value = status.index
    capped.value = status.capped
  }

  function runEditor(needle: string): void {
    const current = editor()
    if (!current) {
      clearCounts()
      return
    }
    if (!needle) {
      current.find.clear(current.view)
      clearCounts()
      return
    }
    applyStatus(current.find.set(current.view, needle, MD_FIND_MAX_MATCHES))
    // `setNoteSearch` reveals its first match, which scrolls `.cm-scroller` —
    // the box a scroll memory is bound to while editing. Opened after the
    // dispatch rather than before it because the window is short and a query
    // with no matches never scrolls; a `scroll` event is always queued rather
    // than fired synchronously, so this is still ahead of the one it guards.
    if (total.value > 0) suppressForeignScroll()
  }

  /**
   * Search the current mode's engine from the top.
   *
   * `reveal` is an argument rather than a property of which branch ran: both
   * engines scroll their first match into view, and the only caller that does
   * NOT want that is a rebuild the reader did not ask for (a re-render, a fold
   * toggle). Leaving it implicit is what made a mode switch move the viewport
   * in the editing modes and not in reading.
   */
  function run(needle: string, reveal: boolean): void {
    pending.value = false
    if (toValue(options.mode) === 'read') runReading(needle, reveal)
    else runEditor(needle)
  }

  function apply(needle: string): void {
    applied.value = needle
    // A new query always lands on the first match, in either engine.
    index.value = -1
    run(needle, true)
  }

  /**
   * Apply whatever is in the box right now, cancelling any pending pass.
   *
   * Called before every step, and that is not an optimisation: Enter means
   * "go to the next match of what I typed", so a reader who types and hits
   * Enter inside the debounce window would otherwise step a match list built
   * from an earlier prefix — or, on the first query, from nothing at all, and
   * the keystroke would simply vanish.
   */
  function flush(): void {
    if (debounce === null) return
    cancelDebounce()
    apply(query.value)
  }

  watch(query, (next) => {
    cancelDebounce()
    if (!open.value) return
    // Clearing the box costs nothing to answer, so it answers immediately —
    // otherwise the highlights linger for a beat after the text is gone.
    if (!next) {
      apply('')
      return
    }
    debounce = setTimeout(() => {
      debounce = null
      apply(next)
    }, MD_FIND_DEBOUNCE_MS)
  })

  function step(direction: 1 | -1): void {
    flush()
    if (total.value === 0) return
    if (toValue(options.mode) === 'read') {
      index.value = (index.value + direction + total.value) % total.value
      paintActive()
      revealReading()
      return
    }
    const current = editor()
    if (!current) return
    suppressForeignScroll()
    applyStatus(current.find.step(current.view, direction))
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────

  function teardown(): void {
    cancelDebounce()
    dropReading()
    const current = editor()
    if (current) current.find.clear(current.view)
    query.value = ''
    applied.value = ''
    pending.value = false
    clearCounts()
  }

  /**
   * Hand focus back to whatever had it when the bar opened.
   *
   * There is no third fallback on purpose. If the origin is gone and there is
   * no editor, the bar is about to unmount with focus inside it, and the
   * browser returns focus to the document body by itself — which is where it
   * was. The alternative, making the host's root focusable so there is
   * something to aim at, buys nothing and puts a `tabindex` on the element a
   * scroll memory scrolls.
   */
  function restoreFocus(): void {
    const target = origin
    origin = null
    if (target?.isConnected) {
      target.focus()
      return
    }
    toValue(options.editorView)?.focus()
  }

  /**
   * Escape, from anywhere find can be reached from.
   *
   * One listener on the container rather than a handler on the input, because
   * the input is not the only place focus can be: Tab reaches the three
   * buttons, and a reader who clicks back into the prose or into CodeMirror
   * is still inside a find they will expect Escape to end. The container
   * holds the bar, the rendered document and the editor, so it is exactly the
   * region find owns.
   *
   * `defaultPrevented` is the yield: CodeMirror's own Escape (closing a
   * completion popup, leaving tab-focus mode) sits on `.cm-content`, deeper in
   * the tree, and this listener bubbles. Whoever acted first keeps it.
   */
  function attachKeys(root: HTMLElement): void {
    const onKeydown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      open.value = false
    }
    root.addEventListener('keydown', onKeydown)
    detachKeys = () => root.removeEventListener('keydown', onKeydown)
  }

  function releaseKeys(): void {
    detachKeys?.()
    detachKeys = null
  }

  // Bound to the root rather than to the open flag alone, so a root that
  // arrives after the flag does still gets the listener. Rebinding is the
  // whole body, which makes it idempotent for free.
  watch([open, () => toValue(options.container)], ([isOpen, root]) => {
    releaseKeys()
    if (isOpen && root) attachKeys(root)
  })

  watch(open, (isOpen) => {
    if (isOpen) {
      origin =
        typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null
      return
    }
    teardown()
    restoreFocus()
  })

  /**
   * A mode switch keeps the bar and the query and resets to the first match.
   *
   * The index cannot travel: rendered-text offsets and source offsets are
   * different places — source mode sees frontmatter and markdown syntax that
   * reading mode never renders — so match #7 in one is not match #7 in the
   * other, and carrying the number would land the reader somewhere arbitrary.
   *
   * Neither direction searches here, and the reason is the same both times:
   * the surface being switched TO does not exist yet. This watcher runs before
   * Vue has patched, so reading mode's body has not rendered and CodeMirror
   * has not mounted. Searching now would walk the outgoing DOM and publish a
   * count from it — which is how switching to reading flashed `No results`
   * over a document that had five matches. `pending` says the counts mean
   * nothing until the arriving engine reports; `invalidate` and the
   * editor-view watcher below are the two things that clear it.
   */
  watch(
    () => toValue(options.mode),
    (mode) => {
      // Before anything else, including the drop: while find is closed there
      // is nothing to drop, and this watcher shares its flush with a scroll
      // memory's own mode handling. See the header.
      if (!open.value) return
      dropReading()
      clearCounts()
      if (!applied.value) {
        run('', false)
        return
      }
      // `live` ↔ `source` is the exception: the same CodeMirror view stays
      // mounted over the same document, so the arriving surface is already
      // here and nothing has to be waited for.
      if (mode !== 'read' && editor()) {
        run(applied.value, true)
        return
      }
      pending.value = true
    },
  )

  // The editing half of that handover: CodeMirror mounting on a switch INTO
  // live or source, or a new pane on a note switch. `live` ↔ `source` reuses
  // the view and is settled above.
  watch(
    () => toValue(options.editorView),
    (view) => {
      if (!view || !open.value || !applied.value) return
      if (toValue(options.mode) === 'read') return
      index.value = -1
      run(applied.value, true)
    },
  )

  /**
   * The surface has changed under us: catch the counts up to it.
   *
   * In reading mode: the rendered body was replaced, so rebuild against the
   * new one. Also the reading half of the mode handover, which is why the
   * reveal is conditional. A rebuild the reader did not ask for — a
   * re-render, a fold toggle — must not move the viewport; a rebuild that is
   * finishing a mode switch must, because the active match has just reset to
   * the first and leaving it off screen would show a count pointing at
   * nothing.
   *
   * A document with no body to render — missing, unreadable, still loading —
   * never re-renders, so a switch into reading over one leaves `pending` set
   * and the bar shows no count at all. That is the honest answer for a
   * document there is nothing to count in, and the next keystroke settles it
   * either way.
   *
   * In the edit modes: the engine recounts its own matches on every document
   * edit (see `@osdlc/markdown-editor`'s search field), so the fresh truth
   * is already in the view — read it back without dispatching anything.
   */
  function invalidate(): void {
    // Guard first, for the header's reason: a host calls this from every
    // render/change signal, open bar or not.
    if (!open.value) return
    if (toValue(options.mode) !== 'read') {
      const current = editor()
      if (current && applied.value) applyStatus(current.find.status(current.view))
      return
    }
    cache = null
    const finishingSwitch = pending.value
    if (finishingSwitch) index.value = -1
    run(applied.value, finishingSwitch)
  }

  /**
   * Belt for the document-change case.
   *
   * A host that keys its view on the document's identity gets this work from
   * the dispose hook below. It should call this from its address watcher
   * anyway: `CSS.highlights` is a document-wide registry, and "the highlights
   * are cleared" is too load-bearing to rest on a `:key` somebody could
   * reasonably remove.
   *
   * In the edit modes the counts are re-read rather than left at zero. A host
   * that keeps one CodeMirror view across the switch leaves the query in its
   * engine, which recounts against the new document and paints the matches;
   * zeroed counts would show `No results` over them with the step buttons
   * disabled. The host's edit-mode `invalidate` after the new text lands
   * brings the counts up to the new document. A host that remounts the view
   * on the switch (as `MdSurface` does) gets the counts from the editor-view
   * watch, which re-runs the query on the new view; the re-read here then
   * only reads the outgoing view, and is harmless.
   */
  function resetForDocument(): void {
    cancelDebounce()
    dropReading()
    clearCounts()
    // Read mode waits for the renderer's `rendered`.
    if (toValue(options.mode) !== 'read') invalidate()
  }

  function openFind(): void {
    open.value = true
    focusTick.value += 1
  }

  onScopeDispose(() => {
    cancelDebounce()
    releaseKeys()
    dropReading()
    open.value = false
  })

  return {
    open,
    query,
    total,
    index,
    capped,
    applied,
    pending,
    focusTick,
    foldedCount,
    openFind,
    close() {
      open.value = false
    },
    next: () => step(1),
    previous: () => step(-1),
    invalidate,
    resetForDocument,
  }
}
