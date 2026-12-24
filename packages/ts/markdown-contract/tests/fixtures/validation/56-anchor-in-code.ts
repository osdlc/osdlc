import { contract, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// A `^id` is an anchor only in plain text. At the end of inline code or a link's text it stays there.
const v56: ValidationFixture = {
  id: 'v56',
  title: 'A ^id at the end of inline code or a link',
  component: 'structure',
  build: () => contract({ body: sections({}, [section('Log', { anchor: 'main' })]) }),
  cases: [
    {
      label: 'pass — `^main` in plain text',
      source: loadCorpusSource('./56-anchor-in-code.pass.md'),
      findings: loadExpected('./56-anchor-in-code.pass.expected.json'),
    },
    {
      label: 'fail — `^main` only in code and in a link',
      source: loadCorpusSource('./56-anchor-in-code.fail.md'),
      findings: loadExpected('./56-anchor-in-code.fail.expected.json'),
    },
  ],
}

export default v56
