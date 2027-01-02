/**
 * Runs the markdown-blocks conformance suite's cases against this package.
 *
 * `packages/conformance/markdown-blocks/` holds the family's suite, one file
 * per section, and this package is its reference implementation.
 * `conformance-write.ts` calls {@link run} to write each case's `expect`, and
 * `conformance.test.ts` calls it to check them, so the two cannot drift.
 *
 * The suite spells values in snake_case (`content_start`, `content_column`)
 * and its offsets are UTF-8 bytes, as the Rust crate reports them. This
 * package reports UTF-16 indices, so the runner converts a line's `start` and
 * `end`. `content_start` counts ASCII characters only, so it needs no
 * conversion.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { classifyLines, lines } from '../src/index.ts'
import type { BlockRules, ClassifyOptions, Container, LineInfo, LineKind } from '../src/index.ts'

export const SUITE_DIR = join(import.meta.dirname, '../../../conformance/markdown-blocks')

/**
 * The section files, by section name: `conformance/markdown-blocks/commonmark.json`,
 * `conformance/markdown-blocks/classify.json` and `conformance/markdown-blocks/lines.json`.
 */
export const SECTION_FILES = {
  commonmark: 'commonmark.json',
  classify: 'classify.json',
  lines: 'lines.json',
} as const

export type SectionName = keyof typeof SECTION_FILES

/** The input keys each section takes. */
export const INPUT_KEYS: Record<SectionName, string[]> = {
  commonmark: ['source', 'tables', 'frontmatter'],
  classify: ['source', 'rules', 'tables', 'frontmatter'],
  lines: ['source', 'rules', 'tables', 'frontmatter', 'skip'],
}

export const CASE_KEYS = ['name', 'input', 'expect', 'error', 'platforms', 'skip']

export interface SuiteCase {
  name: string
  input: Record<string, unknown>
  expect?: unknown
  error?: { kind: string }
  platforms?: string[]
  skip?: Record<string, string>
}

export interface SuiteFile {
  family: string
  reference: string
  referenceVersion: string
  sections: Record<string, { description: string; cases: SuiteCase[] }>
}

/** Every section file in the suite directory, by file name. */
export function readSuiteFiles(): Map<string, SuiteFile> {
  const files = new Map<string, SuiteFile>()
  for (const name of readdirSync(SUITE_DIR)
    .filter((n) => n.endsWith('.json'))
    .sort()) {
    files.set(name, JSON.parse(readFileSync(join(SUITE_DIR, name), 'utf8')) as SuiteFile)
  }
  return files
}

/** Whether `input` has exactly the keys `section` knows; the unknown ones otherwise. */
export function unknownInputKeys(section: SectionName, input: Record<string, unknown>): string[] {
  return Object.keys(input).filter((k) => !INPUT_KEYS[section].includes(k))
}

function options(input: Record<string, unknown>): ClassifyOptions {
  const out: { rules?: BlockRules; tables?: boolean; frontmatter?: boolean } = {}
  if (input['rules'] !== undefined) out.rules = input['rules'] as BlockRules
  if (input['tables'] !== undefined) out.tables = input['tables'] as boolean
  if (input['frontmatter'] !== undefined) out.frontmatter = input['frontmatter'] as boolean
  return out
}

function container(c: Container): Record<string, unknown> {
  return c.kind === 'block-quote'
    ? { kind: c.kind, line: c.line }
    : {
        kind: c.kind,
        line: c.line,
        marker: c.marker,
        start: c.start,
        content_column: c.contentColumn,
      }
}

function lineInfo(info: LineInfo): Record<string, unknown> {
  return {
    kind: info.kind,
    containers: info.containers.map(container),
    content_start: info.contentStart,
    lazy: info.lazy,
  }
}

/** The UTF-8 byte offset of the UTF-16 index `index` in `s`. */
export function byteOffset(s: string, index: number): number {
  return Buffer.byteLength(s.slice(0, index), 'utf8')
}

/** What this package gives for a case of `section`: the JSON its `expect` holds. */
export function run(section: SectionName, input: Record<string, unknown>): { expect: unknown } {
  const source = input['source'] as string
  switch (section) {
    case 'commonmark':
    case 'classify':
      return { expect: classifyLines(source, options(input)).map(lineInfo) }
    case 'lines': {
      const skip = (input['skip'] ?? []) as LineKind[]
      return {
        expect: [...lines(source, { ...options(input), skip })].map((l) => ({
          index: l.index,
          kind: l.info.kind,
          text: l.text,
          start: byteOffset(source, l.start),
          end: byteOffset(source, l.end),
        })),
      }
    }
  }
}
