import { contract, forbids, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// `forbids` reads a block quote's text as it reads a paragraph's, each paragraph of the quote on
// its own line. HTML and link reference definitions are not read.
const v46: ValidationFixture = {
  id: 'v46',
  title: 'forbids reads a block quote',
  component: 'text-api',
  path: 'docs/risks.md',
  build: () =>
    contract({
      body: sections({ order: 'none', allowUnknown: true }, [
        section('Risks', { rules: [forbids([{ pattern: 'None', note: 'name the risks' }])] }),
      ]),
    }),
  cases: [
    {
      label: 'pass — "None" only in a comment and a definition label',
      source: loadCorpusSource('./46-text-forbids-in-quote.pass.md'),
      findings: loadExpected('./46-text-forbids-in-quote.pass.expected.json'),
    },
    {
      label: 'fail — "None" in the quote\'s second paragraph, on line 5',
      source: loadCorpusSource('./46-text-forbids-in-quote.fail.md'),
      findings: loadExpected('./46-text-forbids-in-quote.fail.expected.json'),
    },
  ],
}

export default v46
