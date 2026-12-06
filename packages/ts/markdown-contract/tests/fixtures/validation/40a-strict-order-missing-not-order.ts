import { contract, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// Under strict order, a required section that is absent is only `structure/section-missing`. The
// section after it is not reported as out of order, since nothing it passed comes later.
const v40a: ValidationFixture = {
  id: 'v40a',
  title: 'A missing section under strict order is not an order error',
  component: 'structure',
  path: 'docs/decisions/cache.md',
  build: () =>
    contract({
      body: sections({ order: 'strict', allowUnknown: false }, [
        section('Summary'),
        section('Decision'),
        section('Consequences'),
      ]),
    }),
  cases: [
    {
      label: 'fail — Decision absent',
      source: loadCorpusSource('./40a-strict-order-missing-not-order.fail.md'),
      findings: loadExpected('./40a-strict-order-missing-not-order.fail.expected.json'),
    },
  ],
}

export default v40a
