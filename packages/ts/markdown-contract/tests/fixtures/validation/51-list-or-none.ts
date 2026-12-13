import { z } from 'zod'

import { contract, list, optional, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// `orNone` lets a paragraph that says there is nothing stand in for a list: `None.` or `none`
// under `orNone: true`, `N/A` under `orNone: ['N/A']`. Any other paragraph is still
// `structure/block-kind`, and a real list is still checked.
const v51: ValidationFixture = {
  id: 'v51',
  title: 'A list leaf that accepts None',
  component: 'structure',
  path: 'docs/releases.md',
  build: () =>
    contract({
      body: sections({}, [
        section('Releases', {
          description: 'Releases by year, or None.',
          content: list({ everyItem: z.string().regex(/^\d{4}/), minItems: 1, orNone: true }),
        }),
        optional(section('Waivers', { content: list({ minItems: 1, orNone: ['N/A'] }) })),
      ]),
    }),
  cases: [
    {
      label: 'pass — None. in place of the list',
      source: loadCorpusSource('./51-list-or-none.pass-1.md'),
      findings: loadExpected('./51-list-or-none.pass-1.expected.json'),
    },
    {
      label: 'pass — none in lower case, and N/A from a custom list',
      source: loadCorpusSource('./51-list-or-none.pass-2.md'),
      findings: loadExpected('./51-list-or-none.pass-2.expected.json'),
    },
    {
      label: 'pass — real lists',
      source: loadCorpusSource('./51-list-or-none.pass-3.md'),
      findings: loadExpected('./51-list-or-none.pass-3.expected.json'),
    },
    {
      label: 'pass — a space before the dot, which the comparison trims',
      source: loadCorpusSource('./51-list-or-none.pass-4.md'),
      findings: loadExpected('./51-list-or-none.pass-4.expected.json'),
    },
    {
      label: 'fail — a paragraph that is not None, and None where only N/A is accepted',
      source: loadCorpusSource('./51-list-or-none.fail-1.md'),
      findings: loadExpected('./51-list-or-none.fail-1.expected.json'),
    },
    {
      label: 'fail — a real list is still checked item by item',
      source: loadCorpusSource('./51-list-or-none.fail-2.md'),
      findings: loadExpected('./51-list-or-none.fail-2.expected.json'),
    },
  ],
}

export default v51
