// Runs the README "Worked example" through the package name, the way a consumer imports it.
import { expect, test } from 'vitest'
import { decode, decodeEntries, encode, encodeEntries } from '@osdlc/spec-query'

const DEFAULT_SPEC = {
  scope: null as string | null,
  containment: 'nested',
  facets: { kinds: [] as string[], query: '', searchMode: 'highlight' },
  prune: { hideIsolated: false, minFanIn: 0, transitiveReduction: false },
  edges: { markCycles: true },
}

test('a default view encodes to the empty string', () => {
  expect(encode(DEFAULT_SPEC, DEFAULT_SPEC)).toBe('')
})

test('the README view encodes to the documented URL and decodes back', () => {
  const view = {
    ...DEFAULT_SPEC,
    containment: 'matrix',
    facets: { kinds: ['package'], query: 'vault,graph', searchMode: 'highlight' },
    prune: { hideIsolated: false, minFanIn: 3, transitiveReduction: true },
    edges: { markCycles: false },
  }
  const query = encode(view, DEFAULT_SPEC)
  expect(query).toBe(
    'containment=matrix&facets.kinds=package&facets.query=vault%2Cgraph' +
      '&prune.minFanIn=3&prune.transitiveReduction=1&edges.markCycles=0',
  )
  expect(decode(query, DEFAULT_SPEC)).toEqual(view)
})

test('the README pairs are what encodeEntries gives, and decode back', () => {
  const view = {
    ...DEFAULT_SPEC,
    scope: 'packages/ts',
    facets: { kinds: ['package', 'crate'], query: '100% & rising', searchMode: 'highlight' },
  }
  const entries = encodeEntries(view, DEFAULT_SPEC)
  expect(entries).toEqual([
    { key: 'scope', value: 'packages/ts' },
    { key: 'facets.kinds', value: 'package,crate' },
    { key: 'facets.query', value: '100% & rising' },
  ])
  const query = Object.fromEntries(entries.map((e) => [e.key, e.value]))
  expect(decodeEntries(Object.entries(query), DEFAULT_SPEC)).toEqual(view)
})
