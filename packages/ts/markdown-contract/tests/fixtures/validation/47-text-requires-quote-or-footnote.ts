import { contract, requires, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// A section's `requires` finds its phrase in a block quote, but not in a footnote definition,
// HTML, a link reference definition or a thematic break. Footnote definitions sit at the end of
// the document, under its last section, so only a document-wide rule reads them (v47a).
const v47: ValidationFixture = {
  id: 'v47',
  title: 'A section requires reads a quote, not a footnote',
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
      source: loadCorpusSource('./47-text-requires-quote-or-footnote.pass-quote.md'),
      findings: loadExpected('./47-text-requires-quote-or-footnote.pass-quote.expected.json'),
    },
    {
      label: 'fail — the phrase only in a footnote',
      source: loadCorpusSource('./47-text-requires-quote-or-footnote.fail-footnote.md'),
      findings: loadExpected('./47-text-requires-quote-or-footnote.fail-footnote.expected.json'),
    },
    {
      label: 'fail — the phrase only in a comment and a definition label',
      source: loadCorpusSource('./47-text-requires-quote-or-footnote.fail.md'),
      findings: loadExpected('./47-text-requires-quote-or-footnote.fail.expected.json'),
    },
  ],
}

export default v47
