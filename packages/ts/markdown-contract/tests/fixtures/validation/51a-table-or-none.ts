import { contract, list, section, sections, table } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// `orNone` on a table leaf skips its column and row checks for a None paragraph, and works on
// an anchored leaf of a content record, which reads the paragraph carrying its anchor.
const v51a: ValidationFixture = {
  id: 'v51a',
  title: 'Table and anchored leaves that accept None',
  component: 'structure',
  path: 'docs/decisions/cache.md',
  build: () =>
    contract({
      body: sections({}, [
        section('Files', {
          content: table({ columns: ['Path', 'Change'], minRows: 1, orNone: true }),
        }),
        section('Decision', {
          content: {
            options: table({ columns: ['Option'] }),
            risks: list({ minItems: 1, orNone: ['None', 'Nothing'] }),
          },
        }),
      ]),
    }),
  cases: [
    {
      label: 'pass — None. for the table, Nothing. for the anchored list',
      source: loadCorpusSource('./51a-table-or-none.pass.md'),
      findings: loadExpected('./51a-table-or-none.pass.expected.json'),
    },
    {
      label: 'fail — a real table is still checked, and Later. is not a None word',
      source: loadCorpusSource('./51a-table-or-none.fail.md'),
      findings: loadExpected('./51a-table-or-none.fail.expected.json'),
    },
  ],
}

export default v51a
