// Runs the built package under Node. The unit tests read the TypeScript source, so a broken
// emit could pass them and fail on the consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a consumer would.
// `pnpm run smoke` runs it here, where the name resolves to this package's own dist/.
// `package-checks ts` copies it into a clean project that installed the tarball, so it must
// not import other repo files. It is not a test-runner suite and is not in `files`.

import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'

import { pack as fromPacks, packs } from '@osdlc/pack-system/packs'
import * as types from '@osdlc/pack-system/types'
import { ir, validate } from '@osdlc/pack-system/validate'
import packJson from '@osdlc/pack-system/pack.json' with { type: 'json' }

assert.equal(fromPacks.pack, 'system')
assert.equal(packs.length, 1)
assert.deepEqual(Object.keys(types), [])
assert.equal(packJson.pack, 'system')
assert.equal(Object.keys(ir.kinds).length, 48)

const ok = validate('repo', { id: 'repo:github.com/a/b', label: 'b' })
assert.equal(ok.ok, true)
const bad = validate('repo', { id: 'nope', label: 'b' })
assert.equal(bad.ok, false)

const schemaUrl = import.meta.resolve('@osdlc/pack-system/schema/repo')
const schema = JSON.parse(readFileSync(new URL(schemaUrl), 'utf8'))
assert.equal(schema.type, 'object')

// oxlint-disable-next-line no-console
console.log('pack-system smoke: OK')
