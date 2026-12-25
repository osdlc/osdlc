/**
 * Runs the markdown-contract conformance suite's cases against this package.
 *
 * `packages/conformance/markdown-contract/suite.json` is the family's suite,
 * and this package is its reference implementation. `conformance-write.ts`
 * calls {@link run} to write each case's `expect`, and `conformance.test.ts`
 * calls it to check them, so the two cannot drift. `harness.ts` also reads the
 * suite's `validate` section for the documents and expected findings of the
 * fixtures it shares.
 *
 * `validate` checks findings, and `scaffold` the document a contract gives and
 * its findings. The other sections check the read helpers over
 * the parse tree, the views over findings and the link-fragment selection.
 * A `range` in the `select_*` sections is a pair of UTF-8 byte offsets into
 * the body, as the Rust crate reports them; this package reports UTF-16
 * string indices, so the runner converts.
 *
 * The package is imported by name, so the generator, which runs under plain
 * `node`, loads the built `dist/`. The tests alias the name to `src/`.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  atxHeading,
  blockById,
  blocksOfKind,
  codeBlockLines,
  countByLevel,
  filterFindings,
  findSection,
  findingLocation,
  formatFinding,
  hasErrors,
  parse,
  rawTableRow,
  rawTableRows,
  sectionForLine,
  sectionSpans,
  sectionsAt,
  selectFragmentRange,
  selectHeadingPathRange,
  tableRowLines,
} from '@osdlc/markdown-contract'
import type { BlockNode, BodyRange, Finding, SectionNode } from '@osdlc/markdown-contract'
import { loadContract } from '@osdlc/markdown-contract/declarative'

/** The suite file, by its path in the repository. */
export const SUITE_PATH = join(
  import.meta.dirname,
  '../../../conformance/markdown-contract/suite.json',
)

/**
 * One finding as the suite spells it. `line`, `section` and `hint` are left out when the finding
 * has none.
 */
export interface SuiteFinding {
  id: string
  level: Finding['level']
  line?: number
  section?: string
  hint?: string
}

export interface Case {
  name: string
  input: Record<string, unknown>
  expect: Record<string, unknown>
  platforms?: string[]
  skip?: Record<string, string>
}

export interface Suite {
  family: string
  reference: string
  referenceVersion: string
  sections: Record<string, { description: string; cases: Case[] }>
}

export function readSuite(): Suite {
  return JSON.parse(readFileSync(SUITE_PATH, 'utf8')) as Suite
}

/** The keys a case may set. */
export const CASE_KEYS = ['name', 'input', 'expect', 'platforms', 'skip']

/** The type of an input value: checked before a case runs. */
type InputType = 'string' | 'number' | 'boolean' | 'strings' | 'finding' | 'findings' | 'pad'

/** One section's input keys: each with its type, and whether a case may leave it out. */
type InputSpec = Record<string, { type: InputType; optional?: true }>

/** Every section this implementation runs, with the keys its `input` may hold. */
export const INPUTS: Record<string, InputSpec> = {
  validate: { contract: { type: 'string' }, source: { type: 'string' } },
  scaffold: { contract: { type: 'string' } },
  find_section: {
    source: { type: 'string' },
    names: { type: 'strings' },
    depth: { type: 'number', optional: true },
    ignoreCase: { type: 'boolean', optional: true },
  },
  sections_at: { source: { type: 'string' }, depth: { type: 'number' } },
  section_for_line: {
    source: { type: 'string' },
    line: { type: 'number' },
    depth: { type: 'number', optional: true },
  },
  section_spans: { source: { type: 'string' }, depth: { type: 'number', optional: true } },
  blocks_of_kind: {
    source: { type: 'string' },
    kind: { type: 'string' },
    section: { type: 'string', optional: true },
    recursive: { type: 'boolean', optional: true },
  },
  block_by_id: { source: { type: 'string' }, id: { type: 'string' } },
  code_block_lines: { source: { type: 'string' } },
  table_row_lines: { source: { type: 'string' } },
  raw_table_rows: { source: { type: 'string' }, pad: { type: 'pad', optional: true } },
  format_finding: { finding: { type: 'finding' }, root: { type: 'string', optional: true } },
  filter_findings: {
    findings: { type: 'findings' },
    area: { type: 'string', optional: true },
    ids: { type: 'strings', optional: true },
  },
  count_findings: { findings: { type: 'findings' } },
  atx_heading: { line: { type: 'string' } },
  select_fragment: { body: { type: 'string' }, fragment: { type: 'string', optional: true } },
  select_heading_path: { body: { type: 'string' }, path: { type: 'strings' } },
}

/** The path every `validate` case validates with. */
const PATH = 'fixture.md'

const LEVELS = ['error', 'warn', 'report']

function isFinding(v: unknown, keys: string[]): boolean {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const f = v as Record<string, unknown>
  return (
    Object.keys(f).every((k) => keys.includes(k)) &&
    typeof f['id'] === 'string' &&
    LEVELS.includes(f['level'] as string) &&
    (f['line'] === undefined || Number.isInteger(f['line']))
  )
}

const IS: Record<InputType, (v: unknown) => boolean> = {
  string: (v) => typeof v === 'string',
  number: (v) => Number.isInteger(v) && (v as number) >= 0,
  boolean: (v) => typeof v === 'boolean',
  strings: (v) => Array.isArray(v) && v.every((s) => typeof s === 'string'),
  // A finding to format: `path` and `message` are strings, `line` is optional.
  finding: (v) =>
    isFinding(v, ['id', 'level', 'path', 'message', 'line']) &&
    typeof (v as Finding).path === 'string' &&
    typeof (v as Finding).message === 'string',
  findings: (v) => Array.isArray(v) && v.every((f) => isFinding(f, ['id', 'level'])),
  pad: (v) => v === 'header' || (Number.isInteger(v) && (v as number) >= 0),
}

/**
 * Throws unless `section` is one this implementation runs and `raw` holds
 * only keys that section's `input` may hold, each of its type, and every key
 * it must hold.
 */
export function checkInput(section: string, raw: Record<string, unknown>): void {
  const spec = INPUTS[section]
  if (spec === undefined) {
    throw new Error(`the suite has a section this implementation does not know: ${section}`)
  }
  const unknown = Object.keys(raw).filter((k) => !(k in spec))
  if (unknown.length > 0) throw new Error(`${section}: unknown input keys ${unknown.join(', ')}`)
  for (const [key, { type, optional }] of Object.entries(spec)) {
    if (raw[key] === undefined) {
      if (!optional) throw new Error(`${section}: input.${key} is missing`)
    } else if (!IS[type](raw[key])) {
      throw new Error(`${section}: input.${key} is not a ${type}`)
    }
  }
}

/** One finding as the `validate` section spells it. */
function spellFinding(f: Finding): SuiteFinding {
  return {
    id: f.id,
    level: f.level,
    ...(f.pos === undefined ? {} : { line: f.pos.line }),
    ...(f.section === undefined ? {} : { section: f.section }),
    ...(f.hint === undefined ? {} : { hint: f.hint }),
  }
}

/** A section as the navigation sections spell it, or `null`. */
function spellSection(s: SectionNode | undefined): Record<string, unknown> | null {
  return s === undefined ? null : { name: s.name, line: s.pos.line }
}

/** A block as the navigation sections spell it, or `null`. */
function spellBlock(b: BlockNode | undefined): Record<string, unknown> | null {
  return b === undefined ? null : { kind: b.kind, line: b.pos.line }
}

const utf8 = new TextEncoder()

/** A selection's text and its range in UTF-8 bytes, or both `null`. */
function spellSelection(body: string, range: BodyRange | undefined): Record<string, unknown> {
  if (range === undefined) return { text: null, range: null }
  const bytes = (i: number): number => utf8.encode(body.slice(0, i)).length
  return {
    text: body.slice(range.start, range.end).replaceAll('\r\n', '\n'),
    range: [bytes(range.start), bytes(range.end)],
  }
}

/** The finding a `filter_findings` or `count_findings` input names. */
function bareFinding(f: { id: string; level: Finding['level'] }): Finding {
  return { id: f.id, level: f.level, path: '', message: '' }
}

const sorted = (lines: Set<number>): number[] => [...lines].sort((a, b) => a - b)

/** What each section gives for an input that `checkInput` has passed. */
const RUNNERS: Record<string, (input: Record<string, any>) => Record<string, unknown>> = {
  validate: (i) => {
    const { findings } = loadContract(i['contract']).validate(i['source'], { path: PATH })
    return { findings: findings.map(spellFinding) }
  },
  scaffold: (i) => {
    const contract = loadContract(i['contract'])
    const source = contract.scaffold()
    const { findings } = contract.validate(source, { path: PATH })
    return { source, findings: findings.map(spellFinding) }
  },
  find_section: (i) => ({
    section: spellSection(
      findSection(parse(i['source']).root, i['names'], { depth: i['depth'], ci: i['ignoreCase'] }),
    ),
  }),
  sections_at: (i) => ({
    sections: sectionsAt(parse(i['source']).root, i['depth']).map(spellSection),
  }),
  section_for_line: (i) => ({
    section: spellSection(
      sectionForLine(parse(i['source']).root, i['line'], { depth: i['depth'] }),
    ),
  }),
  section_spans: (i) => {
    const tree = parse(i['source'])
    const spans = sectionSpans(tree.root, tree.source.split('\n').length, { depth: i['depth'] })
    return { spans: spans.map((s) => ({ name: s.section.name, start: s.start, end: s.end })) }
  },
  blocks_of_kind: (i) => {
    const { root } = parse(i['source'])
    const section = i['section'] === undefined ? root : findSection(root, i['section'])
    if (section === undefined) throw new Error(`no section ${i['section']}`)
    const blocks = blocksOfKind(section, i['kind'], { recursive: i['recursive'] })
    return { blocks: blocks.map(spellBlock) }
  },
  block_by_id: (i) => ({ block: spellBlock(blockById(parse(i['source']).root, i['id'])) }),
  code_block_lines: (i) => ({ lines: sorted(codeBlockLines(parse(i['source']))) }),
  table_row_lines: (i) => ({ lines: sorted(tableRowLines(parse(i['source']).root)) }),
  raw_table_rows: (i) => {
    const tree = parse(i['source'])
    const tables = blocksOfKind(tree.root, 'table', { recursive: true }).map((table) => ({
      ...rawTableRows(table, tree.source, { pad: i['pad'] }),
      rawRows: table.rows.map((_, row) => rawTableRow(table, tree.source, row)),
    }))
    return { tables }
  },
  format_finding: (i) => {
    const { line, ...rest } = i['finding']
    const f: Finding = { ...rest, ...(line === undefined ? {} : { pos: { line } }) }
    return {
      full: formatFinding(f),
      line: formatFinding(f, { style: 'line' }),
      location: findingLocation(f, { root: i['root'] }),
      locationWithPath: findingLocation(f, { root: i['root'], withPath: true }),
    }
  },
  filter_findings: (i) => ({
    ids: filterFindings(i['findings'].map(bareFinding), { area: i['area'], ids: i['ids'] }).map(
      (f) => f.id,
    ),
  }),
  count_findings: (i) => {
    const findings = i['findings'].map(bareFinding)
    return { hasErrors: hasErrors(findings), ...countByLevel(findings) }
  },
  atx_heading: (i) => ({ heading: atxHeading(i['line']) ?? null }),
  select_fragment: (i) => spellSelection(i['body'], selectFragmentRange(i['body'], i['fragment'])),
  select_heading_path: (i) =>
    spellSelection(i['body'], selectHeadingPathRange(i['body'], i['path'])),
}

/** The `expect` a case's input gives. */
export function run(
  section: string,
  raw: Record<string, unknown>,
): { expect: Record<string, unknown> } {
  checkInput(section, raw)
  return { expect: RUNNERS[section]!(raw) }
}
