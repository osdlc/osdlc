// Runs the built package under Node. The unit tests read the TypeScript source, so a broken
// emit could pass them and fail on the consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a consumer would.
// `package-checks ts` copies it into a clean project that installed the tarball, so it must
// not import other repo files. It is not a test-runner suite and is not in `files`.

import { strict as assert } from 'node:assert'

import { SHARD_PATHS } from '@osdlc/system-model-contract'
import {
  createModelHandler,
  layoutTreemap,
  packagesIndex,
  summaryView,
} from '@osdlc/system-model-views'

const node = { id: 'pkg:npm/a', kind: 'package', label: 'a', props: {} }
const query = {
  meta: async () => ({}),
  node: async (id) => (id === node.id ? node : undefined),
  nodes: async (filter = {}) =>
    filter.kind === undefined || filter.kind === 'package' ? [node] : [],
  edges: async () => [],
}

assert.equal((await packagesIndex(query)).total, 1)
assert.equal((await summaryView(query)).repos.length, 0)
assert.equal(
  layoutTreemap({ name: 'x', path: '', kind: 'dir', logic: 0, files: 0, children: [] }, 100, 100)
    .length,
  0,
)
const handler = createModelHandler(query)
assert.equal(await handler('nonsense/x.json'), undefined)
assert.equal(typeof SHARD_PATHS.meta, 'string')

// oxlint-disable-next-line no-console
console.log('system-model-views smoke: OK')
