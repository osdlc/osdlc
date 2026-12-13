import { contract, section, sections, textRule } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// A document-wide `requires` (the YAML `requires:` on `body:`) finds its phrase in a footnote
// definition.
const v47a: ValidationFixture = {
  id: 'v47a',
  title: 'A document-wide requires reads a footnote',
  component: 'text-api',
  path: 'docs/notes.md',
  build: () =>
    contract({
      body: sections({ order: 'none', allowUnknown: true }, [section('Notes')]),
      rules: [textRule({ requires: [{ pattern: 'source' }] })],
    }),
  cases: [
    {
      label: 'pass — the phrase only in a footnote',
      source: loadCorpusSource('./47a-text-requires-footnote-document-wide.pass.md'),
      findings: loadExpected('./47a-text-requires-footnote-document-wide.pass.expected.json'),
    },
    {
      label: 'fail — the phrase nowhere',
      source: loadCorpusSource('./47a-text-requires-footnote-document-wide.fail.md'),
      findings: loadExpected('./47a-text-requires-footnote-document-wide.fail.expected.json'),
    },
  ],
}

export default v47a
