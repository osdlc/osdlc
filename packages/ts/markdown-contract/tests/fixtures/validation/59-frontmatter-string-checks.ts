import { z } from 'zod'
import { contract } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// A length counts code points, a `datetime` needs seconds, an `emoji` is not a bare digit and a
// `ulid` starts with 0 to 7. A list that is too long gets that one finding: its items, one of them
// a number, are not checked.
const v59: ValidationFixture = {
  id: 'v59',
  title: 'String lengths and formats, and a list that is too long',
  component: 'content',
  build: () =>
    contract({
      frontmatter: z.object({
        title: z.string().max(4).optional(),
        at: z.iso.datetime().optional(),
        icon: z.emoji().optional(),
        run: z.ulid().optional(),
        tags: z.array(z.string()).max(2).optional(),
        count: z.number().int().optional(),
      }),
    }),
  cases: [
    {
      label: 'pass — each value is valid',
      source: loadCorpusSource('./59-frontmatter-string-checks.pass.md'),
      findings: loadExpected('./59-frontmatter-string-checks.pass.expected.json'),
    },
    {
      label: 'fail — each value is not',
      source: loadCorpusSource('./59-frontmatter-string-checks.fail.md'),
      findings: loadExpected('./59-frontmatter-string-checks.fail.expected.json'),
    },
  ],
}

export default v59
