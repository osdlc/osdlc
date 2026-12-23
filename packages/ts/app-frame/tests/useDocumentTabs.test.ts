import { afterEach, describe, expect, test } from 'vitest'
import {
  activateDocument,
  canSplitFrom,
  closeAllDocuments,
  closeDocument,
  documentKey,
  focusStage,
  moveToStage,
  openDocument,
  pruneDocuments,
  resizeSplit,
  splitToStage,
  useDocumentTabs,
  useStageLayout,
} from '../app/composables/useDocumentTabs'
import { rawShellSelection, subjectOf } from '../app/composables/useShellSelection'
import {
  MAX_STAGES,
  MIN_STAGE_RATIO,
  ROOT_STAGE,
  type DropEdge,
  type StageId,
} from '../app/utils/stageTree'

/**
 * The open-document set, and the half of it that matters: every verb here
 * WRITES the shell selection, so the context dock and the tab strip cannot
 * disagree about what the window is pointing at. Each test below asserts the
 * tab set and the selection together for exactly that reason.
 */

afterEach(() => {
  closeAllDocuments()
})

const tabs = () => useDocumentTabs().tabs.value
const active = () => useDocumentTabs().active.value
/** One stage's tabs, in the order its own strip draws them. */
const paths = (stage: StageId) => useDocumentTabs(stage).tabs.value.map((tab) => tab.path)
/** Every stage, in the order the layout draws them. */
const stages = () => useStageLayout().value.stages.map((placement) => placement.id)

/**
 * Drop a document on one of `target`'s edges, the way the overlay does, and
 * report the stage that appeared — empty when the layout refused the gesture.
 * Stage ids are minted inside the module, so this is how a test names one.
 */
function splitTo(key: string, target: StageId, edge: DropEdge): StageId {
  const before = new Set(stages())
  splitToStage(key, target, edge)
  return stages().find((id) => !before.has(id)) ?? ''
}

/** The commonest gesture: a tab dragged out of the routed stage. */
function splitOut(path: string, edge: DropEdge, scopeItem = 'v1'): StageId {
  return splitTo(documentKey(scopeItem, path), ROOT_STAGE, edge)
}

describe('opening', () => {
  test('opening adds a tab, activates it, and selects it', () => {
    openDocument({ scopeItem: 'v1', path: 'Notes/a.md', label: 'a.md' })
    expect(tabs().map((tab) => tab.label)).toEqual(['a.md'])
    expect(active()?.path).toBe('Notes/a.md')
    expect(rawShellSelection()).toEqual({ scopeItem: 'v1', path: 'Notes/a.md' })
    // The subject shape is what the dock resolves against.
    expect(subjectOf(rawShellSelection())).toBe('file')
  })

  test('opening the same document twice re-activates rather than duplicating', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    expect(tabs().map((tab) => tab.path)).toEqual(['a.md', 'b.md'])
    expect(active()?.path).toBe('a.md')
    expect(rawShellSelection()).toEqual({ scopeItem: 'v1', path: 'a.md' })
  })

  test('the same address in two scope items is two documents', () => {
    openDocument({ scopeItem: 'v1', path: 'README.md' })
    openDocument({ scopeItem: 'v2', path: 'README.md' })
    expect(tabs()).toHaveLength(2)
    expect(active()?.scopeItem).toBe('v2')
  })

  test('an unnamed document falls back to its address rather than to a blank tab', () => {
    openDocument({ scopeItem: 'v1', path: 'Notes/a.md' })
    expect(tabs()[0]!.label).toBe('Notes/a.md')
  })
})

describe('the presentation fields', () => {
  /**
   * `icon`, `hue` and `view` are stored and handed back, and that is the whole
   * of the frame's involvement (§2b.8). Nothing here reads them: no glyph is
   * validated, no hue is parsed, and `view` names a renderer this file has
   * never heard of.
   */
  test('a tab carries the three strings it was opened with, untouched', () => {
    openDocument({
      scopeItem: 'v1',
      path: 'a.md',
      label: 'a',
      icon: 'i-lucide-terminal',
      hue: '212',
      view: 'agent-pants.note',
    })
    expect(tabs()[0]).toEqual({
      key: documentKey('v1', 'a.md'),
      stage: ROOT_STAGE,
      scopeItem: 'v1',
      path: 'a.md',
      label: 'a',
      icon: 'i-lucide-terminal',
      hue: '212',
      view: 'agent-pants.note',
    })
  })

  test('a tab opened without them carries none — no defaults are invented here', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    const tab = tabs()[0]!
    expect(tab.icon).toBeUndefined()
    expect(tab.hue).toBeUndefined()
    expect(tab.view).toBeUndefined()
    // Absent, not present-and-undefined: the fallback glyph is the strip's
    // decision, and the strip can only make it if the field is really missing.
    // `stage` is not one of the three — every tab has a stage, always.
    expect(Object.keys(tab).sort()).toEqual(['key', 'label', 'path', 'scopeItem', 'stage'])
  })

  test('re-opening one document updates the tab in place rather than adding a second', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md', icon: 'i-lucide-file-text' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    openDocument({ scopeItem: 'v1', path: 'a.md', label: 'a', icon: 'i-lucide-bot' })

    // Re-seed semantics: see openDocument's doc comment in ../app/composables/useDocumentTabs.ts.
    expect(tabs().map((tab) => tab.path)).toEqual(['a.md', 'b.md'])
    expect(tabs()[0]!.icon).toBe('i-lucide-bot')
    expect(tabs()[0]!.label).toBe('a')
    expect(active()?.path).toBe('a.md')
  })

  test('a re-open that names no icon leaves the tab with none', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md', icon: 'i-lucide-bot', view: 'x' })
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    expect(tabs()).toHaveLength(1)
    // Re-seed semantics: see openDocument's doc comment in ../app/composables/useDocumentTabs.ts.
    expect(tabs()[0]!.icon).toBeUndefined()
    expect(tabs()[0]!.view).toBeUndefined()
  })
})

describe('activating', () => {
  test('activating another tab re-points the selection', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v2', path: 'b.md' })
    activateDocument(documentKey('v1', 'a.md'))
    expect(active()?.path).toBe('a.md')
    expect(rawShellSelection()).toEqual({ scopeItem: 'v1', path: 'a.md' })
  })

  test('a key nobody opened changes nothing', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    activateDocument(documentKey('v9', 'nope.md'))
    expect(active()?.path).toBe('a.md')
    expect(rawShellSelection()).toEqual({ scopeItem: 'v1', path: 'a.md' })
  })
})

describe('closing', () => {
  test('closing the active tab falls to its right neighbour, and the selection follows', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    openDocument({ scopeItem: 'v1', path: 'c.md' })
    activateDocument(documentKey('v1', 'b.md'))
    closeDocument(documentKey('v1', 'b.md'))
    expect(tabs().map((tab) => tab.path)).toEqual(['a.md', 'c.md'])
    expect(active()?.path).toBe('c.md')
    expect(rawShellSelection()).toEqual({ scopeItem: 'v1', path: 'c.md' })
  })

  test('closing the last tab on the right falls left', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    closeDocument(documentKey('v1', 'b.md'))
    expect(active()?.path).toBe('a.md')
  })

  test('closing an inactive tab leaves the active one and the selection alone', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    closeDocument(documentKey('v1', 'a.md'))
    expect(active()?.path).toBe('b.md')
    expect(rawShellSelection()).toEqual({ scopeItem: 'v1', path: 'b.md' })
  })

  test('closing the last document clears the selection back to the `scope` subject', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    closeDocument(documentKey('v1', 'a.md'))
    expect(tabs()).toEqual([])
    expect(active()).toBeUndefined()
    expect(rawShellSelection()).toBeNull()
    // Not "nothing": an empty selection is the whole scope. That is the rule
    // the dock depends on to show a view's own panels before anything is picked.
    expect(subjectOf(rawShellSelection())).toBe('scope')
  })
})

describe('pruning', () => {
  test('documents belonging to items that left the scope are closed', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v2', path: 'b.md' })
    pruneDocuments(['v1'])
    expect(tabs().map((tab) => tab.scopeItem)).toEqual(['v1'])
    // The active one went with it, so the selection moved to what is left
    // rather than describing a document nobody can reach.
    expect(rawShellSelection()).toEqual({ scopeItem: 'v1', path: 'a.md' })
  })

  test('pruning against a scope that still holds everything is a no-op', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v2', path: 'b.md' })
    pruneDocuments(['v1', 'v2', 'v3'])
    expect(tabs()).toHaveLength(2)
    expect(active()?.scopeItem).toBe('v2')
  })
})

describe('the split layout', () => {
  /**
   * The stage tree as the tab set sees it. Every tab opens in the routed
   * stage; dropping one on another stage's edge splits that stage and takes
   * the document with it, and every stage but the routed one lives exactly as
   * long as it holds one. The selection follows the FOCUSED stage, which is the
   * whole of "the dock follows whichever stage last had focus".
   *
   * The arithmetic of the tree itself is asserted in `stageTree.test.ts`; what
   * is asserted here is that the tab set and the tree stay in step.
   */
  test('a document opens in the routed stage, and that is the only stage there is', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    expect(tabs()[0]!.stage).toBe(ROOT_STAGE)
    expect(stages()).toEqual([ROOT_STAGE])
  })

  test('an edge drop splits the stage and takes the document out of it', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    const beside = splitOut('b.md', 'right')
    expect(paths(ROOT_STAGE)).toEqual(['a.md'])
    expect(paths(beside)).toEqual(['b.md'])
    // The stage it left keeps an active document of its own.
    expect(useDocumentTabs(ROOT_STAGE).active.value?.path).toBe('a.md')
    // And the moved one takes focus, so the dock describes it.
    expect(useDocumentTabs().focusedStage.value).toBe(beside)
    expect(rawShellSelection()).toEqual({ scopeItem: 'v1', path: 'b.md' })
  })

  test('the edge decides the direction and the side', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    const beside = splitOut('b.md', 'left')
    // `left` puts the new stage first and divides the width.
    expect(stages()).toEqual([beside, ROOT_STAGE])
    const boxes = useStageLayout().value.stages
    expect(boxes[0]!.box).toEqual({ left: 0, top: 0, width: 50, height: 100 })
    expect(useStageLayout().value.dividers[0]!.direction).toBe('row')
  })

  test('a column edge stacks rather than divides the width', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    const below = splitOut('b.md', 'bottom')
    expect(stages()).toEqual([ROOT_STAGE, below])
    expect(useStageLayout().value.stages[1]!.box).toEqual({
      left: 0,
      top: 50,
      width: 100,
      height: 50,
    })
    expect(useStageLayout().value.dividers[0]!.direction).toBe('column')
  })

  test('a stage can be split again, in the other direction', () => {
    for (const path of ['a.md', 'b.md', 'c.md']) openDocument({ scopeItem: 'v1', path })
    const beside = splitOut('b.md', 'right')
    splitToStage(documentKey('v1', 'c.md'), beside, 'bottom')
    expect(stages()).toHaveLength(3)
    expect(paths(ROOT_STAGE)).toEqual(['a.md'])
    expect(
      useStageLayout()
        .value.dividers.map((d) => d.direction)
        .sort(),
    ).toEqual(['column', 'row'])
  })

  test('the stage cap refuses a split that would pass it', () => {
    for (const path of ['a.md', 'b.md', 'c.md', 'd.md', 'e.md']) {
      openDocument({ scopeItem: 'v1', path })
    }
    const second = splitOut('b.md', 'right')
    const third = splitToStage(documentKey('v1', 'c.md'), second, 'bottom')
    const fourth = splitToStage(documentKey('v1', 'd.md'), ROOT_STAGE, 'bottom')
    expect(third && fourth).toBe(true)
    expect(stages()).toHaveLength(MAX_STAGES)

    // The refusal is reported, nothing moves, and the drop overlay is told the
    // same answer so it never offers the edge in the first place.
    expect(canSplitFrom(documentKey('v1', 'e.md'), ROOT_STAGE)).toBe(false)
    expect(splitToStage(documentKey('v1', 'e.md'), ROOT_STAGE, 'right')).toBe(false)
    expect(stages()).toHaveLength(MAX_STAGES)
    expect(paths(ROOT_STAGE)).toEqual(['a.md', 'e.md'])
  })

  test('a stage the drag will empty does not count against the cap', () => {
    for (const path of ['a.md', 'b.md', 'c.md', 'd.md']) openDocument({ scopeItem: 'v1', path })
    const second = splitOut('b.md', 'right')
    splitToStage(documentKey('v1', 'c.md'), second, 'bottom')
    splitToStage(documentKey('v1', 'd.md'), ROOT_STAGE, 'bottom')
    expect(stages()).toHaveLength(MAX_STAGES)

    // `d.md` is the only document in the stage it is being dragged out of, so
    // that stage collapses behind it and the count lands back where it was.
    const key = documentKey('v1', 'd.md')
    expect(canSplitFrom(key, second)).toBe(true)
    expect(splitToStage(key, second, 'right')).toBe(true)
    expect(stages()).toHaveLength(MAX_STAGES)
  })

  test('a stage cannot be split with its own only document', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    const beside = splitOut('b.md', 'right')
    const key = documentKey('v1', 'b.md')
    expect(canSplitFrom(key, beside)).toBe(false)
    expect(splitToStage(key, beside, 'bottom')).toBe(false)
    expect(stages()).toHaveLength(2)
  })

  test('dropping a document in the middle of a stage moves it, splitting nothing', () => {
    for (const path of ['a.md', 'b.md', 'c.md']) openDocument({ scopeItem: 'v1', path })
    const beside = splitOut('b.md', 'right')
    expect(splitToStage(documentKey('v1', 'c.md'), beside, 'centre')).toBe(true)
    expect(stages()).toHaveLength(2)
    expect(paths(beside)).toEqual(['b.md', 'c.md'])
  })

  test('dropping a document in the middle of the stage it is already in does nothing', () => {
    for (const path of ['a.md', 'b.md', 'c.md']) openDocument({ scopeItem: 'v1', path })
    // The gesture asked for nothing, so the strip must not shuffle the tab to
    // the end of itself — and the caller is told nothing happened.
    expect(splitToStage(documentKey('v1', 'a.md'), ROOT_STAGE, 'centre')).toBe(false)
    expect(paths(ROOT_STAGE)).toEqual(['a.md', 'b.md', 'c.md'])
  })

  test('a middle drop of a key nobody opened is reported as the no-op it is', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    expect(splitToStage(documentKey('v1', 'gone.md'), ROOT_STAGE, 'centre')).toBe(false)
  })

  test('emptying the routed stage does not buy a fifth one', () => {
    for (const path of ['a.md', 'b.md', 'c.md', 'd.md']) openDocument({ scopeItem: 'v1', path })
    const second = splitOut('b.md', 'right')
    splitToStage(documentKey('v1', 'c.md'), second, 'right')
    splitToStage(documentKey('v1', 'd.md'), ROOT_STAGE, 'right')
    expect(stages()).toHaveLength(MAX_STAGES)

    // `a.md` is the routed stage's last document — but the routed stage never
    // collapses, so dragging it out frees nothing and the cap still binds.
    const key = documentKey('v1', 'a.md')
    expect(canSplitFrom(key, second)).toBe(false)
    expect(splitToStage(key, second, 'right')).toBe(false)
    expect(stages()).toHaveLength(MAX_STAGES)
    expect(paths(ROOT_STAGE)).toEqual(['a.md'])
  })

  test('each stage closes its own tabs and leaves the others alone', () => {
    for (const path of ['a.md', 'b.md', 'c.md']) openDocument({ scopeItem: 'v1', path })
    const beside = splitOut('c.md', 'right')
    closeDocument(documentKey('v1', 'b.md'))
    expect(paths(ROOT_STAGE)).toEqual(['a.md'])
    expect(paths(beside)).toEqual(['c.md'])
    // The second stage was focused and stays pointed at its own document —
    // closing a tab elsewhere is not a reason to look away from it.
    expect(rawShellSelection()).toEqual({ scopeItem: 'v1', path: 'c.md' })
  })

  test('a drop before a sibling reorders one stage without touching the others', () => {
    for (const path of ['a.md', 'b.md', 'c.md']) openDocument({ scopeItem: 'v1', path })
    const beside = splitOut('c.md', 'right')
    moveToStage(documentKey('v1', 'b.md'), ROOT_STAGE, documentKey('v1', 'a.md'))
    expect(paths(ROOT_STAGE)).toEqual(['b.md', 'a.md'])
    expect(paths(beside)).toEqual(['c.md'])
    expect(stages()).toHaveLength(2)
  })

  test('closing a stage last tab collapses it and promotes its sibling', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    const beside = splitOut('b.md', 'right')
    closeDocument(documentKey('v1', 'b.md'))
    expect(stages()).toEqual([ROOT_STAGE])
    // Focus falls back rather than pointing at a stage that is not there.
    expect(useDocumentTabs().focusedStage.value).toBe(ROOT_STAGE)
    expect(active()?.path).toBe('a.md')
    expect(rawShellSelection()).toEqual({ scopeItem: 'v1', path: 'a.md' })
    expect(paths(beside)).toEqual([])
  })

  test('a nested collapse promotes the whole sibling subtree', () => {
    for (const path of ['a.md', 'b.md', 'c.md']) openDocument({ scopeItem: 'v1', path })
    const beside = splitOut('b.md', 'right')
    const below = splitTo(documentKey('v1', 'c.md'), beside, 'bottom')
    closeDocument(documentKey('v1', 'a.md'))
    // The routed stage is the one that survives an empty; the split around it
    // is what collapses when its neighbours do.
    expect(stages()).toEqual([ROOT_STAGE, beside, below])
    closeDocument(documentKey('v1', 'b.md'))
    expect(stages()).toEqual([ROOT_STAGE, below])
  })

  test('moving the last document out of a stage collapses it too', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    splitOut('b.md', 'right')
    moveToStage(documentKey('v1', 'b.md'), ROOT_STAGE)
    expect(stages()).toEqual([ROOT_STAGE])
    expect(paths(ROOT_STAGE)).toEqual(['a.md', 'b.md'])
  })

  test('the routed stage outlives its last document', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    const beside = splitOut('b.md', 'right')
    closeDocument(documentKey('v1', 'a.md'))
    expect(stages()).toEqual([ROOT_STAGE, beside])
    expect(paths(ROOT_STAGE)).toEqual([])
    // Focus is still on a stage that has something to show.
    expect(rawShellSelection()).toEqual({ scopeItem: 'v1', path: 'b.md' })
  })

  test('closing the FOCUSED routed stage last document hands focus to a stage still showing one', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    const beside = splitOut('b.md', 'right')
    focusStage(ROOT_STAGE)
    closeDocument(documentKey('v1', 'a.md'))
    expect(stages()).toEqual([ROOT_STAGE, beside])
    expect(useDocumentTabs().focusedStage.value).toBe(beside)
    expect(rawShellSelection()).toEqual({ scopeItem: 'v1', path: 'b.md' })
  })

  test('pruning the focused routed stage last document keeps the selection on what is open', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v2', path: 'b.md' })
    const beside = splitOut('b.md', 'right', 'v2')
    focusStage(ROOT_STAGE)
    pruneDocuments(['v2'])
    expect(useDocumentTabs().focusedStage.value).toBe(beside)
    expect(rawShellSelection()).toEqual({ scopeItem: 'v2', path: 'b.md' })
  })

  test('moving into a stage that is not there changes nothing', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    moveToStage(documentKey('v1', 'a.md'), 'stage-99')
    expect(paths(ROOT_STAGE)).toEqual(['a.md'])
    expect(stages()).toEqual([ROOT_STAGE])
  })

  test('a key nobody opened can neither split nor be offered a split', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    expect(canSplitFrom(documentKey('v1', 'gone.md'), ROOT_STAGE)).toBe(false)
    expect(splitToStage(documentKey('v1', 'gone.md'), ROOT_STAGE, 'right')).toBe(false)
    expect(stages()).toEqual([ROOT_STAGE])
  })

  test('focusing a stage re-points the selection at that stage document', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v2', path: 'b.md' })
    const beside = splitOut('b.md', 'right', 'v2')
    focusStage(ROOT_STAGE)
    expect(rawShellSelection()).toEqual({ scopeItem: 'v1', path: 'a.md' })
    focusStage(beside)
    expect(rawShellSelection()).toEqual({ scopeItem: 'v2', path: 'b.md' })
  })

  test('focusing a stage that holds nothing changes nothing', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    focusStage('stage-99')
    expect(useDocumentTabs().focusedStage.value).toBe(ROOT_STAGE)
    expect(rawShellSelection()).toEqual({ scopeItem: 'v1', path: 'a.md' })
  })

  test('re-opening a document already in another stage leaves it there', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    const beside = splitOut('b.md', 'right')
    openDocument({ scopeItem: 'v1', path: 'b.md', label: 'b' })
    expect(paths(beside)).toEqual(['b.md'])
    expect(paths(ROOT_STAGE)).toEqual(['a.md'])
    expect(useDocumentTabs(beside).active.value?.label).toBe('b')
  })

  test('activating a tab in one stage does not disturb another active one', () => {
    for (const path of ['a.md', 'b.md', 'c.md']) openDocument({ scopeItem: 'v1', path })
    const beside = splitOut('c.md', 'right')
    activateDocument(documentKey('v1', 'a.md'))
    expect(useDocumentTabs(ROOT_STAGE).active.value?.path).toBe('a.md')
    expect(useDocumentTabs(beside).active.value?.path).toBe('c.md')
  })

  test('a divider drag moves one split, clamped to a usable share', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    splitOut('b.md', 'right')
    const divider = useStageLayout().value.dividers[0]!
    resizeSplit(divider.id, 0.7)
    expect(useStageLayout().value.stages[0]!.box.width).toBeCloseTo(70)
    resizeSplit(divider.id, 0)
    expect(useStageLayout().value.stages[0]!.box.width).toBeCloseTo(MIN_STAGE_RATIO * 100)
  })

  test('closing everything collapses the layout back to one stage', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v1', path: 'b.md' })
    splitOut('b.md', 'right')
    closeAllDocuments()
    expect(stages()).toEqual([ROOT_STAGE])
    expect(tabs()).toEqual([])
  })

  test('pruning a scope item takes its stage with it', () => {
    openDocument({ scopeItem: 'v1', path: 'a.md' })
    openDocument({ scopeItem: 'v2', path: 'b.md' })
    splitOut('b.md', 'right', 'v2')
    pruneDocuments(['v1'])
    expect(stages()).toEqual([ROOT_STAGE])
    expect(paths(ROOT_STAGE)).toEqual(['a.md'])
  })
})

describe('documentKey', () => {
  test('a scope item and an address cannot run together into one key', () => {
    // There IS a separator, so two different splits of the same characters are
    // two different keys — without one, `('ab','c')` and `('a','bc')` are the
    // same tab. It is written as the ESCAPE and asserted as the escape: a
    // literal control byte makes the source binary to git, which would hide the
    // very character under test from every reviewer.
    expect(documentKey('ab', 'c')).not.toBe(documentKey('a', 'bc'))
    expect(documentKey('v1', 'a.md')).toBe('v1\u0000a.md')
  })
})
