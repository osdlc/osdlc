/**
 * Text check builders: `requires` and `forbids` for one section, and `textRule` for the whole
 * document. Each checks whether a literal or a regex appears in its scope, or does not, the right
 * number of times. They build ordinary `rule` and `docRule` values. The YAML `requires:` and
 * `forbids:` keys compile to these builders, so both forms give the same findings.
 *
 * The matching itself is in `text-match.ts`. The builders choose the text to match:
 *
 *   - `requires(specs)` and `forbids(specs)` return a section `Rule`. The text is every block
 *     (prose, list items, table cells, code, quotes) of the section and its subsections, but
 *     no footnote definition, placed on its source line, so a `forbids` hit reports the real line (and no
 *     column, since the rebuilt line's columns are not source columns). The `scopeKey` is the
 *     section's lowerCamelCase key. A `requires` miss or a count problem is placed on the
 *     section heading.
 *   - `textRule({ requires?, forbids? })` returns a `DocRule` over the whole document. Its text
 *     is built the same way from `tree.root`, footnote definitions included, so a `forbids` hit
 *     reports the real line. The `scopeKey` is `"doc"`. A `requires` miss has no position.
 *
 * The text includes the paragraphs, list items, table cells, code blocks, block quotes and, for
 * `textRule` only, footnote definitions in `SectionNode.blocks`, each paragraph of a quote or
 * footnote on its own line. Footnote definitions are usually written at the end of the document,
 * which puts them in its last section, so a section's rule leaves them out. It does not include
 * nested list items, heading text, HTML (such as a comment), thematic breaks or link reference
 * definitions. A `forbids` aimed at one of those finds nothing. "Whole
 * document" means every section's blocks, including those under the H1.
 *
 * A `requires` entry whose bounds mean absence (`max: 0`, or `max < min`) is an error when the
 * contract is built. Use `forbids` for that. A `forbids` entry with a negative `max` is an error
 * too. The check (`countBoundProblem` in `text-match.ts`, which the YAML compiler also uses) runs
 * when `requires(...)`, `forbids(...)` or `textRule(...)` is called, not when a document is
 * validated.
 */
import { toCamelKey } from './camel.js'
import { ContractBuildError } from './grammar.js'
import type { LineShift } from './projection.js'
import { codeTextLine, lineShiftsOf } from './projection.js'
import type { TextKind, TextMatchResult, TextMatchSpec } from './text-match.js'
import { buildTextFindings, countBoundProblem, matchText } from './text-match.js'
import type { BlockNode, Ctx, Doc, DocRule, DocTree, Finding, Rule, SectionNode } from './types.js'

/**
 * One text check entry, the same `TextMatchSpec` the matcher uses. Exactly one of `pattern` (a
 * literal substring) or `regex` (a regex source) gives the text to find. `normalize` and
 * `ignoreCase` change how it matches. `min` and `max` bound the count. `id` names the entry.
 * `note` and `level` shape the finding.
 */
export type { TextMatchSpec } from './text-match.js'

/**
 * The options for `textRule(...)`: `requires` and `forbids` lists of independent checks over the
 * whole document. The YAML `requires:` and `forbids:` keys on the body compile to this.
 */
export interface TextRuleSpec {
  requires?: TextMatchSpec[]
  forbids?: TextMatchSpec[]
}

// ── Count bounds that can never be met ─────────────────────────────

/**
 * Throws a `ContractBuildError` for the first entry whose count bound `countBoundProblem`
 * refuses: a `requires` whose bound means absence (`max: 0`, or a `max` below the entry's
 * minimum), or a `forbids` with a negative `max`. It throws when the contract is built.
 */
function assertCountBounds(kind: TextKind, specs: TextMatchSpec[]): void {
  for (const spec of specs) {
    const problem = countBoundProblem(kind, spec)
    if (problem) throw new ContractBuildError(problem.id, problem.message)
  }
}

// ── Building the scope text, line by line ────────────────────────────────────────────

/**
 * Collects text at 1-based source lines and renders one string with the same line breaks as the
 * source, so match positions fall on real source lines. A piece of text may span several lines
 * (a wrapped paragraph). Each of its lines goes on the next source line. Two pieces on one line
 * are joined by a space.
 *
 * Some prose has fewer line breaks than its source, such as a paragraph with a hard break. The
 * rendered text keeps it as it is, and `sourceLine` gives the real line of a match in it.
 */
class LineBuffer {
  private lines: string[] = []
  /**
   * For each line that shifted prose is on, that prose and what is placed after it, from left to
   * right.
   */
  private pieces: Piece[][] = []

  /** Adds `text` at source line `line`, with the line shifts of the prose it is, if any. */
  place(line: number, text: string, shifts?: LineShift[]): void {
    if (text === '') return
    const parts = text.split('\n')
    let at = 0
    for (let i = 0; i < parts.length; i++) {
      const idx = line - 1 + i
      const part = parts[i]!
      if (idx >= 0) {
        while (this.lines.length <= idx) this.lines.push('')
        const existing = this.lines[idx]!
        const start = existing === '' ? 0 : existing.length + 1
        if (shifts || this.pieces[idx]) {
          ;(this.pieces[idx] ??= []).push({ start, line: i, at, shifts })
        }
        this.lines[idx] = existing === '' ? part : `${existing} ${part}`
      }
      at += part.length + 1
    }
  }

  /** The source line of the text at a 1-based line and column of the rendered text. */
  sourceLine(line: number, col: number): number {
    const piece = this.pieces[line - 1]?.filter((p) => p.start < col).pop()
    if (!piece?.shifts) return line
    const at = piece.at + (col - 1 - piece.start)
    const shift = lastShiftAt(piece.shifts, at)
    return shift === undefined ? line : piece.line + shift.shift
  }

  render(): string {
    return this.lines.join('\n')
  }
}

/** One line of a text in a `LineBuffer`. */
interface Piece {
  /** The 0-based column in the buffer's line that it starts at. */
  start: number
  /** Which line of the text it is, from 0, and the index in the text where it starts. */
  line: number
  at: number
  shifts: LineShift[] | undefined
}

/** The last of `shifts`, which are in ascending order, that starts at or before `at`. */
function lastShiftAt(shifts: LineShift[], at: number): LineShift | undefined {
  let low = 0
  let high = shifts.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (shifts[mid]!.at <= at) low = mid + 1
    else high = mid
  }
  return shifts[low - 1]
}

/**
 * Places one block's text on its source lines. A footnote definition is placed only when
 * `footnotes` is set, which only a document-wide rule does (see the module doc).
 */
function placeBlock(buf: LineBuffer, block: BlockNode, footnotes: boolean): void {
  switch (block.kind) {
    case 'paragraph':
      buf.place(block.pos.line, block.text, lineShiftsOf(block))
      break
    case 'list':
      for (const item of block.items) buf.place(item.pos.line, item.text, lineShiftsOf(item))
      break
    case 'code':
      buf.place(codeTextLine(block), block.value)
      break
    case 'table':
      buf.place(block.pos.line, block.columns.join(' '))
      block.rows.forEach((row, i) => {
        buf.place(block.rowPos(i).line, row.join(' '))
      })
      break
    case 'quote':
      for (const part of block.paragraphs) buf.place(part.line, part.text, lineShiftsOf(part))
      break
    case 'footnoteDefinition':
      if (footnotes)
        for (const part of block.paragraphs) buf.place(part.line, part.text, lineShiftsOf(part))
      break
    case 'html':
    case 'thematicBreak':
    case 'definition':
      break
  }
}

/**
 * The text of every block (prose, list items, table cells, code, quotes, and footnote definitions
 * when `footnotes` is set) in this section and its subsections, each on its source line. It reads
 * the `SectionNode`, not the `SectionView`, because the node has each block's position, so a
 * `forbids` hit reports the real line.
 */
function sectionScope(node: SectionNode, footnotes = false): LineBuffer {
  const buf = new LineBuffer()
  const walk = (n: SectionNode): void => {
    for (const block of n.blocks) placeBlock(buf, block, footnotes)
    for (const child of n.sections) walk(child)
  }
  walk(node)
  return buf
}

/**
 * Matches `spec` against `text`, which `buf` rendered, and keeps only each hit's source line. The
 * buffer places each block's flattened text from column 1, without list markers, table pipes,
 * indentation or inline markup, so a column in it is not a source column.
 */
function matchScopeText(buf: LineBuffer, text: string, spec: TextMatchSpec): TextMatchResult {
  const match = matchText(text, spec)
  if ((spec.max ?? 0) > 0) return match // a count problem is on the heading, not on a hit
  const positions = match.positions.map((p) => ({ line: buf.sourceLine(p.line, p.col ?? 1) }))
  return { ...match, positions }
}

/** The text of the whole document, footnote definitions included, each block on its source line. */
function docScope(tree: DocTree): LineBuffer {
  return sectionScope(tree.root, true)
}

// ── The builders ───────────────────────────────────────────────────────────────────────

/**
 * A section rule that requires each listed phrase in the section and its subsections. Put it in
 * a section's `rules: [...]`. It is the code form of a section's YAML `requires:`. Each entry
 * gives a `text/requires` finding on the section heading when its phrase is missing, or
 * `text/count` when a `min` or `max` is not met. An entry with `max: 0` or `max < min` throws when
 * built. Use {@link forbids} for that.
 *
 * @param specs The phrases, each with its own options.
 * @throws {ContractBuildError} When an entry's bound expresses absence (`max: 0`, or `max` below `min`).
 */
export function requires(specs: TextMatchSpec[]): Rule {
  assertCountBounds('requires', specs)
  return {
    __brand: 'Rule',
    id: 'text/requires',
    run(node: SectionNode, ctx: Ctx): Finding[] {
      const scopeKey = toCamelKey(node.name)
      const text = sectionScope(node).render()
      const out: Finding[] = []
      for (const spec of specs) {
        out.push(
          ...buildTextFindings({
            kind: 'requires',
            spec,
            match: matchText(text, spec),
            scopeKey,
            scope: node.name,
            scopePos: node.pos,
            ctx,
          }),
        )
      }
      return out
    },
  }
}

/**
 * A section rule that forbids each listed phrase in the section and its subsections. Put it in a
 * section's `rules: [...]`. It is the code form of a section's YAML `forbids:`. Each entry gives
 * a `text/forbids` finding on the line of every hit, or `text/count` on the heading when there
 * are more than a positive `max`. An entry with a negative `max` throws when built.
 *
 * @throws {ContractBuildError} When an entry's `max` is negative.
 */
export function forbids(specs: TextMatchSpec[]): Rule {
  assertCountBounds('forbids', specs)
  return {
    __brand: 'Rule',
    id: 'text/forbids',
    run(node: SectionNode, ctx: Ctx): Finding[] {
      const scopeKey = toCamelKey(node.name)
      const buf = sectionScope(node)
      const text = buf.render()
      const out: Finding[] = []
      for (const spec of specs) {
        out.push(
          ...buildTextFindings({
            kind: 'forbids',
            spec,
            match: matchScopeText(buf, text, spec),
            scopeKey,
            scope: node.name,
            scopePos: node.pos,
            ctx,
          }),
        )
      }
      return out
    },
  }
}

/**
 * A document rule with required and forbidden phrase checks over the whole document. Put it in a
 * contract's `rules: [...]`. It is the code form of the YAML `requires:` and `forbids:` on the
 * body. Each `requires` entry gives a `text/requires` with no position when its phrase is
 * missing. Each `forbids` entry gives a `text/forbids` on the line of every hit. The entries
 * have the same limits as in {@link requires} and {@link forbids}.
 *
 * @param spec The `requires` and `forbids` lists.
 * @throws {ContractBuildError} When a `requires` entry's bound expresses absence (`max: 0`, or `max` below `min`), or a `forbids` entry's `max` is negative.
 */
export function textRule(spec: TextRuleSpec): DocRule {
  const requiresSpecs = spec.requires ?? []
  const forbidsSpecs = spec.forbids ?? []
  assertCountBounds('requires', requiresSpecs)
  assertCountBounds('forbids', forbidsSpecs)
  return {
    __brand: 'DocRule',
    id: 'text/doc',
    run(doc: Doc, ctx: Ctx, tree: DocTree): Finding[] {
      const buf = docScope(tree)
      const text = buf.render()
      const out: Finding[] = []
      for (const s of requiresSpecs) {
        out.push(
          ...buildTextFindings({
            kind: 'requires',
            spec: s,
            match: matchText(text, s),
            scopeKey: 'doc',
            ctx,
          }),
        )
      }
      for (const s of forbidsSpecs) {
        out.push(
          ...buildTextFindings({
            kind: 'forbids',
            spec: s,
            match: matchScopeText(buf, text, s),
            scopeKey: 'doc',
            ctx,
          }),
        )
      }
      return out
    },
  }
}
