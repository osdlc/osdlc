import { contract, section, sections, table } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// A `^id` line right under a table is parsed as its last row and is the table's anchor. The same
// text in inline code is a row.
const v54: ValidationFixture = {
  id: 'v54',
  title: 'A ^id in inline code in the last row of a table',
  component: 'structure',
  build: () =>
    contract({
      body: sections({}, [
        section('Commands', { content: table({ columns: ['Ref'], minRows: 2 }) }),
      ]),
    }),
  cases: [
    {
      label: 'pass — `^main` in code is the second row',
      source: loadCorpusSource('./54-table-last-row-code.pass.md'),
      findings: loadExpected('./54-table-last-row-code.pass.expected.json'),
    },
    {
      label: 'fail — a plain ^main is the anchor, so one row is left',
      source: loadCorpusSource('./54-table-last-row-code.fail.md'),
      findings: loadExpected('./54-table-last-row-code.fail.expected.json'),
    },
  ],
}

export default v54
