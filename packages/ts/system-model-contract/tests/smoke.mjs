// Runs the built package under Node. The unit tests read the TypeScript source, so a broken
// emit could pass them and fail on the consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a consumer would.
// `package-checks ts` copies it into a clean project that installed the tarball, so it must
// not import other repo files. It is not a test-runner suite and is not in `files`.

import { strict as assert } from 'node:assert'

import { SHARD_PATHS, shardKey } from '@osdlc/system-model-contract'
import { KINDS, RELATIONS, materializationOf } from '@osdlc/system-model-contract/registry'

assert.equal(shardKey('pkg:npm/vue').length, 16)
assert.equal(SHARD_PATHS.meta, 'meta.json')
assert.equal(KINDS.length, 50)
assert.ok(RELATIONS.some((r) => r.id === 'contains'))
assert.equal(materializationOf(KINDS.find((k) => k.id === 'repo')), 'snapshot')

// oxlint-disable-next-line no-console
console.log('system-model-contract smoke: OK')
