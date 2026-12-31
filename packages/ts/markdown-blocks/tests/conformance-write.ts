/**
 * Writes the markdown-blocks conformance suite.
 *
 *   pnpm --filter @osdlc/markdown-blocks conformance:write
 *
 * `commonmark.json` is transcribed whole from the CommonMark spec copied in
 * `upstream/commonmark-spec/`: one case for each example of a block-structure
 * section, named by its number, with the example as its input. The inputs of
 * `classify.json` and `lines.json` are written by hand. This rewrites every
 * case's `expect` from what this package, the family's reference, gives, and
 * stamps `referenceVersion`.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { SECTION_FILES, SUITE_DIR, readSuiteFiles, run } from './conformance.ts'
import type { SectionName, SuiteCase, SuiteFile } from './conformance.ts'
import { BLOCK_SECTIONS, specExamples, specVersion } from './spec.ts'

const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')) as {
  version: string
}

const files = readSuiteFiles()

/** The spec examples as they are now, whose skips, platforms and hand-written values are kept. */
const written = new Map(
  files.get(SECTION_FILES.commonmark)?.sections.commonmark?.cases.map((c) => [c.name, c]),
)

const commonmark: SuiteFile = {
  family: 'markdown-blocks',
  reference: 'ts',
  referenceVersion: pkg.version,
  sections: {
    commonmark: {
      description: `Each example of the CommonMark ${specVersion()} spec's block-structure sections (Tabs, Precedence, the leaf blocks, the container blocks), with GFM tables and frontmatter off. \`expect\` holds one entry for each line: its kind, its containers outermost first, \`content_start\` (an offset into the line, in ASCII characters) and \`lazy\`.`,
      cases: specExamples()
        .filter((e) => BLOCK_SECTIONS.includes(e.section))
        .map((e): SuiteCase => {
          const name = `example ${e.number} (${e.section})`
          const input = { source: e.markdown, tables: false, frontmatter: false }
          return { ...written.get(name), name, input }
        }),
    },
  },
}
files.set(SECTION_FILES.commonmark, commonmark)

for (const [section, file] of Object.entries(SECTION_FILES) as [SectionName, string][]) {
  const suite = files.get(file)
  if (suite === undefined) throw new Error(`${file} is missing`)
  suite.referenceVersion = pkg.version
  const s = suite.sections[section]
  if (s === undefined) throw new Error(`${file} has no section ${section}`)
  s.cases = s.cases.map((c): SuiteCase => ({
    name: c.name,
    input: c.input,
    // A case the reference skips fails here by a wrong value or a throw, so
    // its expected value is written by hand and kept.
    ...(c.skip?.['ts'] === undefined ? run(section, c.input) : { expect: c.expect }),
    ...(c.platforms === undefined ? {} : { platforms: c.platforms }),
    ...(c.skip === undefined ? {} : { skip: c.skip }),
  }))
  writeFileSync(join(SUITE_DIR, file), `${JSON.stringify(suite, null, 2)}\n`)
}
