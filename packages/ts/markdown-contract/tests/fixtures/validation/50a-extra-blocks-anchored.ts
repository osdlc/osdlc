import { contract, list, oneOf, optional, section, sections, table } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// A content record reads its anchored blocks, so under `extraBlocks: 'error'` any other block
// is extra. A section with no content and `extraBlocks: 'error'` may hold only subsections.
const v50a: ValidationFixture = {
  id: 'v50a',
  title: 'extraBlocks on anchored leaves, a oneOf and a section with no content',
  component: 'structure',
  path: 'docs/decisions/cache.md',
  build: () =>
    contract({
      body: sections({}, [
        oneOf(['Decision', 'Outcome'], {
          extraBlocks: 'error',
          content: { options: table({ columns: ['Option'] }), risks: list({}) },
        }),
        section('Parts', {
          description: 'Parts hold only subsections.',
          extraBlocks: 'error',
          children: sections({}, [optional(section('Part'))]),
        }),
      ]),
    }),
  cases: [
    {
      label: 'pass — only the anchored blocks, and Parts holds only a subsection',
      source: loadCorpusSource('./50a-extra-blocks-anchored.pass.md'),
      findings: loadExpected('./50a-extra-blocks-anchored.pass.expected.json'),
    },
    {
      label: 'fail — prose and code beside the anchored blocks, and prose in Parts',
      source: loadCorpusSource('./50a-extra-blocks-anchored.fail.md'),
      findings: loadExpected('./50a-extra-blocks-anchored.fail.expected.json'),
    },
  ],
}

export default v50a
