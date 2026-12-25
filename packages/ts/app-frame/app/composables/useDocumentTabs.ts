/* oxlint-disable unicorn/no-useless-spread -- a spread copy is a snapshot of a collection the loop changes */
/**
 * Open documents — the Obsidian-style tab set the centre stage carries.
 *
 * `m6-subfunctions.html`: *"the row below the titlebar is now free for entity
 * tabs: files opened from Browse, Lint, or the palette stack there as document
 * tabs, VS Code-style, with vault dots."* This is that set, one per window, and
 * it is the second half of the browse column — a column with nowhere to open
 * into is a file picker, not a browser.
 *
 * # A tab is a selection with a lifetime
 *
 * The shell already has a selection contract (`useShellSelection`): what the
 * window is pointing at, right now, one at a time. A document tab is the same
 * `{scopeItem, path}` pair kept around after the pointer moves on — which is
 * why opening, activating and closing all WRITE the selection here rather than
 * leaving the two to be kept in step by every caller.
 *
 * The consequences are the ones a tab strip should have:
 *
 * - opening a document selects it, so the context dock resolves `file` against
 *   it with no second call;
 * - activating another tab re-points the dock;
 * - closing the active tab falls to its neighbour and selects THAT, so the dock
 *   never describes a document that is no longer open;
 * - closing the last tab clears the selection, which resolves back to `scope` —
 *   the subject an empty selection has always meant.
 *
 * # Domain-free (§2b.8)
 *
 * A tab is `{scopeItem, path, label}` plus three optional presentation strings
 * — `icon`, `hue` and `view`: the id of an item in the host's scope, an opaque
 * address inside it, and things to render with. The frame does not know what
 * any of them are; `path` is the same opaque address `ScopeItemSelection`
 * already carries and is never split, joined or interpreted here, and the three
 * optional strings are stored and handed back untouched. `view` in particular
 * is a KEY, not a component: what it names is the host's business, resolved
 * through the capability registry's `lens` slot (`useCapabilities.ts`).
 *
 * # One list, many stages
 *
 * The set is one list, and every tab names which stage of the split layout
 * holds it. One list rather than one per stage because a tab MOVES between
 * them and belongs to none: {@link moveToStage} is a field write, not a
 * hand-off, so a document cannot end up in two stages or in none.
 *
 * The layout those stages sit in is the tree in `utils/stageTree.ts` — every
 * leaf a stage, every node a horizontal or vertical split, bounded by
 * `MAX_STAGE_DEPTH` and `MAX_STAGES`. This module owns the one live tree and
 * keeps it in step with the tab list: a stage comes into being by splitting
 * another ({@link splitToStage}) and, unless it is the routed root stage, goes
 * away the moment its last document leaves it.
 *
 * The selection follows the FOCUSED stage — {@link focusStage} is the whole of
 * "the dock follows whichever stage last had focus". Every write here ends by
 * re-publishing it from that stage, so the invariant "the shell selection is
 * the focused stage's active document" holds by construction rather than by
 * each verb remembering.
 */
import { computed, reactive, type ComputedRef } from 'vue'
import { clearShellSelection, selectScopeItem } from './useShellSelection'
import type { TabSource } from './useTabSources'
import {
  canSplitStage,
  flattenLayout,
  hasStage,
  removeStage,
  rootLayout,
  setSplitRatio,
  splitForEdge,
  splitStage,
  stageIds,
  ROOT_STAGE,
  type DropEdge,
  type StageId,
  type StageLayout,
  type StageNode,
} from '../utils/stageTree'

/**
 * One open document. `key` is derived once and is the tab's identity.
 *
 * @experimental
 */
export interface DocumentTab {
  /** Stable identity: scope item + address. Opaque — built here, never parsed. */
  key: string
  /** Which stage of the split layout holds it. See `utils/stageTree.ts`. */
  stage: StageId
  /** A `ScopeItem.id`. */
  scopeItem: string
  /** The opaque address inside that item. */
  path: string
  /** What to render on the tab. */
  label: string
  /** Glyph name for the tab, opaque. Absent = the strip's own fallback. */
  icon?: string
  /** Hue for the tab's dot, opaque. Absent = the scope item's own. */
  hue?: string
  /** Which registered lens renders this document. Absent = the host's default. */
  view?: string
}

/**
 * What a caller supplies to open one. `key` is derived.
 *
 * The optional fields accept an explicit `undefined` where {@link DocumentTab}'s
 * do not: a caller's icon usually comes from a lookup that can miss, and making
 * every such site spread the field conditionally to satisfy
 * `exactOptionalPropertyTypes` buys nothing. `openDocument` normalises — a tab
 * either carries a field or does not.
 *
 * @experimental
 */
export interface OpenDocumentInput {
  scopeItem: string
  path: string
  /** Absent = the path. */
  label?: string | undefined
  icon?: string | undefined
  hue?: string | undefined
  view?: string | undefined
}

/**
 * Tab identity. Same control-character device as `scopeSignature`: neither half
 * can contain it, so two different documents can never collide into one tab.
 *
 * @experimental
 */
export function documentKey(scopeItem: string, path: string): string {
  return `${scopeItem}\u0000${path}`
}

// SPA-only singleton, matching the selection contract this drives. One window,
// one tab set — a second window is a second app instance with its own state.
//
// `active` is one key PER STAGE: each stage keeps its own active document, so
// activating a tab in one does not disturb what another is showing. `focus` is
// the stage the window is pointing at, and `layout` is the tree they live in.
const state = reactive<{
  tabs: DocumentTab[]
  active: Record<StageId, string | null>
  focus: StageId
  layout: StageNode
}>({
  tabs: [],
  active: { [ROOT_STAGE]: null },
  focus: ROOT_STAGE,
  layout: rootLayout(),
})

// Stage and divider ids are minted here and never reused within a session, so
// a stage that came and went cannot be mistaken for its replacement. Both
// counters reset with `closeAllDocuments`, which leaves nothing to mistake.
let mintedStages = 0
let mintedSplits = 0

function mintStage(): StageId {
  mintedStages += 1
  return `stage-${mintedStages}`
}

function mintSplit(): string {
  mintedSplits += 1
  return `split-${mintedSplits}`
}

/** Publish the selection a tab stands for. */
function pointAt(tab: DocumentTab | undefined): void {
  if (tab === undefined) clearShellSelection()
  else selectScopeItem(tab.scopeItem, tab.path)
}

/** The document the window is pointing at: the focused stage's active tab. */
function focusedTab(): DocumentTab | undefined {
  return state.tabs.find((tab) => tab.key === state.active[state.focus])
}

/** Re-publish the selection from the focused stage. Every verb ends here. */
function republish(): void {
  pointAt(focusedTab())
}

/** The tabs in one stage, in the order its strip draws them. */
function column(stage: StageId): DocumentTab[] {
  return state.tabs.filter((tab) => tab.stage === stage)
}

/**
 * Hand a stage's active document to the neighbour of the one leaving it: the
 * tab to its right, falling back to the left, as every tabbed editor does.
 * `place` is the leaver's own index within `rest`'s original stage.
 */
function fallToNeighbour(stage: StageId, rest: readonly DocumentTab[], place: number): void {
  const next = rest[place] ?? rest[place - 1]
  state.active[stage] = next?.key ?? null
}

/** The first stage still holding a document, for focus to fall back to. */
function stageHoldingSomething(): StageId {
  return stageIds(state.layout).find((id) => column(id).length > 0) ?? ROOT_STAGE
}

/**
 * Drop a stage the layout no longer needs.
 *
 * A stage exists to hold documents, so one that has lost its last is removed
 * and its sibling takes its parent's place — a split with one child never
 * exists. The routed stage is the exception: `<NuxtPage>` draws into it, so it
 * outlives every document it ever held. Focus still leaves either kind once it
 * is empty: an empty stage holding focus would clear the selection while
 * another stage is showing a document.
 */
function collapseIfEmpty(stage: StageId): void {
  if (column(stage).length > 0) return
  if (stage === ROOT_STAGE) {
    if (state.focus === stage) state.focus = stageHoldingSomething()
    return
  }
  state.layout = removeStage(state.layout, stage)
  delete state.active[stage]
  if (state.focus === stage) state.focus = stageHoldingSomething()
}

/**
 * Open a document, or re-activate it if it is already open. Selects it either
 * way — clicking a file you already have open should still point the dock at
 * it.
 *
 * A re-open RE-SEEDS the tab in place rather than minting a second one: `key`
 * is the `{scopeItem, path}` pair, so two opens of one document are one tab,
 * and the LATER open is the one that describes it. That is the rule because
 * the second caller is the one with the fresher answer — a document reached
 * from a richer surface should not keep the poorer surface's label and glyph
 * for the rest of the session. It cuts both ways, and deliberately: an open
 * that names no icon leaves the tab with none, exactly as a first open would.
 *
 * The one field the re-seed keeps is `stage`. Placement is not description: a
 * document already open in another stage stays there and is activated where it
 * is, because yanking it back across a divider is not a fresher answer, it is
 * a lost place.
 *
 * @experimental
 */
export function openDocument(input: OpenDocumentInput): DocumentTab {
  const key = documentKey(input.scopeItem, input.path)
  const index = state.tabs.findIndex((entry) => entry.key === key)
  const tab: DocumentTab = {
    key,
    stage: state.tabs[index]?.stage ?? ROOT_STAGE,
    scopeItem: input.scopeItem,
    path: input.path,
    label: input.label ?? input.path,
    // Spread rather than assigned: `exactOptionalPropertyTypes` distinguishes
    // "absent" from "present and undefined", and a tab carrying an explicit
    // `icon: undefined` is not the same object as one carrying no icon.
    ...(input.icon !== undefined ? { icon: input.icon } : {}),
    ...(input.hue !== undefined ? { hue: input.hue } : {}),
    ...(input.view !== undefined ? { view: input.view } : {}),
  }
  if (index === -1) state.tabs.push(tab)
  else state.tabs.splice(index, 1, tab)
  state.active[tab.stage] = key
  state.focus = tab.stage
  republish()
  return tab
}

/**
 * Make an already-open document the active one in its own stage, and point the
 * window at that stage. A key nobody opened is a no-op.
 *
 * @experimental
 */
export function activateDocument(key: string): void {
  const tab = state.tabs.find((entry) => entry.key === key)
  if (!tab) return
  state.active[tab.stage] = key
  state.focus = tab.stage
  republish()
}

/**
 * Close one document. If it was its stage's active one, the neighbour to its
 * right takes over (falling back to the left). Closing the last document in a
 * stage other than the routed root collapses that stage and promotes its
 * sibling; closing the last document anywhere clears the selection.
 *
 * @experimental
 */
export function closeDocument(key: string): void {
  const index = state.tabs.findIndex((tab) => tab.key === key)
  if (index === -1) return
  const tab = state.tabs[index]!
  const stage = tab.stage
  const siblings = column(stage)
  const place = siblings.indexOf(tab)
  state.tabs.splice(index, 1)
  if (state.active[stage] === key)
    fallToNeighbour(
      stage,
      siblings.filter((entry) => entry !== tab),
      place,
    )
  collapseIfEmpty(stage)
  republish()
}

/**
 * Close every document, collapse the layout, and clear the selection.
 *
 * @experimental
 */
export function closeAllDocuments(): void {
  state.tabs.splice(0, state.tabs.length)
  for (const id of Object.keys(state.active)) delete state.active[id]
  state.active[ROOT_STAGE] = null
  state.focus = ROOT_STAGE
  state.layout = rootLayout()
  mintedStages = 0
  mintedSplits = 0
  clearShellSelection()
}

/**
 * Move a document into a stage that already exists, optionally before one of
 * its tabs.
 *
 * One verb for both halves of a drag that reshapes nothing: dropped on another
 * stage's strip it moves across, dropped on its own it reorders, and `before`
 * is whichever tab it landed on — absent means the end of the stage. The moved
 * document becomes that stage's active one and the stage takes focus, because
 * a drag is a deliberate act of attention and the dock should follow it.
 *
 * The stage it LEFT falls to a neighbour exactly as a close would, and
 * collapses if that was its last document, unless it is the routed root stage.
 *
 * Reports whether anything moved. A document dropped on the stage it is
 * already in, with no tab to land before, has not been asked to go anywhere —
 * shuffling it to the end of its own strip is not what that gesture meant.
 *
 * @experimental
 */
export function moveToStage(key: string, stage: StageId, before?: string): boolean {
  if (key === before) return false
  if (!hasStage(state.layout, stage)) return false
  const index = state.tabs.findIndex((tab) => tab.key === key)
  if (index === -1) return false
  const tab = state.tabs[index]!
  const from = tab.stage
  if (from === stage && before === undefined) return false
  const siblings = column(from)
  const place = siblings.indexOf(tab)

  tab.stage = stage
  state.tabs.splice(index, 1)
  const at = before === undefined ? -1 : state.tabs.findIndex((entry) => entry.key === before)
  if (at === -1) state.tabs.push(tab)
  else state.tabs.splice(at, 0, tab)

  if (from !== stage) {
    if (state.active[from] === key)
      fallToNeighbour(
        from,
        siblings.filter((entry) => entry !== tab),
        place,
      )
    collapseIfEmpty(from)
  }
  state.active[stage] = key
  state.focus = stage
  republish()
  return true
}

/**
 * Reorder one stage's strip: the tab at `from` lands at `to`, both indexes
 * into that stage's own order. The other stages' tabs keep their slots in the
 * one list. Reports whether anything moved.
 *
 * @experimental
 */
export function reorderDocument(stage: StageId, from: number, to: number): boolean {
  const own = column(stage)
  if (from === to || !own[from] || !own[to]) return false
  const slots = own.map((tab) => state.tabs.indexOf(tab))
  const [moved] = own.splice(from, 1)
  own.splice(to, 0, moved!)
  slots.forEach((slot, i) => state.tabs.splice(slot, 1, own[i]!))
  return true
}

/**
 * One stage's strip as a tab source (`useTabSources.ts`), for `StageColumn` to
 * register. `main`: with focus outside every strip, the most recently active
 * stage takes the tab commands.
 *
 * @experimental
 */
export function documentTabSource(
  stage: StageId,
  element: () => Element | null | undefined,
): TabSource {
  const at = (index: number) => column(stage)[index]?.key
  return {
    id: `documents.${stage}`,
    element,
    main: true,
    count: () => column(stage).length,
    activeIndex: () => column(stage).findIndex((tab) => tab.key === state.active[stage]),
    activate: (index) => {
      const key = at(index)
      if (key !== undefined) activateDocument(key)
    },
    close: (index) => {
      const key = at(index)
      if (key !== undefined) closeDocument(key)
    },
    move: (from, to) => void reorderDocument(stage, from, to),
  }
}

/**
 * The stage a document would vacate by leaving: its own, but only when it is
 * the last one there, so the stage would empty behind it (and collapse, unless
 * it is the routed root stage).
 */
function vacatedBy(tab: DocumentTab): StageId | undefined {
  return column(tab.stage).length === 1 ? tab.stage : undefined
}

/**
 * Whether dropping `key` on one of `target`'s edges would be allowed — what a
 * drop overlay asks before it offers an edge at all.
 *
 * Not drawing the edge IS the refusal, the same affordance an unreachable drop
 * zone has always had here: a gesture the layout cannot honour is never
 * offered, so a drop that lands anyway reads as a move into the stage rather
 * than a split that silently did nothing.
 *
 * @experimental
 */
export function canSplitFrom(key: string, target: StageId): boolean {
  const tab = state.tabs.find((entry) => entry.key === key)
  if (!tab) return false
  return canSplitStage(state.layout, target, vacatedBy(tab))
}

/**
 * Land a dragged document on one of a stage's edges: split that stage in the
 * direction the edge names and open the document in the new half. A drop in
 * the middle is a plain {@link moveToStage}.
 *
 * Reports whether the layout took the gesture, so a caller can tell a refusal
 * from a move.
 *
 * @experimental
 */
export function splitToStage(key: string, target: StageId, edge: DropEdge): boolean {
  const plan = splitForEdge(edge)
  if (plan === null) return moveToStage(key, target)
  const tab = state.tabs.find((entry) => entry.key === key)
  if (!tab) return false
  const vacating = vacatedBy(tab)
  if (!canSplitStage(state.layout, target, vacating)) return false
  const fresh = mintStage()
  state.layout = splitStage(
    state.layout,
    target,
    plan.direction,
    plan.placement,
    fresh,
    mintSplit(),
    vacating,
  )
  state.active[fresh] = null
  // The move does the rest: it collapses the stage the document vacated, makes
  // it the new stage's active one, and points the dock at it.
  moveToStage(key, fresh)
  return true
}

/**
 * Move one divider, as a share of its split's axis. See `setSplitRatio`.
 *
 * @experimental
 */
export function resizeSplit(splitId: string, ratio: number): void {
  state.layout = setSplitRatio(state.layout, splitId, ratio)
}

/**
 * Every stage and divider, with the share of the frame each occupies.
 *
 * @experimental
 */
export function useStageLayout(): ComputedRef<StageLayout> {
  return computed(() => flattenLayout(state.layout))
}

/**
 * Point the window at a stage — the whole of "the dock follows whichever stage
 * last had focus".
 *
 * A no-op when that stage is already focused, or holds nothing. The first
 * guard is what keeps a click inside the stage you are already in from
 * overwriting a selection something else made; the second is why an empty
 * routed stage cannot take the dock away from a document that is on screen.
 *
 * @experimental
 */
export function focusStage(stage: StageId): void {
  if (state.focus === stage) return
  if (column(stage).length === 0) return
  state.focus = stage
  republish()
}

/**
 * Close every document belonging to scope items that are no longer on offer.
 *
 * A host calls this when its scope changes: a tab naming an item the user can
 * no longer see is the same staleness `useShellSelection` prunes, except a tab
 * is state rather than a computed, so it has to be told. Deliberately explicit
 * — the frame does not know whether a host's scope change means "gone" or
 * "temporarily filtered".
 *
 * @experimental
 */
export function pruneDocuments(scopeItemIds: readonly string[]): void {
  const live = new Set(scopeItemIds)
  for (const tab of [...state.tabs]) {
    if (!live.has(tab.scopeItem)) closeDocument(tab.key)
  }
}

/**
 * The document a pointer is dragging right now, or none.
 *
 * Module state rather than a component ref because one gesture crosses three
 * components: the strip it started in, the strip it may land in, and the
 * stage's drop overlay, which is drawn only while this is set. Cleared on
 * `dragend`, which fires whether the drop landed or not.
 */
const drag = reactive<{ key: string | null }>({ key: null })

/**
 * The type a tab drag carries. Private on purpose: a file dropped from the OS,
 * or a selection dragged out of the page, must not be read as a tab.
 *
 * @experimental
 */
export const DOCUMENT_TAB_MIME = 'application/x-shell-document-tab'

/**
 * The document a drop carries: the event's own payload, falling back to the
 * drag in flight. The fallback is load-bearing — a `dataTransfer` read can come
 * back empty when the drag crossed a boundary the engine treats as protected,
 * and the gesture is still the one this window started.
 *
 * @experimental
 */
export function droppedDocumentKey(event: DragEvent): string | null {
  const carried = event.dataTransfer?.getData(DOCUMENT_TAB_MIME)
  return carried !== undefined && carried !== '' ? carried : drag.key
}

/**
 * A tab strip announcing that one of its tabs is being dragged.
 *
 * @experimental
 */
export function beginTabDrag(key: string): void {
  drag.key = key
}

/**
 * The gesture is over, landed or not.
 *
 * @experimental
 */
export function endTabDrag(): void {
  drag.key = null
}

/**
 * The document being dragged, for a drop target that has to draw itself.
 *
 * @experimental
 */
export function useTabDrag(): ComputedRef<string | null> {
  return computed(() => drag.key)
}

/**
 * What {@link useDocumentTabs} returns: the open documents, the active one and
 * the focused stage, as reactive reads.
 *
 * @experimental
 */
export interface UseDocumentTabs {
  tabs: ComputedRef<readonly DocumentTab[]>
  /** The active tab, or `undefined` when nothing is open. */
  active: ComputedRef<DocumentTab | undefined>
  activeKey: ComputedRef<string | null>
  /** Which stage the window is pointing at. The same answer for every caller. */
  focusedStage: ComputedRef<StageId>
}

/**
 * The open set and which one is active. Read-only; the verbs above write.
 *
 * With a `stage`, that one stage: its own tabs in their own order and its own
 * active document, which is what a single tab strip renders. Without one,
 * every tab, and `active` is the FOCUSED stage's — the document the window is
 * pointing at, which is what it meant when there was only one stage.
 *
 * @experimental
 */
export function useDocumentTabs(stage?: StageId): UseDocumentTabs {
  const activeKey = computed(() => state.active[stage ?? state.focus] ?? null)
  return {
    tabs: computed(() => (stage === undefined ? state.tabs : column(stage))),
    active: computed(() => state.tabs.find((tab) => tab.key === activeKey.value)),
    activeKey,
    focusedStage: computed(() => state.focus),
  }
}
