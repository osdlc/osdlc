import { contract, sections, textRule } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// `forbids` puts each hit on its real line: the one after a hard break, an image or a line break in
// a link's parentheses, in a list item's second paragraph, or below the item's marker or checkbox.
const v55: ValidationFixture = {
  id: 'v55',
  title: 'forbids on the real line of a wrapped text',
  component: 'text-api',
  build: () =>
    contract({
      body: sections({ allowUnknown: true }, []),
      rules: [textRule({ forbids: [{ pattern: 'TBD' }] })],
    }),
  cases: [
    {
      label: 'pass — no TBD',
      source: loadCorpusSource('./55-text-forbids-real-line.pass.md'),
      findings: loadExpected('./55-text-forbids-real-line.pass.expected.json'),
    },
    {
      label: 'fail — a TBD on lines 4, 8, 10, 12, 15 and 19',
      source: loadCorpusSource('./55-text-forbids-real-line.fail.md'),
      findings: loadExpected('./55-text-forbids-real-line.fail.expected.json'),
    },
  ],
}

export default v55
