import { z } from 'zod'
import { contract } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// A finding has the line of its key when a comment or an anchor follows the key above it, in a list in
// a list, and when the key is quoted.
const v58: ValidationFixture = {
  id: 'v58',
  title: 'Frontmatter lines under a comment, in nested lists and of a quoted key',
  component: 'content',
  build: () =>
    contract({
      frontmatter: z.object({
        owner: z.object({ name: z.string().optional() }).optional(),
        steps: z.array(z.array(z.object({ n: z.string().optional() }))).optional(),
        "it's": z.string().optional(),
      }),
    }),
  cases: [
    {
      label: 'pass — every value is a string',
      source: loadCorpusSource('./58-frontmatter-nested-lines.pass.md'),
      findings: loadExpected('./58-frontmatter-nested-lines.pass.expected.json'),
    },
    {
      label: 'fail — every value is a number',
      source: loadCorpusSource('./58-frontmatter-nested-lines.fail.md'),
      findings: loadExpected('./58-frontmatter-nested-lines.fail.expected.json'),
    },
  ],
}

export default v58
