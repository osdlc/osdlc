import { z } from 'zod'
import { contract } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// Frontmatter that holds no key, only a comment, is checked as an empty mapping: the required keys are
// missing, and the block itself does not have the wrong type.
const v57: ValidationFixture = {
  id: 'v57',
  title: 'Frontmatter with only a comment',
  component: 'content',
  build: () =>
    contract({
      frontmatter: z.object({ id: z.string(), status: z.enum(['open', 'closed']).optional() }),
    }),
  cases: [
    {
      label: 'pass — the required key is set',
      source: loadCorpusSource('./57-frontmatter-no-keys.pass.md'),
      findings: loadExpected('./57-frontmatter-no-keys.pass.expected.json'),
    },
    {
      label: 'fail — the required key is missing',
      source: loadCorpusSource('./57-frontmatter-no-keys.fail.md'),
      findings: loadExpected('./57-frontmatter-no-keys.fail.expected.json'),
    },
  ],
}

export default v57
