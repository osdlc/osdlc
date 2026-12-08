/**
 * The slot resolver: which declared slot each section fills, and which block each leaf reads.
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
 *   - {@link bindLeaves}: each leaf of a section's `content` and the block it reads, once per
 *     section, for every plane. A leaf with a `label` reads the block after the paragraph that
 *     starts with the label, or the rest of that paragraph when the answer is on the same line.
 *     Otherwise {@link pickBlock}: a named leaf (a `content` record entry) reads the block whose
 *     `^anchor` is the record key, and a single leaf reads the section's first block of a leaf
 *     kind, skipping the kinds no leaf can name (`OtherBlockKind`). The binding also says
 *     whether the block is a paragraph that the leaf's `orNone` accepts.
 *   - {@link extraBlocks}: the blocks no leaf reads that `extraBlocks: "error"` reports. A
 *     label paragraph counts as read by its leaf.
 */
import { isLeafBlock } from './block-kinds.js'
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

/** One content leaf of a section and the block it reads, as {@link bindLeaves} finds it. */
export interface LeafBinding {
  /** The leaf's record key, or `undefined` for a single leaf. */
  key: string | undefined
  leaf: LeafSpec
  /**
   * The block the leaf reads, or `null` when there is none. An answer on the label paragraph's
   * own line is a paragraph of its own, at the label paragraph's position, and not one of the
   * section's blocks.
   */
  block: LeafBlockNode | null
  /**
   * The paragraph that starts with the leaf's label, or `null` when the leaf has no label or the
   * section has no such paragraph.
   */
  labelParagraph: ParagraphBlock | null
  /** `block` is a paragraph that the leaf's `orNone` accepts in place of its list or table. */
  none: boolean
}

/** The leaves of a section's `content`, each with the block it reads. */
export interface SectionLeaves {
  /** Each leaf, in declared order. */
  leaves: LeafBinding[]
  /** The blocks the leaves read, an answer on a label line included, and their label paragraphs. */
  read: ReadonlySet<BlockNode>
}

/**
 * Binds each leaf of `content` to the block it reads in `node`, as the module header says. With
 * no `content` there are no leaves and no block is read.
 *
 * A leaf with a `label` finds the section's first paragraph that starts with the label
 * ({@link labelRest}). When the paragraph goes on after the label's `:` and the leaf takes a
 * paragraph there (a paragraph leaf, or a `list` or `table` leaf whose `orNone` accepts the
 * rest), the leaf reads the rest: a paragraph of its own at the label paragraph's position.
 * Otherwise it reads the next block of a leaf kind after the label paragraph, skipping the
 * kinds a single leaf skips. The label paragraph of another leaf in `content` ends that search
 * with no block, so a part left empty does not read the next part's label.
 */
export function bindLeaves(
  node: SectionNode,
  content: LeafSpec | Record<string, LeafSpec> | undefined,
): SectionLeaves {
  const entries = content === undefined ? [] : contentLeaves(content)
  const labelKeys = entries.map(([, leaf]) =>
    leaf.label === undefined ? undefined : selectKey(leaf.label, ':'),
  )
  const read = new Set<BlockNode>()
  const leaves = entries.map(([key, leaf], i): LeafBinding => {
    const labelKey = labelKeys[i]
    const otherKeys = labelKeys.filter((k, j): k is string => j !== i && k !== undefined)
    const { block, labelParagraph } =
      labelKey === undefined
        ? { block: pickBlock(node, key), labelParagraph: null }
        : labelledBlock(node, leaf, labelKey, otherKeys)
    if (block) read.add(block)
    if (labelParagraph) read.add(labelParagraph)
    return { key, leaf, block, labelParagraph, none: block !== null && readsAsNone(block, leaf) }
  })
  return { leaves, read }
}

/**
 * The block a leaf with a label reads, and its label paragraph, as {@link bindLeaves} says.
 * `labelKey` is the leaf's label and `otherKeys` the other leaves' labels, read by
 * {@link selectKey}.
 */
function labelledBlock(
  node: SectionNode,
  leaf: LeafSpec,
  labelKey: string,
  otherKeys: string[],
): { block: LeafBlockNode | null; labelParagraph: ParagraphBlock | null } {
  const isOtherLabel = (b: BlockNode): boolean =>
    b.kind === 'paragraph' && otherKeys.some((k) => labelRest(b.text, k) !== null)
  for (const [i, b] of node.blocks.entries()) {
    if (b.kind !== 'paragraph') continue
    const rest = labelRest(b.text, labelKey)
    if (rest === null) continue
    if (rest !== '') {
      const answer: ParagraphBlock = {
        kind: 'paragraph',
        text: rest,
        pos: b.pos,
        inlineSpans: () => [],
      }
      if (leaf.kind === 'paragraph' || readsAsNone(answer, leaf)) {
        return { block: answer, labelParagraph: b }
      }
    }
    for (const n of node.blocks.slice(i + 1)) {
      if (isOtherLabel(n)) break
      if (isLeafBlock(n)) return { block: n, labelParagraph: b }
    }
    return { block: null, labelParagraph: b }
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

/** Each leaf of `content` with its record key, `undefined` for a single leaf. */
export function contentLeaves(
  content: LeafSpec | Record<string, LeafSpec>,
): [string | undefined, LeafSpec][] {
  return isLeafSpec(content) ? [[undefined, content]] : Object.entries(content)
}

/**
 * The blocks of a section that none of `leaves` reads and that {@link countsAsExtraBlock}
 * accepts, in document order.
 */
export function extraBlocks(node: SectionNode, leaves: SectionLeaves): BlockNode[] {
  return node.blocks.filter((b) => !leaves.read.has(b) && countsAsExtraBlock(b))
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
function readsAsNone(block: BlockNode, leaf: LeafSpec): boolean {
  if (block.kind !== 'paragraph' || (leaf.kind !== 'list' && leaf.kind !== 'table')) return false
  const orNone = leaf.orNone
  if (orNone === undefined) return false
  const words = orNone === true ? ['None'] : orNone
  const text = selectKey(block.text, '.')
  return words.some((w) => selectKey(w, '.') === text)
}
