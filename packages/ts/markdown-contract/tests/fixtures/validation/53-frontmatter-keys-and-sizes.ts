import { z } from 'zod'
import { contract } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// A YAML key such as `2024` is a number, but the finding still has its line. A value of the wrong
// type gets one finding, not a second one about its length.
const v53: ValidationFixture = {
  id: 'v53',
  title: 'Frontmatter keys that are not strings, and wrong types with a size',
  component: 'content',
  build: () =>
    contract({
      frontmatter: z.object({
        '2024': z.string().optional(),
        tags: z.array(z.string()).max(2).optional(),
        title: z.string().min(3).optional(),
      }),
    }),
  cases: [
    {
      label: 'pass — a number key, two tags and a title',
      source: loadCorpusSource('./53-frontmatter-keys-and-sizes.pass.md'),
      findings: loadExpected('./53-frontmatter-keys-and-sizes.pass.expected.json'),
    },
    {
      label: 'fail — each value has the wrong type',
      source: loadCorpusSource('./53-frontmatter-keys-and-sizes.fail.md'),
      findings: loadExpected('./53-frontmatter-keys-and-sizes.fail.expected.json'),
    },
  ],
}

export default v53
