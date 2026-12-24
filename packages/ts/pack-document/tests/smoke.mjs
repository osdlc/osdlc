// Runs the built package under Node. The unit tests read the TypeScript source, so a broken
// emit could pass them and fail on the consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a consumer would.
// `pnpm run smoke` runs it here, where the name resolves to this package's own dist/.
// `package-checks ts` copies it into a clean project that installed the tarball, so it must
// not import other repo files. It is not a test-runner suite and is not in `files`.

import { strict as assert } from 'node:assert'

import { pack as fromPacks, packs } from '@osdlc/pack-document/packs'
import * as types from '@osdlc/pack-document/types'
import { ir } from '@osdlc/pack-document/validate'
import packJson from '@osdlc/pack-document/pack.json' with { type: 'json' }

assert.equal(fromPacks.pack, 'document')
assert.equal(packs.length, 1)
assert.deepEqual(Object.keys(types), [])
assert.equal(packJson.pack, 'document')
assert.equal(Object.keys(ir.kinds).length, 0)
assert.ok(ir.types['document.Document'])

// oxlint-disable-next-line no-console
console.log('pack-document smoke: OK')
