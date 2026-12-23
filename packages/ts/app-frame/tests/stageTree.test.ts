import { describe, expect, test } from 'vitest'
import {
  canSplitStage,
  clampRatio,
  dropEdgeAt,
  flattenLayout,
  hasStage,
  hintBox,
  layoutDepth,
  ratioFromDrag,
  removeStage,
  rootLayout,
  setSplitRatio,
  splitForEdge,
  splitStage,
  stageIds,
  MAX_STAGES,
  MAX_STAGE_DEPTH,
  MIN_STAGE_RATIO,
  ROOT_STAGE,
  type StageNode,
} from '../app/utils/stageTree'

/**
 * The layout tree, on its own: every reshaping rule the split stage has, with
 * no Vue and no reactive state in the way. `useDocumentTabs.test.ts` asserts
 * the same rules as the tab set sees them; these assert them as arithmetic.
 */

/** Split `target` with a deterministic pair of ids, for readable assertions. */
function split(
  node: StageNode,
  target: string,
  direction: 'row' | 'column',
  placement: 'before' | 'after',
  id: string,
): StageNode {
  return splitStage(node, target, direction, placement, id, `split-of-${id}`)
}

describe('a fresh layout', () => {
  test('is one stage, the routed one, at no depth', () => {
    const root = rootLayout()
    expect(root).toEqual({ kind: 'leaf', id: ROOT_STAGE })
    expect(stageIds(root)).toEqual([ROOT_STAGE])
    expect(layoutDepth(root)).toBe(0)
    expect(hasStage(root, ROOT_STAGE)).toBe(true)
    expect(hasStage(root, 'stage-9')).toBe(false)
  })
})

describe('splitting', () => {
  test('a row split puts the new stage on the side the placement names', () => {
    expect(stageIds(split(rootLayout(), ROOT_STAGE, 'row', 'after', 'a'))).toEqual([
      ROOT_STAGE,
      'a',
    ])
    expect(stageIds(split(rootLayout(), ROOT_STAGE, 'row', 'before', 'a'))).toEqual([
      'a',
      ROOT_STAGE,
    ])
  })

  test('a split starts even, and carries the direction and id it was given', () => {
    const root = split(rootLayout(), ROOT_STAGE, 'column', 'after', 'a')
    expect(root).toEqual({
      kind: 'split',
      id: 'split-of-a',
      direction: 'column',
      ratio: 0.5,
      children: [
        { kind: 'leaf', id: ROOT_STAGE },
        { kind: 'leaf', id: 'a' },
      ],
    })
  })

  test('splitting a stage that is not there changes nothing', () => {
    const root = rootLayout()
    expect(split(root, 'stage-9', 'row', 'after', 'a')).toBe(root)
  })

  test('a stage can be split again, in the other direction', () => {
    let root = split(rootLayout(), ROOT_STAGE, 'row', 'after', 'a')
    root = split(root, 'a', 'column', 'after', 'b')
    expect(stageIds(root)).toEqual([ROOT_STAGE, 'a', 'b'])
    expect(layoutDepth(root)).toBe(2)
  })
})

describe('the limits', () => {
  /** A chain: every split splits the stage the last one made. */
  function chain(count: number): StageNode {
    let root = rootLayout()
    let at = ROOT_STAGE
    for (let n = 1; n < count; n += 1) {
      root = split(root, at, 'row', 'after', `stage-${n}`)
      at = `stage-${n}`
    }
    return root
  }

  // The chain reaches both caps at once. Every non-root stage in it sits beside
  // the deepest stage's path, so emptying one lifts that stage a level: the
  // depth cap can only refuse it where the stage cap refuses it too.
  const deep = chain(MAX_STAGE_DEPTH + 1)

  test('the deepest stage cannot be split when nothing collapses', () => {
    expect(layoutDepth(deep)).toBe(MAX_STAGE_DEPTH)
    expect(canSplitStage(deep, `stage-${MAX_STAGE_DEPTH}`)).toBe(false)
    expect(canSplitStage(deep, `stage-${MAX_STAGE_DEPTH}`, ROOT_STAGE)).toBe(false)
    // ...and the guard is inside the operation, not only in front of it.
    expect(splitStage(deep, `stage-${MAX_STAGE_DEPTH}`, 'row', 'after', 'x', 'split-x')).toBe(deep)
  })

  test('the depth cap is measured after the vacated stage collapses', () => {
    // Emptying `stage-1` promotes the rest of the chain a level.
    expect(canSplitStage(deep, `stage-${MAX_STAGE_DEPTH}`, 'stage-1')).toBe(true)
  })

  test('the depth cap leaves a shallower stage splittable', () => {
    expect(canSplitStage(deep, ROOT_STAGE, 'stage-1')).toBe(true)
  })

  test('the stage cap refuses a split that would exceed it', () => {
    // A balanced tree reaches MAX_STAGES without reaching MAX_STAGE_DEPTH, so
    // this is the count refusing and not the depth.
    let root = split(rootLayout(), ROOT_STAGE, 'row', 'after', 'a')
    root = split(root, ROOT_STAGE, 'column', 'after', 'b')
    root = split(root, 'a', 'column', 'after', 'c')
    expect(stageIds(root)).toHaveLength(MAX_STAGES)
    expect(layoutDepth(root)).toBeLessThan(MAX_STAGE_DEPTH)
    expect(canSplitStage(root, 'c')).toBe(false)
  })

  test('a stage the gesture will empty does not count against the cap', () => {
    let root = split(rootLayout(), ROOT_STAGE, 'row', 'after', 'a')
    root = split(root, ROOT_STAGE, 'column', 'after', 'b')
    root = split(root, 'a', 'column', 'after', 'c')
    // Dragging `c`'s only document out collapses `c`, so the layout ends at
    // MAX_STAGES rather than passing it.
    expect(canSplitStage(root, 'b', 'c')).toBe(true)
    expect(canSplitStage(root, 'b', undefined)).toBe(false)
  })

  test('a stage the gesture will empty lifts the target before the depth cap is asked', () => {
    // row[root, row[a, row[b, c]]]: `b` sits at the depth cap. Dragging
    // `c`'s only document onto `b`'s edge collapses `c`, promoting `b` a level,
    // so the layout ends at MAX_STAGE_DEPTH and MAX_STAGES, not past either.
    let root = split(rootLayout(), ROOT_STAGE, 'row', 'after', 'a')
    root = split(root, 'a', 'row', 'after', 'b')
    root = split(root, 'b', 'row', 'after', 'c')
    expect(layoutDepth(root)).toBe(MAX_STAGE_DEPTH)
    expect(stageIds(root)).toHaveLength(MAX_STAGES)
    expect(canSplitStage(root, 'b', 'c')).toBe(true)
    const after = removeStage(splitStage(root, 'b', 'row', 'before', 'x', 'split-x', 'c'), 'c')
    expect(stageIds(after)).toEqual([ROOT_STAGE, 'a', 'x', 'b'])
    expect(layoutDepth(after)).toBe(MAX_STAGE_DEPTH)
  })

  test('emptying the ROOT stage buys nothing — it is the one that never goes', () => {
    let root = split(rootLayout(), ROOT_STAGE, 'row', 'after', 'a')
    root = split(root, ROOT_STAGE, 'column', 'after', 'b')
    root = split(root, 'a', 'column', 'after', 'c')
    expect(stageIds(root)).toHaveLength(MAX_STAGES)
    // `removeStage` refuses the root, so a drag that empties it frees no
    // stage; discounting it would put a fifth one on screen.
    expect(canSplitStage(root, 'b', ROOT_STAGE)).toBe(false)
    expect(splitStage(root, 'b', 'row', 'after', 'x', 'split-x', ROOT_STAGE)).toBe(root)
  })

  test('a stage cannot be split with its own only document', () => {
    // The new stage would take the document, the old one would empty and
    // collapse, and the layout would be exactly what it was.
    const root = split(rootLayout(), ROOT_STAGE, 'row', 'after', 'a')
    expect(canSplitStage(root, 'a', 'a')).toBe(false)
    expect(splitStage(root, 'a', 'row', 'after', 'x', 'split-x', 'a')).toBe(root)
    // With a second document behind it, the same split is allowed.
    expect(canSplitStage(root, 'a', undefined)).toBe(true)
  })
})

describe('removing a stage', () => {
  test('promotes the sibling into the parent place, so no split has one child', () => {
    const root = split(rootLayout(), ROOT_STAGE, 'row', 'after', 'a')
    expect(removeStage(root, 'a')).toEqual({ kind: 'leaf', id: ROOT_STAGE })
  })

  test('promotes a whole subtree, not just a leaf', () => {
    let root = split(rootLayout(), ROOT_STAGE, 'row', 'after', 'a')
    root = split(root, 'a', 'column', 'after', 'b')
    root = split(root, 'b', 'row', 'after', 'c')
    // `a`'s sibling is the split holding `b` and `c`; that whole split takes
    // its parent's place.
    const left = removeStage(root, 'a')
    expect(stageIds(left)).toEqual([ROOT_STAGE, 'b', 'c'])
    expect(layoutDepth(left)).toBe(2)
  })

  test('never removes the routed stage', () => {
    const root = split(rootLayout(), ROOT_STAGE, 'row', 'after', 'a')
    expect(removeStage(root, ROOT_STAGE)).toBe(root)
    expect(removeStage(rootLayout(), ROOT_STAGE)).toEqual({ kind: 'leaf', id: ROOT_STAGE })
  })

  test('a stage that is not there is a no-op', () => {
    const root = split(rootLayout(), ROOT_STAGE, 'row', 'after', 'a')
    expect(stageIds(removeStage(root, 'stage-9'))).toEqual([ROOT_STAGE, 'a'])
  })
})

describe('ratios', () => {
  test('a share is clamped to the band a stage stays usable in', () => {
    expect(clampRatio(0)).toBe(MIN_STAGE_RATIO)
    expect(clampRatio(1)).toBe(1 - MIN_STAGE_RATIO)
    expect(clampRatio(0.4)).toBe(0.4)
  })

  test('a divider drag converts pixel travel into a share of the axis', () => {
    expect(ratioFromDrag(0.5, 100, 400)).toBeCloseTo(0.75)
    expect(ratioFromDrag(0.5, -100, 400)).toBeCloseTo(0.25)
    // Past the band, and against a frame with no width to divide.
    expect(ratioFromDrag(0.5, 1000, 400)).toBe(1 - MIN_STAGE_RATIO)
    expect(ratioFromDrag(0.5, 100, 0)).toBe(0.5)
  })

  test('setting a ratio touches only the split it names', () => {
    let root = split(rootLayout(), ROOT_STAGE, 'row', 'after', 'a')
    root = split(root, 'a', 'column', 'after', 'b')
    const moved = setSplitRatio(root, 'split-of-b', 0.8)
    const { dividers } = flattenLayout(moved)
    expect(dividers.find((d) => d.id === 'split-of-b')?.ratio).toBeCloseTo(0.8)
    expect(dividers.find((d) => d.id === 'split-of-a')?.ratio).toBeCloseTo(0.5)
  })
})

describe('flattening', () => {
  test('one stage fills the frame and needs no divider', () => {
    expect(flattenLayout(rootLayout())).toEqual({
      stages: [{ id: ROOT_STAGE, box: { left: 0, top: 0, width: 100, height: 100 } }],
      dividers: [],
    })
  })

  test('a row split halves the width, and the seam sits between the halves', () => {
    const { stages, dividers } = flattenLayout(split(rootLayout(), ROOT_STAGE, 'row', 'after', 'a'))
    expect(stages).toEqual([
      { id: ROOT_STAGE, box: { left: 0, top: 0, width: 50, height: 100 } },
      { id: 'a', box: { left: 50, top: 0, width: 50, height: 100 } },
    ])
    expect(dividers[0]).toEqual({
      id: 'split-of-a',
      direction: 'row',
      box: { left: 50, top: 0, width: 0, height: 100 },
      extent: 100,
      ratio: 0.5,
    })
  })

  test('a nested split divides only the box its parent gave it', () => {
    let root = split(rootLayout(), ROOT_STAGE, 'column', 'after', 'a')
    root = split(root, 'a', 'column', 'after', 'b')
    const { stages, dividers } = flattenLayout(root)
    expect(stages).toEqual([
      { id: ROOT_STAGE, box: { left: 0, top: 0, width: 100, height: 50 } },
      { id: 'a', box: { left: 0, top: 50, width: 100, height: 25 } },
      { id: 'b', box: { left: 0, top: 75, width: 100, height: 25 } },
    ])
    // The inner divider's extent is its OWN split's height — half the frame's —
    // which is what turns a pointer drag into the right share.
    expect(dividers.find((d) => d.id === 'split-of-b')).toEqual({
      id: 'split-of-b',
      direction: 'column',
      box: { left: 0, top: 75, width: 100, height: 0 },
      extent: 50,
      ratio: 0.5,
    })
  })

  test('every stage and divider is accounted for, however deep', () => {
    let root = split(rootLayout(), ROOT_STAGE, 'row', 'after', 'a')
    root = split(root, 'a', 'column', 'after', 'b')
    root = split(root, ROOT_STAGE, 'column', 'after', 'c')
    const { stages, dividers } = flattenLayout(root)
    expect(stages.map((s) => s.id).sort()).toEqual([ROOT_STAGE, 'a', 'b', 'c'].sort())
    expect(dividers).toHaveLength(3)
  })
})

describe('reading a drop position', () => {
  const box = { left: 0, top: 0, width: 400, height: 200 }

  test('the middle is the middle', () => {
    expect(dropEdgeAt(box, 200, 100)).toBe('centre')
  })

  test('each edge band names its own side', () => {
    expect(dropEdgeAt(box, 10, 100)).toBe('left')
    expect(dropEdgeAt(box, 390, 100)).toBe('right')
    expect(dropEdgeAt(box, 200, 5)).toBe('top')
    expect(dropEdgeAt(box, 200, 195)).toBe('bottom')
  })

  test('a corner goes to the side it is nearest, not to a fifth answer', () => {
    // Fractions decide, not pixels: the box is twice as wide as it is tall.
    expect(dropEdgeAt(box, 10, 40)).toBe('left')
    expect(dropEdgeAt(box, 20, 8)).toBe('top')
  })

  test('the box origin is respected, not assumed to be zero', () => {
    const offset = { left: 1000, top: 500, width: 400, height: 200 }
    expect(dropEdgeAt(offset, 1010, 600)).toBe('left')
    expect(dropEdgeAt(offset, 1200, 600)).toBe('centre')
  })

  test('a stage with no area has no edges', () => {
    expect(dropEdgeAt({ left: 0, top: 0, width: 0, height: 0 }, 0, 0)).toBe('centre')
  })

  test('a position outside the stage reads as the side it is outside', () => {
    // A `dragover` can arrive with a position just past the box it was
    // registered on; the nearest side is the honest reading of it.
    expect(dropEdgeAt(box, -40, 100)).toBe('left')
    expect(dropEdgeAt(box, 440, 100)).toBe('right')
    expect(dropEdgeAt(box, 200, -20)).toBe('top')
    expect(dropEdgeAt(box, 200, 260)).toBe('bottom')
  })
})

describe('what an edge asks for', () => {
  test('left and right split as a row, top and bottom as a column', () => {
    expect(splitForEdge('left')).toEqual({ direction: 'row', placement: 'before' })
    expect(splitForEdge('right')).toEqual({ direction: 'row', placement: 'after' })
    expect(splitForEdge('top')).toEqual({ direction: 'column', placement: 'before' })
    expect(splitForEdge('bottom')).toEqual({ direction: 'column', placement: 'after' })
  })

  test('the middle asks for no split at all', () => {
    expect(splitForEdge('centre')).toBeNull()
  })

  test('the hint previews the half the new stage would take', () => {
    expect(hintBox('left')).toEqual({ left: 0, top: 0, width: 50, height: 100 })
    expect(hintBox('bottom')).toEqual({ left: 0, top: 50, width: 100, height: 50 })
    expect(hintBox('centre')).toEqual({ left: 0, top: 0, width: 100, height: 100 })
  })
})
