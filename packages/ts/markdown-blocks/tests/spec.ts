/**
 * Reads the examples of the CommonMark spec copied into the family's suite,
 * `packages/conformance/markdown-blocks/upstream/commonmark-spec/spec.txt`.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const SPEC_PATH = join(
  import.meta.dirname,
  '../../../conformance/markdown-blocks/upstream/commonmark-spec/spec.txt',
)

/** The sections whose examples are about block structure. */
export const BLOCK_SECTIONS = [
  'Tabs',
  'Precedence',
  'Thematic breaks',
  'ATX headings',
  'Setext headings',
  'Indented code blocks',
  'Fenced code blocks',
  'HTML blocks',
  'Link reference definitions',
  'Paragraphs',
  'Blank lines',
  'Block quotes',
  'List items',
  'Lists',
]

export interface SpecExample {
  /** The example's number in the spec. */
  number: number
  /** The `##` section it is in. */
  section: string
  markdown: string
}

const FENCE = '`'.repeat(32)

/** Every example of the spec, with `→` turned back into a tab. */
export function specExamples(): SpecExample[] {
  const lines = readFileSync(SPEC_PATH, 'utf8').split('\n')
  const examples: SpecExample[] = []
  let section = ''
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (line.startsWith('## ')) section = line.slice(3).trim()
    if (line !== `${FENCE} example`) continue
    const markdown: string[] = []
    i++
    while (lines[i] !== '.') markdown.push(lines[i++]!)
    while (lines[i] !== FENCE) i++
    examples.push({
      number: examples.length + 1,
      section,
      markdown: markdown
        .map((l) => `${l}\n`)
        .join('')
        .replaceAll('→', '\t'),
    })
  }
  return examples
}
