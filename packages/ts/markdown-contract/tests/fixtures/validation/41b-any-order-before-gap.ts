import { anyOrder, contract, gap, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// A gap after an `anyOrder` group takes undeclared sections only once each required member has a
// section. An undeclared section between two required members is reported where it stands, as
// between two adjacent required slots.
const v41b: ValidationFixture = {
  id: 'v41b',
  title: 'An undeclared section between required members, with a gap after the group',
  component: 'structure',
  path: 'docs/decisions/cache.md',
  build: () =>
    contract({
      body: sections({ order: 'strict', allowUnknown: false }, [
        section('Summary'),
        anyOrder(['Risks', 'Costs']),
        gap(),
        section('Decision'),
      ]),
    }),
  cases: [
    {
      label: 'pass — an undeclared Notes after both members, in the gap',
      source: loadCorpusSource('./41b-any-order-before-gap.pass.md'),
      findings: loadExpected('./41b-any-order-before-gap.pass.expected.json'),
    },
    {
      label: 'fail — an undeclared Notes between the members',
      source: loadCorpusSource('./41b-any-order-before-gap.fail.md'),
      findings: loadExpected('./41b-any-order-before-gap.fail.expected.json'),
    },
  ],
}

export default v41b
