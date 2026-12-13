import { z } from 'zod'

import { contract, list, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// A list leaf reads the section's first block. With `extraBlocks: 'error'`, the prose and the
// second list after it are each a `structure/extra-block` on their own line. Without it
// (Notes), they are allowed. A quote is content and counts; HTML, a thematic break and a footnote
// definition are markup and do not.
const v50: ValidationFixture = {
  id: 'v50',
  title: 'extraBlocks on a single leaf',
  component: 'structure',
  path: 'docs/releases.md',
  build: () =>
    contract({
      body: sections({}, [
        section('Releases', {
          description: 'One list of releases, and nothing else.',
          extraBlocks: 'error',
          content: list({ everyItem: z.string().regex(/^\d{4}/), minItems: 1 }),
        }),
        section('Notes', { content: list({}) }),
      ]),
    }),
  cases: [
    {
      label: 'pass — Releases holds one list; Notes may hold more',
      source: loadCorpusSource('./50-extra-blocks.pass.md'),
      findings: loadExpected('./50-extra-blocks.pass.expected.json'),
    },
    {
      label: 'fail — prose and a second list after the Releases list',
      source: loadCorpusSource('./50-extra-blocks.fail.md'),
      findings: loadExpected('./50-extra-blocks.fail.expected.json'),
    },
    {
      label: 'fail — a quote counts; HTML, a thematic break and a footnote definition do not',
      source: loadCorpusSource('./50-extra-blocks.markup.md'),
      findings: loadExpected('./50-extra-blocks.markup.expected.json'),
    },
  ],
}

export default v50
