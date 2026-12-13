import { contract, list, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// `label` selects the block after a label paragraph, so one section holds several labelled
// parts without `^anchor` markers. A one-line answer after the label's colon that `orNone`
// accepts is read as a paragraph of its own; any other rest of the line is part of the label,
// and the leaf reads the next block. Another part's label ends the search. The label paragraphs
// and the blocks they select are not extra under `extraBlocks: 'error'`.
const v52: ValidationFixture = {
  id: 'v52',
  title: 'List leaves selected by a label paragraph',
  component: 'structure',
  path: 'docs/research/cache.md',
  build: () =>
    contract({
      body: sections({}, [
        section('Evidence', {
          description: 'Sources read, then the searches that found nothing.',
          extraBlocks: 'error',
          content: {
            sources: list({ label: 'Sources read', minItems: 1 }),
            searches: list({ label: 'Searches that returned nothing', orNone: true }),
          },
        }),
      ]),
    }),
  cases: [
    {
      label: 'pass — a list after its label, and None on the label line',
      source: loadCorpusSource('./52-labelled-lists.pass-1.md'),
      findings: loadExpected('./52-labelled-lists.pass-1.expected.json'),
    },
    {
      label: 'pass — parts in any order, a bold label with no colon, a comment between',
      source: loadCorpusSource('./52-labelled-lists.pass-2.md'),
      findings: loadExpected('./52-labelled-lists.pass-2.expected.json'),
    },
    {
      label: 'pass — prose after the label, and the list on the next line',
      source: loadCorpusSource('./52-labelled-lists.pass-3.md'),
      findings: loadExpected('./52-labelled-lists.pass-3.expected.json'),
    },
    {
      label: 'fail — no paragraph with the label: block-missing, and the rest is extra',
      source: loadCorpusSource('./52-labelled-lists.fail-missing.md'),
      findings: loadExpected('./52-labelled-lists.fail-missing.expected.json'),
    },
    {
      label: 'fail — nothing after the label: block-missing on the label line',
      source: loadCorpusSource('./52-labelled-lists.fail-empty.md'),
      findings: loadExpected('./52-labelled-lists.fail-empty.expected.json'),
    },
    {
      label: 'fail — a part left empty: block-missing on its label, not the next label',
      source: loadCorpusSource('./52-labelled-lists.fail-empty-part.md'),
      findings: loadExpected('./52-labelled-lists.fail-empty-part.expected.json'),
    },
    {
      label: 'fail — prose after a label, and a one-line answer that is not None',
      source: loadCorpusSource('./52-labelled-lists.fail-kind.md'),
      findings: loadExpected('./52-labelled-lists.fail-kind.expected.json'),
    },
    {
      label: 'fail — prose, a second list and a quote are extra blocks',
      source: loadCorpusSource('./52-labelled-lists.fail-extra.md'),
      findings: loadExpected('./52-labelled-lists.fail-extra.expected.json'),
    },
  ],
}

export default v52
