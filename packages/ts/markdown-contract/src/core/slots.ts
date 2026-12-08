/**
 * The slot resolver: which declared slot each section fills, and which block each leaf checks.
 * The structure plane, the content plane and the typed model all read the grammar through it,
 * so they agree on the same document. The Rust crate's `slots.rs` decides the same.
 *
 *   - {@link slotsOf}: a level's `section` and `oneOf` slots, in declared order. Gaps are left
 *     out, `optional(...)` is unwrapped, and each member of an `anyOrder` group is a slot of its
 *     own, all at the group's spec index.
 *   - {@link bindSlots}: each section at a level and the slot it matches. A section matches the
 *     first slot that names it. It fills that slot when the slot is repeatable, or when it is
 *     the first section to match the slot (by any of the slot's spellings). A later one is a
 *     duplicate, which the structure plane reports.
 *   - {@link leafBlock}: the block a leaf checks. A leaf with a `label` checks the block after the
 *     paragraph that starts with the label (see {@link labelRest}), or the rest of that
 *     paragraph when the answer is on the same line. Otherwise {@link pickBlock}: a named leaf
 *     (a `content` record entry) checks the block whose `^anchor` is the record key, and a
 *     single leaf checks the section's first block of a leaf kind, skipping quotes, HTML,
 *     thematic breaks and definitions.
 *   - {@link extraBlocks}: the blocks no leaf checks that `extraBlocks: "error"` reports. A
 *     label paragraph counts as checked by its leaf.
 *   - {@link readsAsNone}: whether a paragraph stands in for a `list` or `table` leaf's block
 *     under the leaf's `orNone`.
 */
import { isLeafBlock } from './projection.js'
import type {
  AnyOrderSpec,
  BlockNode,
  GapSpec,
  LeafBlockNode,
  LeafSpec,
  OneOfSpec,
  OptionalSpec,
  SectionNode,
  SectionOpts,
  SectionSpec,
  Spec,
} from './types.js'

/**
 * A declared `section` or `oneOf` slot, or a member of an `anyOrder` group, after `optional(...)`
 * is unwrapped.
 */
export interface Slot {
  /**
   * The index into the level's `specs` array, which includes gaps. The members of one `anyOrder`
   * group share the group's index.
   */
  specIdx: number
  /** The accepted heading spellings. */
  names: string[]
  optional: boolean
  /** The heading may appear more than once. All occurrences fill this one slot. */
  repeatable: boolean
  /** The fewest occurrences of a repeatable slot, if declared. */
  min?: number
  /** The most occurrences of a repeatable slot, if declared. */
  max?: number
  /** The section options (content, children, rules, anchor), if any. */
  opts?: SectionOpts | undefined
  /** The slot is a member of an `anyOrder` group. */
  grouped: boolean
  /** The `description` of the slot's `anyOrder` group, if any. */
  groupDescription?: string
}

/** A slot's hint: its own `description`, else its group's, else `levelHint`. */
export function slotHint(slot: Slot, levelHint: string | undefined): string | undefined {
  return slot.opts?.description ?? slot.groupDescription ?? levelHint
}

/** Unwraps `optional(spec)` to the spec inside it, and says whether it was optional. */
export function unwrapSpec(spec: Spec | AnyOrderSpec['members'][number]): {
  inner: SectionSpec | OneOfSpec | AnyOrderSpec | GapSpec
  optional: boolean
} {
  if (spec.kind === 'optional') {
    return { inner: unwrapSpec((spec as OptionalSpec).spec).inner, optional: true }
  }
  return { inner: spec as SectionSpec | OneOfSpec | AnyOrderSpec | GapSpec, optional: false }
}

/** Builds a slot from a `section` or `oneOf`: names, whether optional, and repeat bounds. */
function makeSlot(
  specIdx: number,
  names: string[],
  optional: boolean,
  opts: SectionOpts | undefined,
): Slot {
  return {
    specIdx,
    names,
    optional: optional || opts?.optional === true,
    repeatable: opts?.repeatable === true,
    ...(opts?.min !== undefined ? { min: opts.min } : {}),
    ...(opts?.max !== undefined ? { max: opts.max } : {}),
    opts,
    grouped: false,
  }
}

/**
 * The `section` and `oneOf` slots of `specs`, and the members of each `anyOrder` group, in order.
 * Gaps are left out. An `optional(...)` around a group makes every member optional.
 */
export function slotsOf(specs: readonly Spec[]): Slot[] {
  const slots: Slot[] = []
  specs.forEach((spec, specIdx) => {
    const { inner, optional } = unwrapSpec(spec)
    if (inner.kind === 'section') {
      const s = inner as SectionSpec
      slots.push(makeSlot(specIdx, s.names, optional, s.opts))
    } else if (inner.kind === 'oneOf') {
      const o = inner as OneOfSpec
      slots.push(makeSlot(specIdx, o.names, optional, o.opts))
    } else if (inner.kind === 'anyOrder') {
      const group = inner as AnyOrderSpec
      for (const member of group.members) {
        const m = unwrapSpec(member)
        const s = m.inner as SectionSpec
        slots.push({
          ...makeSlot(specIdx, s.names, optional || m.optional, s.opts),
          grouped: true,
          ...(group.description !== undefined ? { groupDescription: group.description } : {}),
        })
      }
    }
  })
  return slots
}

/** The index into `slots` of the first slot whose names include `name`, or `null`. */
export function slotIndexFor(slots: readonly Slot[], name: string): number | null {
  const i = slots.findIndex((s) => s.names.includes(name))
  return i === -1 ? null : i
}

/** A section at one level and the slot it matches. */
export interface SlotBinding {
  node: SectionNode
  /** The index into `slots`, or `null` when the section matches no declared slot. */
  slotIdx: number | null
  /**
   * The section fills its slot: the slot is repeatable, or this is the first section to match
   * it. False for an undeclared section and for a duplicate of a filled slot.
   */
  fills: boolean
}

/** Binds each section in `nodes` to its slot, in document order, as the module header says. */
export function bindSlots(nodes: readonly SectionNode[], slots: readonly Slot[]): SlotBinding[] {
  const filled = new Set<number>()
  return nodes.map((node) => {
    const slotIdx = slotIndexFor(slots, node.name)
    if (slotIdx === null) return { node, slotIdx, fills: false }
    const fills = slots[slotIdx]!.repeatable || !filled.has(slotIdx)
    filled.add(slotIdx)
    return { node, slotIdx, fills }
  })
}

/** True for a single `LeafSpec`, false for a `Record<string, LeafSpec>`. */
export function isLeafSpec(c: LeafSpec | Record<string, LeafSpec>): c is LeafSpec {
  return typeof (c as LeafSpec).kind === 'string'
}

/**
 * The block with `anchor` when it is set, or `null` if none has it; otherwise the section's
 * first block of a leaf kind, or `null` when it has none. Only blocks of a leaf kind carry an
 * anchor.
 */
export function pickBlock(node: SectionNode, anchor: string | undefined): LeafBlockNode | null {
  const leafBlocks = node.blocks.filter(isLeafBlock)
  if (anchor !== undefined) return leafBlocks.find((b) => b.anchor === anchor) ?? null
  return leafBlocks[0] ?? null
}

/** A paragraph `BlockNode`. */
type ParagraphBlock = Extract<BlockNode, { kind: 'paragraph' }>

/** The block a leaf checks, as {@link leafBlock} finds it. */
export interface LeafBlock {
  /** The block the leaf checks, or `null` when there is none. */
  block: LeafBlockNode | null
  /**
   * For a leaf with a `label`: the paragraph that starts with the label, or `null` when the
   * section has none. Absent for a leaf without a label.
   */
  labelParagraph?: ParagraphBlock | null
}

/** A leaf's `label` option, if it has one. */
export function leafLabel(leaf: LeafSpec): string | undefined {
  const label = (leaf.config as { label?: unknown } | undefined)?.label
  return typeof label === 'string' ? label : undefined
}

/**
 * The block a leaf checks. `key` is a named leaf's record key, `undefined` for a single leaf.
 *
 * A leaf with a `label` checks, after the section's first paragraph that starts with the label
 * ({@link labelRest}), the next block of a leaf kind, skipping the same blocks a single leaf
 * skips. When the paragraph goes on after the label and its `:` (`Searches: None.`), the leaf
 * checks the rest instead: a paragraph of its own at the label paragraph's position, the same
 * object on every call. Any other leaf checks {@link pickBlock}`(node, key)`.
 */
export function leafBlock(node: SectionNode, key: string | undefined, leaf: LeafSpec): LeafBlock {
  const label = leafLabel(leaf)
  if (label === undefined) return { block: pickBlock(node, key) }
  const labelKey = selectKey(label, ':')
  for (const [i, b] of node.blocks.entries()) {
    if (b.kind !== 'paragraph') continue
    const rest = labelRest(b.text, labelKey)
    if (rest === null) continue
    if (rest !== '') return { block: inlineAnswer(b, rest), labelParagraph: b }
    return { block: node.blocks.slice(i + 1).find(isLeafBlock) ?? null, labelParagraph: b }
  }
  return { block: null, labelParagraph: null }
}

/**
 * What follows a label in paragraph text. `key` is the label as {@link selectKey} reads it with
 * `:`, and the text is read the same way. Returns `''` when the text is only the label
 * (`Sources read` or `Sources read:`), the rest after the label's `:`, trimmed, when the text goes
 * on (`Searches: None.` gives `None.`), and `null` when the text does not start with the label.
 * An empty key matches nothing.
 */
export function labelRest(text: string, key: string): string | null {
  if (key === '') return null
  const start = text.trimStart()
  const lower = start.toLowerCase()
  if (!lower.startsWith(key)) return null
  if (stripSuffix(lower, ':') === key) return ''
  // Only `:` lower-cases to `:`, so the colons of `start` and `lower` pair up in order.
  for (
    let i = start.indexOf(':'), j = lower.indexOf(':');
    i !== -1 && j !== -1;
    i = start.indexOf(':', i + 1), j = lower.indexOf(':', j + 1)
  ) {
    if (stripSuffix(lower.slice(0, j), ':') === key) return start.slice(i + 1).trim()
  }
  return null
}

/**
 * Text as a label (`suffix` `:`) or an `orNone` word (`suffix` `.`) compares it: trimmed, one
 * trailing `suffix` removed, trimmed again, lower case. The Rust crate's `select_key` reads text
 * the same way.
 */
export function selectKey(text: string, suffix: ':' | '.'): string {
  return stripSuffix(text, suffix).toLowerCase()
}

/** `text` trimmed, without one trailing `suffix`, and trimmed again. */
function stripSuffix(text: string, suffix: string): string {
  const trimmed = text.trim()
  return (trimmed.endsWith(suffix) ? trimmed.slice(0, -suffix.length) : trimmed).trim()
}

/** Each label paragraph's inline answers, by text, so a leaf gets the same block on every call. */
const inlineAnswers = new WeakMap<ParagraphBlock, Map<string, ParagraphBlock>>()

/** The paragraph that holds `rest`, the answer on a label paragraph's own line. */
function inlineAnswer(labelParagraph: ParagraphBlock, rest: string): ParagraphBlock {
  let byText = inlineAnswers.get(labelParagraph)
  if (!byText) {
    byText = new Map()
    inlineAnswers.set(labelParagraph, byText)
  }
  let block = byText.get(rest)
  if (!block) {
    block = { kind: 'paragraph', text: rest, pos: labelParagraph.pos, inlineSpans: () => [] }
    byText.set(rest, block)
  }
  return block
}

/** Each leaf of `content` with its record key, `undefined` for a single leaf. */
export function contentLeaves(
  content: LeafSpec | Record<string, LeafSpec>,
): [string | undefined, LeafSpec][] {
  return isLeafSpec(content) ? [[undefined, content]] : Object.entries(content)
}

/**
 * The blocks of a section that no leaf of `content` checks and that {@link countsAsExtraBlock}
 * accepts, in document order. A label paragraph is checked by its leaf. With no `content`, no
 * block is checked, so every block counts.
 */
export function extraBlocks(
  node: SectionNode,
  content: LeafSpec | Record<string, LeafSpec> | undefined,
): BlockNode[] {
  const checked = new Set<BlockNode>()
  if (content !== undefined) {
    for (const [key, leaf] of contentLeaves(content)) {
      const { block, labelParagraph } = leafBlock(node, key, leaf)
      if (block) checked.add(block)
      if (labelParagraph) checked.add(labelParagraph)
    }
  }
  return node.blocks.filter((b) => !checked.has(b) && countsAsExtraBlock(b))
}

/**
 * Whether a block that no leaf checks is reported under `extraBlocks: "error"`. Content a reader
 * sees counts. HTML (most often a comment), a thematic break and link or footnote definitions do
 * not: they are markup around the content, and footnotes gather in the document's last section.
 */
export function countsAsExtraBlock(block: BlockNode): boolean {
  switch (block.kind) {
    case 'table':
    case 'list':
    case 'code':
    case 'paragraph':
    case 'quote':
      return true
    case 'html':
    case 'thematicBreak':
    case 'definition':
    case 'footnoteDefinition':
      return false
  }
}

/**
 * True when `block` is a paragraph that says there is nothing, and `leaf` is a `list` or `table`
 * leaf whose `orNone` accepts it: the paragraph's text, trimmed and without one trailing `.`,
 * equals one of the `orNone` words read the same way, ignoring case. `orNone: true` is
 * `["None"]`. The comparison is plain text, so the Rust crate decides the same.
 */
export function readsAsNone(block: BlockNode, leaf: LeafSpec): boolean {
  if (block.kind !== 'paragraph' || (leaf.kind !== 'list' && leaf.kind !== 'table')) return false
  const orNone = (leaf.config as { orNone?: true | string[] } | undefined)?.orNone
  if (orNone === undefined) return false
  const words = orNone === true ? ['None'] : orNone
  const text = selectKey(block.text, '.')
  return words.some((w) => selectKey(w, '.') === text)
}
