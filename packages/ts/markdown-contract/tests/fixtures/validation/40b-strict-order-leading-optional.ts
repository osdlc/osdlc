import { contract, optional, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// Under strict order, an absent optional section at the start of the level does not hide two
// required sections in swapped order after it.
const v40b: ValidationFixture = {
  id: 'v40b',
  title: 'Strict order with a leading optional section',
  component: 'structure',
  path: 'docs/decisions/cache.md',
  build: () =>
    contract({
      body: sections({ order: 'strict', allowUnknown: false }, [
        optional(section('Context')),
        section('Summary'),
        section('Decision'),
      ]),
    }),
  cases: [
    {
      label: 'fail — Decision before Summary, Context absent',
      source: loadCorpusSource('./40b-strict-order-leading-optional.fail.md'),
      findings: loadExpected('./40b-strict-order-leading-optional.fail.expected.json'),
    },
  ],
}

export default v40b
