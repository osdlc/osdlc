import { contract, list, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// A leaf without an anchor checks the section's first block of a leaf kind. An HTML comment, a
// block quote and a thematic break before the list are blocks too, but the leaf skips them, so
// the findings are the ones a section without them gives.
const v45: ValidationFixture = {
  id: 'v45',
  title: 'A leaf skips quotes, HTML and breaks',
  component: 'structure',
  path: 'docs/tasks.md',
  build: () =>
    contract({
      body: sections({ order: 'none', allowUnknown: true }, [
        section('Tasks', { content: list({ everyItem: 'checkbox', minItems: 1 }) }),
      ]),
    }),
  cases: [
    {
      label: 'pass — a comment, a quote and a break before the list',
      source: loadCorpusSource('./45-leaf-skips-other-blocks.pass.md'),
      findings: loadExpected('./45-leaf-skips-other-blocks.pass.expected.json'),
    },
    {
      label: 'fail — after the comment, a paragraph comes before the list',
      source: loadCorpusSource('./45-leaf-skips-other-blocks.fail-kind.md'),
      findings: loadExpected('./45-leaf-skips-other-blocks.fail-kind.expected.json'),
    },
    {
      label: 'fail — only a comment, a quote holding a list, and a break',
      source: loadCorpusSource('./45-leaf-skips-other-blocks.fail-missing.md'),
      findings: loadExpected('./45-leaf-skips-other-blocks.fail-missing.expected.json'),
    },
  ],
}

export default v45
