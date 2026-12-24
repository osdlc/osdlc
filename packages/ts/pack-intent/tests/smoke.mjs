// Runs the built package under Node. The unit tests read the TypeScript source, so a broken
// emit could pass them and fail on the consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a consumer would.
// `pnpm run smoke` runs it here, where the name resolves to this package's own dist/.
// `package-checks ts` copies it into a clean project that installed the tarball, so it must
// not import other repo files. It is not a test-runner suite and is not in `files`.

import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'

import { pack as fromPacks, packs } from '@osdlc/pack-intent/packs'
import * as types from '@osdlc/pack-intent/types'
import { ir, validate } from '@osdlc/pack-intent/validate'
import packJson from '@osdlc/pack-intent/pack.json' with { type: 'json' }

assert.equal(fromPacks.pack, 'intent')
assert.deepEqual(
  packs.map((p) => p.pack),
  ['document', 'intent'],
)
assert.deepEqual(Object.keys(types), [])
assert.equal(packJson.pack, 'intent')
assert.equal(Object.keys(ir.kinds).length, 8)

const ok = validate('principle', {
  type: 'principle',
  id: 'P-0001',
  title: 'Prefer small steps',
  created: '2026-05-01',
})
assert.equal(ok.ok, true)
const bad = validate('principle', { type: 'principle', id: 'nope', title: 'x' })
assert.equal(bad.ok, false)

const schemaUrl = import.meta.resolve('@osdlc/pack-intent/schema/principle')
const schema = JSON.parse(readFileSync(new URL(schemaUrl), 'utf8'))
assert.equal(schema.type, 'object')

// oxlint-disable-next-line no-console
console.log('pack-intent smoke: OK')
