import { contract, list, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// A quote never carries an anchor: a `^id` alone after it binds to the section, not to the list
// before the quote, so the named leaf finds no block. A comment before the list changes nothing.
const v48: ValidationFixture = {
  id: 'v48',
  title: 'A ^id after a quote binds to the section',
  component: 'structure',
  path: 'docs/steps.md',
  build: () =>
    contract({
      body: sections({ order: 'none', allowUnknown: true }, [
        section('Steps', { content: { steps: list({ minItems: 1 }) } }),
      ]),
    }),
  cases: [
    {
      label: 'pass — the ^steps line right after the list',
      source: loadCorpusSource('./48-anchor-after-other-blocks.pass.md'),
      findings: loadExpected('./48-anchor-after-other-blocks.pass.expected.json'),
    },
    {
      label: 'fail — a quote between the list and ^steps',
      source: loadCorpusSource('./48-anchor-after-other-blocks.fail.md'),
      findings: loadExpected('./48-anchor-after-other-blocks.fail.expected.json'),
    },
  ],
}

export default v48
