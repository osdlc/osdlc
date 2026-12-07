import { contract, optional, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// Under strict order, two required sections in swapped order are reported even when an optional
// section declared before them is absent. The section that came early carries the finding.
const v40: ValidationFixture = {
  id: 'v40',
  title: 'Strict order past an absent optional section',
  component: 'structure',
  path: 'docs/decisions/cache.md',
  build: () =>
    contract({
      body: sections({ order: 'strict', allowUnknown: false }, [
        section('Summary'),
        optional(section('Background')),
        section('Decision'),
        section('Consequences'),
      ]),
    }),
  cases: [
    {
      label: 'pass — declared order with the optional Background absent',
      source: loadCorpusSource('./40-strict-order-past-absent-optional.pass.md'),
      findings: loadExpected('./40-strict-order-past-absent-optional.pass.expected.json'),
    },
    {
      label: 'fail — Consequences before Decision, Background absent',
      source: loadCorpusSource('./40-strict-order-past-absent-optional.fail.md'),
      findings: loadExpected('./40-strict-order-past-absent-optional.fail.expected.json'),
    },
  ],
}

export default v40
