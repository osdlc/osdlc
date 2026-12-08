import { contract, requires, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// `requires` finds its phrase in a block quote or a footnote definition, but not in HTML, a
// link reference definition or a thematic break.
const v43: ValidationFixture = {
  id: 'v43',
  title: 'requires reads a quote or a footnote',
  component: 'text-api',
  path: 'docs/notes.md',
  build: () =>
    contract({
      body: sections({ order: 'none', allowUnknown: true }, [
        section('Notes', { rules: [requires([{ pattern: 'source' }])] }),
      ]),
    }),
  cases: [
    {
      label: 'pass — the phrase in a quote',
      source: loadCorpusSource('./43-text-requires-quote-or-footnote.pass-quote.md'),
      findings: loadExpected('./43-text-requires-quote-or-footnote.pass-quote.expected.json'),
    },
    {
      label: 'pass — the phrase in a footnote',
      source: loadCorpusSource('./43-text-requires-quote-or-footnote.pass-footnote.md'),
      findings: loadExpected('./43-text-requires-quote-or-footnote.pass-footnote.expected.json'),
    },
    {
      label: 'fail — the phrase only in a comment and a definition label',
      source: loadCorpusSource('./43-text-requires-quote-or-footnote.fail.md'),
      findings: loadExpected('./43-text-requires-quote-or-footnote.fail.expected.json'),
    },
  ],
}

export default v43
