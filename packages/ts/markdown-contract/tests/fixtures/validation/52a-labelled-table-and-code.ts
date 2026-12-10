import { code, contract, section, sections, table } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// A labelled table or code leaf reads the block after its label, not the section's first one,
// and the content plane checks that block's data.
const v52a: ValidationFixture = {
  id: 'v52a',
  title: 'Table and code leaves selected by a label paragraph',
  component: 'content',
  path: 'docs/decisions/build.md',
  build: () =>
    contract({
      body: sections({}, [
        section('Decision', {
          content: {
            options: table({ columns: ['Option', 'Cost'], minRows: 2, label: 'Options' }),
            run: code({ lang: 'sh', label: 'Run' }),
          },
        }),
      ]),
    }),
  cases: [
    {
      label: 'pass — the table after the label is checked, not the one before it',
      source: loadCorpusSource('./52a-labelled-table-and-code.pass.md'),
      findings: loadExpected('./52a-labelled-table-and-code.pass.expected.json'),
    },
    {
      label: 'fail — the labelled table and code block have the wrong data',
      source: loadCorpusSource('./52a-labelled-table-and-code.fail.md'),
      findings: loadExpected('./52a-labelled-table-and-code.fail.expected.json'),
    },
  ],
}

export default v52a
