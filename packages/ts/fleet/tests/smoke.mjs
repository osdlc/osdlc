// Runs the BUILT package under Node. The unit tests resolve the package name to
// the TypeScript source, so a broken emit could pass them and fail on the
// consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. `pnpm run smoke` runs it here, where the name resolves to
// this package's own dist/. `package-checks ts` copies it into a clean project
// that installed the tarball, so it must not import other repo files. It is
// not a test-runner suite and is not in `files`.

import { strict as assert } from 'node:assert'
import { normalize } from 'node:path'

import {
  ENV_VARS,
  Fleet,
  FleetError,
  OVERRIDE_VARS,
  ROOT_VAR,
  isValidVendor,
  rootedBaseDirs,
} from '@osdlc/fleet'

assert.equal(ROOT_VAR, 'FLEET_ROOT')
assert.equal(ENV_VARS.requireOverride, 'FLEET_REQUIRE_OVERRIDE')
assert.ok(OVERRIDE_VARS.includes('FLEET_STATE_DIR'))

const fleet = new Fleet('com.example', rootedBaseDirs('/stub'))
assert.equal(fleet.suite('acme').segment, 'com.example.acme')

const cli = Fleet.cli({
  vendor: 'com.example',
  platform: 'linux',
  env: { HOME: '/home/ada' },
})
assert.equal(normalize(cli.standalone('tool').config().path), normalize('/home/ada/.config/tool'))

assert.equal(isValidVendor('com.example'), true)
assert.equal(isValidVendor('example'), false)
assert.throws(() => new Fleet('example', rootedBaseDirs('/stub')), FleetError)

console.log('fleet smoke: OK')
