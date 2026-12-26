/**
 * `Contract.scaffold`: a starting document from a contract, with the frontmatter keys, sections
 * and blocks it asks for. The Rust crate's `scaffold.rs` writes the same text for the same YAML
 * contract.
 *
 * The walk reads the grammar through `slots.ts`, as validation does. A value is one of a few
 * candidates, each tried against its schema; when none passes, it is `TODO`, which validation
 * then reports. Rules are functions, so nothing here tries to satisfy them.
 */
import { toCamelKey } from './camel.js'
import type { CodeConfig, ListConfig, TableConfig } from './content.js'
import { contentLeaves, selectKey, type Slot, slotsOf } from './slots.js'
import {
  acceptsNoFrontmatter,
  repeatCount,
  starterText,
  starterValue,
  TODO,
} from './starter-value.js'
import type { ContractDef, LeafSpec, SectionSeq } from './types.js'
import { yamlLines } from './yaml-lines.js'

/** The deepest heading markdown has. */
const MAX_DEPTH = 6

/** The starting document for `def`, or `''` when it asks for nothing. */
export function scaffold(def: ContractDef): string {
  const blocks: string[] = []
  if (def.frontmatter !== undefined && !acceptsNoFrontmatter(def.frontmatter)) {
    const lines = yamlLines(starterValue(def.frontmatter))
    blocks.push(['---', ...lines, '---'].join('\n'))
  }
  if (def.body) writeLevel(def.body, 2, blocks)
  return blocks.length === 0 ? '' : `${blocks.join('\n\n')}\n`
}

/** Gives `TODO`, `TODO 2`, `TODO 3` and so on, one per call, without those that are `taken`. */
function placeholders(taken: (text: string) => boolean): () => string {
  let n = 0
  return () => {
    let text: string
    do {
      n += 1
      text = n === 1 ? TODO : `${TODO} ${n}`
    } while (taken(text))
    return text
  }
}

/** Writes one level's required sections, in declared order, with headings at `depth`. */
function writeLevel(seq: SectionSeq, depth: number, blocks: string[]): void {
  if (depth > MAX_DEPTH) return
  const heading = (name: string): string => `${'#'.repeat(depth)} ${escapeInline(name)}`
  // A gap's sections are undeclared, and no two at a level may share a camelCase key.
  const declared = new Set(slotsOf(seq.specs).flatMap((slot) => slot.names.map(toCamelKey)))
  const nextUnknown = placeholders((text) => declared.has(toCamelKey(text)))
  for (const spec of seq.specs) {
    if (spec.kind === 'gap') {
      for (let i = repeatCount(spec.min); i > 0; i--) blocks.push(heading(nextUnknown()))
      continue
    }
    for (const slot of slotsOf([spec])) {
      if (slot.optional) continue
      for (let i = Math.max(repeatCount(slot.min), 1); i > 0; i--) {
        blocks.push(heading(slot.names[0] ?? ''))
        writeSection(slot, depth, blocks)
      }
    }
  }
}

/**
 * Writes what goes under a slot's heading: its anchor, its content and its child sections. The
 * leaves bound by `^anchor` come before the labelled ones, so that something always stands
 * between two lists, which markdown would otherwise read as one.
 */
function writeSection(slot: Slot, depth: number, blocks: string[]): void {
  const opts = slot.opts
  if (!opts) return
  if (opts.anchor !== undefined) blocks.push(`^${opts.anchor}`)
  const leaves = opts.content === undefined ? [] : contentLeaves(opts.content)
  // A paragraph that reads as a leaf's label would be taken for it.
  const labels = new Set(leaves.map(([, leaf]) => leaf.label && selectKey(leaf.label, ':')))
  const paragraph = placeholders((text) => labels.has(selectKey(text, ':')))()
  for (const [key, leaf] of leaves) {
    if (leaf.label !== undefined) continue
    blocks.push(leaf.kind === 'paragraph' ? paragraph : leafBlock(leaf))
    if (key !== undefined) blocks.push(`^${key}`)
  }
  for (const [, leaf] of leaves) {
    if (leaf.label === undefined) continue
    const label = `${escapeLine(stripColon(leaf.label))}:`
    if (leaf.kind === 'paragraph') blocks.push(`${label} ${leafBlock(leaf)}`)
    else blocks.push(label, leafBlock(leaf))
  }
  if (opts.children) writeLevel(opts.children, depth + 1, blocks)
}

/** `label` as `selectKey` in `slots.ts` reads it, in its own case. */
function stripColon(label: string): string {
  const trimmed = label.trim()
  return (trimmed.endsWith(':') ? trimmed.slice(0, -1) : trimmed).trim()
}

/** The options a leaf's builder keeps on `LeafSpec.config`, for every kind of leaf. */
type LeafConfig = Partial<TableConfig & ListConfig & CodeConfig>

/** The smallest block of the leaf's kind. */
function leafBlock(leaf: LeafSpec): string {
  const cfg = (leaf.config ?? {}) as LeafConfig
  switch (leaf.kind) {
    case 'table':
      return tableBlock(cfg)
    case 'list':
      return listBlock(cfg)
    case 'code':
      return `\`\`\`${cfg.lang ?? ''}\n\`\`\``
    case 'paragraph':
      return TODO
  }
}

/** A table's header, and `minRows` rows of empty cells or, where a cell may not be empty, text. */
function tableBlock(cfg: LeafConfig): string {
  const columns = cfg.columns?.length ? cfg.columns : [TODO]
  const row = (cells: string[]): string => `| ${cells.join(' | ')} |`
  const cells = columns.map((col) => {
    const schema = cfg.cells && Object.hasOwn(cfg.cells, col) ? cfg.cells[col] : undefined
    return schema === undefined ? '' : escapeInline(starterText(schema, ['']))
  })
  return [
    row(columns.map(escapeInline)),
    row(columns.map(() => '---')),
    ...Array.from({ length: repeatCount(cfg.minRows) }, () => row(cells)),
  ].join('\n')
}

/** A list of `minItems` items, at least one. */
function listBlock(cfg: LeafConfig): string {
  const { everyItem } = cfg
  const text =
    everyItem === 'checkbox'
      ? `[ ] ${TODO}`
      : everyItem === undefined
        ? TODO
        : escapeLine(starterText(everyItem, [TODO]))
  const count = Math.max(repeatCount(cfg.minItems), 1)
  return Array.from({ length: count }, (_, i) => `${cfg.ordered ? `${i + 1}.` : '-'} ${text}`).join(
    '\n',
  )
}

/**
 * Plain text as markdown that reads back as the same text on one line: a character that could
 * start inline markup gets a backslash. A `_` between two letters or digits cannot.
 */
export function escapeInline(text: string): string {
  const chars = [...text.replace(/[\r\n]+/g, ' ')]
  const isWord = (c: string | undefined): boolean => c !== undefined && /^[A-Za-z0-9]$/.test(c)
  const isGap = (c: string | undefined): boolean => c === undefined || c === ' ' || c === '\t'
  return chars
    .map((c, i) => {
      const prev = chars[i - 1]
      const next = chars[i + 1]
      const escape =
        '\\`*[|~'.includes(c) ||
        ('<&'.includes(c) && !isGap(next)) ||
        (c === '#' && isGap(prev)) ||
        (c === '_' && !(isWord(prev) && isWord(next)))
      return escape ? `\\${c}` : c
    })
    .join('')
}

/** {@link escapeInline} for text that starts a line, where `1.`, `-` or `>` would start a block. */
export function escapeLine(text: string): string {
  return escapeInline(text)
    .replace(/^(?=>|([-+=])(?:\1|[ \t]|$))/, '\\')
    .replace(/^([0-9]+)(?=[.)](?:[ \t]|$))/, '$1\\')
}
