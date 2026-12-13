import { anyOrder, contract, list, optional, section, sections } from '../../../src/index.js'
import type { ValidationFixture } from '../../harness.js'
import { loadCorpusSource, loadExpected } from '../../harness.js'

// An `anyOrder` group fills one position of a strict level: its members come in either order,
// each once, and the group as a whole stays between Context and Decision. A member without a
// description of its own takes the group's as its hint.
const v41: ValidationFixture = {
  id: 'v41',
  title: 'Sections in any order within one strict position',
  component: 'structure',
  path: 'docs/decisions/cache.md',
  build: () =>
    contract({
      body: sections({ order: 'strict', allowUnknown: false }, [
        section('Summary'),
        section('Context'),
        anyOrder([section('Risks', { content: list({}) }), optional(section('Costs'))], {
          description: 'Risks and costs may come in either order, each once.',
        }),
        section('Decision'),
      ]),
    }),
  cases: [
    {
      label: 'pass — Risks, then Costs',
      source: loadCorpusSource('./41-any-order-strict.pass-1.md'),
      findings: loadExpected('./41-any-order-strict.pass-1.expected.json'),
    },
    {
      label: 'pass — Costs, then Risks',
      source: loadCorpusSource('./41-any-order-strict.pass-2.md'),
      findings: loadExpected('./41-any-order-strict.pass-2.expected.json'),
    },
    {
      label: 'pass — the optional Costs absent',
      source: loadCorpusSource('./41-any-order-strict.pass-3.md'),
      findings: loadExpected('./41-any-order-strict.pass-3.expected.json'),
    },
    {
      label: 'fail — Risks twice',
      source: loadCorpusSource('./41-any-order-strict.fail-duplicate.md'),
      findings: loadExpected('./41-any-order-strict.fail-duplicate.expected.json'),
    },
    {
      label: 'fail — the required Risks absent',
      source: loadCorpusSource('./41-any-order-strict.fail-missing.md'),
      findings: loadExpected('./41-any-order-strict.fail-missing.expected.json'),
    },
    {
      label: 'fail — Costs after Decision',
      source: loadCorpusSource('./41-any-order-strict.fail-order.md'),
      findings: loadExpected('./41-any-order-strict.fail-order.expected.json'),
    },
    {
      label: 'fail — an undeclared Notes between the members',
      source: loadCorpusSource('./41-any-order-strict.fail-unknown.md'),
      findings: loadExpected('./41-any-order-strict.fail-unknown.expected.json'),
    },
  ],
}

export default v41
