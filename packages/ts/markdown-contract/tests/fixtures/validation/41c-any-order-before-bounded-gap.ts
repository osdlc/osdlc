import { anyOrder, contract, gap, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// An undeclared section between two required members of an `anyOrder` group is not the gap's,
// so a gap after the group that admits none does not count it.
const v41c: ValidationFixture = {
  id: 'v41c',
  title: 'An undeclared section between required members, with a gap that admits none',
  component: 'structure',
  path: 'docs/decisions/cache.md',
  build: () =>
    contract({
      body: sections({ order: 'strict', allowUnknown: false }, [
        section('Summary'),
        anyOrder(['Risks', 'Costs']),
        gap({ max: 0 }),
        section('Decision'),
      ]),
    }),
  cases: [
    {
      label: 'fail — an undeclared Notes between the members',
      source: loadCorpusSource('./41c-any-order-before-bounded-gap.fail.md'),
      findings: loadExpected('./41c-any-order-before-bounded-gap.fail.expected.json'),
    },
  ],
}

export default v41c
