import { anyOrder, contract, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// Under recognized-relative order, an `anyOrder` group's members may come in either order, with
// undeclared sections among them, but not after a section declared later than the group.
const v41a: ValidationFixture = {
  id: 'v41a',
  title: 'Sections in any order under recognized-relative order',
  component: 'structure',
  path: 'docs/decisions/cache.md',
  build: () =>
    contract({
      body: sections({ order: 'recognized-relative' }, [
        section('Summary'),
        anyOrder(['Risks', 'Costs']),
        section('Decision'),
      ]),
    }),
  cases: [
    {
      label: 'pass — Costs, an undeclared Notes, then Risks',
      source: loadCorpusSource('./41a-any-order-recognized-relative.pass.md'),
      findings: loadExpected('./41a-any-order-recognized-relative.pass.expected.json'),
    },
    {
      label: 'fail — Costs after Decision',
      source: loadCorpusSource('./41a-any-order-recognized-relative.fail.md'),
      findings: loadExpected('./41a-any-order-recognized-relative.fail.expected.json'),
    },
  ],
}

export default v41a
