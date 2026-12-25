/**
 * The centre stage's layout: a binary tree of splits whose leaves are stages.
 *
 * Every leaf is one tabbed stage of documents; every interior node
 * is a horizontal or vertical division of the space its parent gave it. A leaf
 * can be split again in either direction, so the shapes here are the ones any
 * editor with a split view offers — two side by side, three in an L, four in a
 * grid.
 *
 * Pure and free of Vue: every function takes a tree and returns a new one, so
 * the reshaping rules are testable on their own (`tests/stageTree.test.ts`) and
 * `useDocumentTabs.ts` is left holding only the reactive state.
 *
 * # Invariants
 *
 * - A split has exactly two children. A split with one child never exists: a
 *   leaf that loses its last tab is removed and its sibling takes its parent's
 *   place ({@link removeStage}).
 * - The root leaf ({@link ROOT_STAGE}) is permanent. It is the ROUTED stage —
 *   what `<NuxtPage>` draws into — so a deep link and a reload have somewhere
 *   to land no matter how the rest of the tree has been rearranged.
 * - `ratio` is the FIRST child's share of the axis, in `(0, 1)`, clamped to
 *   {@link MIN_STAGE_RATIO} either side so a drag can never reduce a stage to
 *   nothing.
 */

/**
 * A stage's identity: the leaf that holds it. Opaque, minted by the caller.
 *
 * @experimental
 */
export type StageId = string

/**
 * The routed stage, and the tree's floor. Always present, never removed.
 *
 * Named rather than positional: once a leaf can be split in either direction
 * the routed stage is no longer "the first one", it is whichever leaf carries
 * this id.
 *
 * @experimental
 */
export const ROOT_STAGE: StageId = 'stage-0'

/**
 * How a split divides its space: `row` puts its children side by side, `column`
 * stacks them. The CSS flex-direction words, because that is what the layout
 * they describe is.
 *
 * @experimental
 */
export type SplitDirection = 'row' | 'column'

/**
 * One tabbed stage. `id` is the {@link StageId} its documents name.
 *
 * @experimental
 */
export interface StageLeaf {
  kind: 'leaf'
  id: StageId
}

/**
 * A division of space between exactly two children.
 *
 * `…Node`, not `StageSplit`, because `StageSplit.vue` is a component and both
 * names are auto-imported repo-wide: one word would mean the interface in a
 * script block and the component in a template.
 *
 * @experimental
 */
export interface StageSplitNode {
  kind: 'split'
  /** Identity for the divider between the children; opaque, minted on split. */
  id: string
  direction: SplitDirection
  children: [StageNode, StageNode]
  /** The first child's share of the axis. See {@link MIN_STAGE_RATIO}. */
  ratio: number
}

/**
 * A layout, or any part of one: a single stage, or a split of two nodes.
 *
 * @experimental
 */
export type StageNode = StageLeaf | StageSplitNode

/**
 * How deep the splits may nest — the number of splits between the root and the
 * deepest stage. A lone stage is depth 0, so 3 allows a stage to be split, its
 * half split, and that quarter split again.
 *
 * @experimental
 */
export const MAX_STAGE_DEPTH = 3

/**
 * How many stages may be open at once.
 *
 * Below what {@link MAX_STAGE_DEPTH} alone would allow (8), and it is the
 * binding limit for most shapes. Four is where a 1440px stage stops being able
 * to show a document and starts showing a column of wrapped words.
 *
 * @experimental
 */
export const MAX_STAGES = 4

/**
 * The least share of an axis a stage may be dragged down to.
 *
 * @experimental
 */
export const MIN_STAGE_RATIO = 0.15

/** An even division: the share a fresh split starts at. */
const EVEN_RATIO = 0.5

/**
 * The tree a window starts with: one stage, the routed one.
 *
 * @experimental
 */
export function rootLayout(): StageNode {
  return { kind: 'leaf', id: ROOT_STAGE }
}

/**
 * Every stage in the tree, in the order the layout draws them.
 *
 * @experimental
 */
export function stageIds(node: StageNode): StageId[] {
  if (node.kind === 'leaf') return [node.id]
  return [...stageIds(node.children[0]), ...stageIds(node.children[1])]
}

/**
 * Whether a stage is in the tree at all.
 *
 * @experimental
 */
export function hasStage(node: StageNode, id: StageId): boolean {
  return stageIds(node).includes(id)
}

/**
 * How many splits separate the deepest stage from the root.
 *
 * @experimental
 */
export function layoutDepth(node: StageNode): number {
  if (node.kind === 'leaf') return 0
  return 1 + Math.max(layoutDepth(node.children[0]), layoutDepth(node.children[1]))
}

/** The number of splits between the root and `id`, or `-1` if it is not there. */
function depthOfStage(node: StageNode, id: StageId): number {
  if (node.kind === 'leaf') return node.id === id ? 0 : -1
  for (const child of node.children) {
    const found = depthOfStage(child, id)
    if (found !== -1) return found + 1
  }
  return -1
}

/**
 * Whether `target` may be split right now.
 *
 * `vacating` is the stage the dragged document is leaving when that document
 * is its LAST one: such a stage collapses as part of the same gesture, so the
 * count and depth that matter are the ones the layout ends at, not the ones it
 * passes through. Without it, dragging the only tab of the fourth stage
 * anywhere would be refused for exceeding a limit the result does not exceed.
 * The collapse can also promote `target` a level, when the vacated stage sits
 * beside its path.
 *
 * The root stage is the exception, and it has to be named here rather than
 * left to the caller: it is the one stage {@link removeStage} will not remove,
 * so emptying it frees nothing and the discount would buy a stage the cap
 * never agreed to.
 *
 * Splitting a stage with its own only document is refused outright: the new
 * stage would take the document, the old one would empty and collapse, and the
 * layout would be exactly what it was.
 *
 * @experimental
 */
export function canSplitStage(node: StageNode, target: StageId, vacating?: StageId): boolean {
  if (!hasStage(node, target)) return false
  if (vacating === target) return false
  const collapses = vacating !== undefined && vacating !== ROOT_STAGE
  const ending = collapses ? removeStage(node, vacating) : node
  if (depthOfStage(ending, target) + 1 > MAX_STAGE_DEPTH) return false
  return stageIds(node).length + 1 - (collapses ? 1 : 0) <= MAX_STAGES
}

/**
 * Where a new stage goes relative to the one being split.
 *
 * @experimental
 */
export type SplitPlacement = 'before' | 'after'

/**
 * Split `target` in two, putting a new leaf `id` on one side of it.
 *
 * Returns the tree unchanged when {@link canSplitStage} refuses — callers that
 * need to tell the two apart ask first; the guard is repeated here so a tree
 * can never be reshaped past its limits by a caller that forgot.
 *
 * @experimental
 */
export function splitStage(
  node: StageNode,
  target: StageId,
  direction: SplitDirection,
  placement: SplitPlacement,
  id: StageId,
  splitId: string,
  vacating?: StageId,
): StageNode {
  if (!canSplitStage(node, target, vacating)) return node
  return replaceStage(node, target, (leaf) => {
    const fresh: StageLeaf = { kind: 'leaf', id }
    return {
      kind: 'split',
      id: splitId,
      direction,
      children: placement === 'before' ? [fresh, leaf] : [leaf, fresh],
      ratio: EVEN_RATIO,
    }
  })
}

/** Rebuild the tree with `target`'s leaf replaced by whatever `make` returns. */
function replaceStage(
  node: StageNode,
  target: StageId,
  make: (leaf: StageLeaf) => StageNode,
): StageNode {
  if (node.kind === 'leaf') return node.id === target ? make(node) : node
  return {
    ...node,
    children: [
      replaceStage(node.children[0], target, make),
      replaceStage(node.children[1], target, make),
    ],
  }
}

/**
 * Remove a stage, promoting its sibling into its parent's place.
 *
 * The root stage is never removed — it is the routed stage — so asking is a
 * no-op rather than an error, which is what a caller closing the last tab
 * anywhere wants.
 *
 * @experimental
 */
export function removeStage(node: StageNode, id: StageId): StageNode {
  if (id === ROOT_STAGE) return node
  if (node.kind === 'leaf') return node
  const [first, second] = node.children
  if (first.kind === 'leaf' && first.id === id) return second
  if (second.kind === 'leaf' && second.id === id) return first
  return { ...node, children: [removeStage(first, id), removeStage(second, id)] }
}

/**
 * Clamp a divider's share to the band a stage stays usable in.
 *
 * @experimental
 */
export function clampRatio(ratio: number): number {
  return Math.min(1 - MIN_STAGE_RATIO, Math.max(MIN_STAGE_RATIO, ratio))
}

/**
 * Move one divider. A split id nobody drew is a no-op.
 *
 * @experimental
 */
export function setSplitRatio(node: StageNode, splitId: string, ratio: number): StageNode {
  if (node.kind === 'leaf') return node
  if (node.id === splitId) return { ...node, ratio: clampRatio(ratio) }
  return {
    ...node,
    children: [
      setSplitRatio(node.children[0], splitId, ratio),
      setSplitRatio(node.children[1], splitId, ratio),
    ],
  }
}

/**
 * An origin and an extent. Percentages of the frame throughout
 * {@link StageLayout}; pixels where the caller hands in a DOM rect
 * ({@link dropEdgeAt}), which is the same arithmetic either way.
 *
 * @experimental
 */
export interface StageBox {
  left: number
  top: number
  width: number
  height: number
}

/**
 * One stage and the share of the frame it occupies.
 *
 * @experimental
 */
export interface StagePlacement {
  id: StageId
  box: StageBox
}

/**
 * One divider, on the seam between the two halves of a split.
 *
 * @experimental
 */
export interface DividerPlacement {
  id: string
  direction: SplitDirection
  /** The seam itself: the split's cross-axis extent, and none along the axis. */
  box: StageBox
  /**
   * The split's own size along the axis it divides, as a percentage of the
   * frame — what turns a drag in pixels back into a share. It is not
   * recoverable from {@link box}, which is flat along that axis by
   * construction.
   */
  extent: number
  /** The share the drag starts from. */
  ratio: number
}

/**
 * Where each stage and each divider goes, as {@link flattenLayout} works it out
 * from the tree.
 *
 * @experimental
 */
export interface StageLayout {
  stages: StagePlacement[]
  dividers: DividerPlacement[]
}

const WHOLE: StageBox = { left: 0, top: 0, width: 100, height: 100 }

/**
 * Flatten the tree into absolute boxes.
 *
 * A flat list rather than nested components because a stage must keep its
 * component instance when the tree reshapes around it: the routed stage holds
 * the live `<NuxtPage>`, and re-parenting it — which is what a recursive
 * renderer does on every split — would remount the page and throw away its
 * scroll position and any state it holds. Rendered from this list, a split
 * changes one stage's `style` and mounts nothing.
 *
 * Dividers are returned centred on the seam, with zero extent across it; the
 * renderer gives them their grab width. Halving a real thickness into the
 * boxes here would make the percentages depend on the frame's pixel size,
 * which this function does not know and should not need.
 *
 * @experimental
 */
export function flattenLayout(node: StageNode, box: StageBox = WHOLE): StageLayout {
  if (node.kind === 'leaf') return { stages: [{ id: node.id, box }], dividers: [] }

  const share = clampRatio(node.ratio)
  const row = node.direction === 'row'
  const firstBox: StageBox = row
    ? { ...box, width: box.width * share }
    : { ...box, height: box.height * share }
  const secondBox: StageBox = row
    ? { ...box, left: box.left + box.width * share, width: box.width * (1 - share) }
    : { ...box, top: box.top + box.height * share, height: box.height * (1 - share) }
  const seam: StageBox = row
    ? { ...box, left: secondBox.left, width: 0 }
    : { ...box, top: secondBox.top, height: 0 }

  const first = flattenLayout(node.children[0], firstBox)
  const second = flattenLayout(node.children[1], secondBox)
  return {
    stages: [...first.stages, ...second.stages],
    dividers: [
      {
        id: node.id,
        direction: node.direction,
        box: seam,
        extent: row ? box.width : box.height,
        ratio: share,
      },
      ...first.dividers,
      ...second.dividers,
    ],
  }
}

/**
 * Where a divider drag lands, as the first child's new share.
 *
 * `travel` and `extent` are in the same units — pixels off the axis the split
 * divides, and the frame's own size along it.
 *
 * @experimental
 */
export function ratioFromDrag(startRatio: number, travel: number, extent: number): number {
  if (extent <= 0) return startRatio
  return clampRatio(startRatio + travel / extent)
}

/**
 * The part of a stage a drop landed on: one of its four edges, or its middle.
 *
 * An edge splits the stage in that direction; the middle moves the document
 * into it.
 *
 * @experimental
 */
export type DropEdge = 'left' | 'right' | 'top' | 'bottom' | 'centre'

/** How much of each side of a stage counts as its edge, as a fraction. */
const EDGE_BAND = 0.25

/**
 * Read a pointer position inside a stage as a {@link DropEdge}.
 *
 * Whichever axis the pointer is nearest an edge on wins, so the corners go to
 * the side they are closest to rather than to a fifth answer. A stage with no
 * area has no edges — it is the middle, which is the safe reading.
 *
 * @experimental
 */
export function dropEdgeAt(box: StageBox, x: number, y: number): DropEdge {
  if (box.width <= 0 || box.height <= 0) return 'centre'
  const fx = (x - box.left) / box.width
  const fy = (y - box.top) / box.height
  const dx = Math.min(fx, 1 - fx)
  const dy = Math.min(fy, 1 - fy)
  if (dx >= EDGE_BAND && dy >= EDGE_BAND) return 'centre'
  if (dx <= dy) return fx < 0.5 ? 'left' : 'right'
  return fy < 0.5 ? 'top' : 'bottom'
}

/**
 * The split an edge drop asks for. `centre` asks for none.
 *
 * @experimental
 */
export function splitForEdge(
  edge: DropEdge,
): { direction: SplitDirection; placement: SplitPlacement } | null {
  switch (edge) {
    case 'left':
      return { direction: 'row', placement: 'before' }
    case 'right':
      return { direction: 'row', placement: 'after' }
    case 'top':
      return { direction: 'column', placement: 'before' }
    case 'bottom':
      return { direction: 'column', placement: 'after' }
    case 'centre':
      return null
  }
}

/**
 * The box a drop hint paints to preview what an edge drop would do.
 *
 * @experimental
 */
export function hintBox(edge: DropEdge): StageBox {
  switch (edge) {
    case 'left':
      return { left: 0, top: 0, width: 50, height: 100 }
    case 'right':
      return { left: 50, top: 0, width: 50, height: 100 }
    case 'top':
      return { left: 0, top: 0, width: 100, height: 50 }
    case 'bottom':
      return { left: 0, top: 50, width: 100, height: 50 }
    case 'centre':
      return WHOLE
  }
}
