// Runs the built package under Node. The unit tests read the TypeScript source, so a broken
// emit could pass them and fail on the consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a consumer would.
// `pnpm run smoke` runs it here, where the name resolves to this package's own dist/.
// `package-checks ts` copies it into a clean project that installed the tarball, so it must
// not import other repo files. It is not a test-runner suite and is not in `files`.

import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'

import { pack as fromPacks, packs } from '@osdlc/pack-sdlc/packs'
import * as types from '@osdlc/pack-sdlc/types'
import { ir, validate } from '@osdlc/pack-sdlc/validate'
import packJson from '@osdlc/pack-sdlc/pack.json' with { type: 'json' }

assert.equal(fromPacks.pack, 'sdlc')
assert.deepEqual([...new Set(packs.map((p) => p.pack))], ['document', 'intent', 'sdlc'])
assert.deepEqual(Object.keys(types), [])
assert.equal(packJson.pack, 'sdlc')
assert.equal(Object.keys(ir.kinds).length, 14)

const ok = validate('work_item', {
  type: 'task',
  id: 'T-0001',
  title: 'Ship it',
  created: '2026-05-01',
})
assert.equal(ok.ok, true)
const bad = validate('work_item', { type: 'task', id: 'nope', title: 'x' })
assert.equal(bad.ok, false)

const schemaUrl = import.meta.resolve('@osdlc/pack-sdlc/schema/work_item')
const schema = JSON.parse(readFileSync(new URL(schemaUrl), 'utf8'))
assert.equal(schema.type, 'object')

// oxlint-disable-next-line no-console
console.log('pack-sdlc smoke: OK')
