import { describe, expect, test } from 'vitest'

import {
  ENV_VARS,
  Fleet,
  FleetError,
  OVERRIDE_VAR,
  OVERRIDE_VARS,
  ROOT_VAR,
  TieredDirs,
  isValidVendor,
  rootedBaseDirs,
  systemBaseDirs,
} from '../src/index.ts'

const VENDOR = 'com.example'
const fleet = new Fleet(VENDOR, rootedBaseDirs('/b'))

describe('the vendor', () => {
  test('is a parameter, and the suite segment is composed from it', () => {
    expect(fleet.vendorName).toBe('com.example')
    expect(fleet.suite('acme').segment).toBe('com.example.acme')
    expect(fleet.vendor().durable().path).toBe('/b/durable/com.example')
    expect(fleet.suite('acme').cache().path).toBe('/b/cache/com.example.acme')
    expect(fleet.standalone('tool').config().path).toBe('/b/config/tool')
    expect(new Fleet('org.other', rootedBaseDirs('/b')).suite('acme').segment).toBe(
      'org.other.acme',
    )
  })

  test('a Fleet is a TieredDirs for the vendor', () => {
    expect(fleet).toBeInstanceOf(TieredDirs)
    expect(fleet.vendorName).toBe(VENDOR)
  })

  test('the bundle-id check is a bare prefix test against the vendor', () => {
    expect(fleet.isVendorBundleId('com.example.notes.desktop')).toBe(true)
    expect(fleet.isVendorBundleId('com.other.notes')).toBe(false)
    expect(fleet.isVendorBundleId('app.notes')).toBe(false)
  })

  test('must be a reverse-DNS name', () => {
    for (const ok of ['com.example', 'org.my-co.team', 'io.A1']) {
      expect(isValidVendor(ok), ok).toBe(true)
    }
    for (const bad of [
      '',
      'example',
      'com.',
      '.example',
      'com..example',
      'com.-x',
      'com.x-',
      'com/example',
      'com.exa mple',
      '..',
      'com.state.x\\y',
    ]) {
      expect(isValidVendor(bad), bad).toBe(false)
    }
  })

  test('an invalid vendor is a FleetError with code INVALID_KEY, from every entry point', () => {
    const opts = { platform: 'linux', env: { FLEET_ROOT: '/r' } } as const
    const attempts = [
      () => new Fleet('example', rootedBaseDirs('/b')),
      () => Fleet.fromSystem({ ...opts, vendor: 'example' }),
      () => Fleet.cli({ ...opts, vendor: '../x.y' }),
      () => Fleet.fromSystem({ ...opts } as never),
    ]
    for (const attempt of attempts) {
      expect(attempt).toThrow(FleetError)
      try {
        attempt()
      } catch (error) {
        expect((error as FleetError).code).toBe('INVALID_KEY')
      }
    }
  })
})

describe('the override variables', () => {
  test('are the FLEET_* names', () => {
    expect(ROOT_VAR).toBe('FLEET_ROOT')
    expect(ENV_VARS.requireOverride).toBe('FLEET_REQUIRE_OVERRIDE')
    expect(OVERRIDE_VAR.durable).toBe('FLEET_DURABLE_DIR')
    expect(OVERRIDE_VAR.scratch).toBe('FLEET_SCRATCH_DIR')
    expect(OVERRIDE_VARS).toEqual([
      'FLEET_ROOT',
      'FLEET_DURABLE_DIR',
      'FLEET_CONFIG_DIR',
      'FLEET_CACHE_DIR',
      'FLEET_STATE_DIR',
      'FLEET_LOGS_DIR',
      'FLEET_RUNTIME_DIR',
      'FLEET_SCRATCH_DIR',
    ])
    expect(ENV_VARS.root).toBe(ROOT_VAR)
  })

  test('systemBaseDirs and Fleet.fromSystem read them', () => {
    expect(systemBaseDirs({ platform: 'linux', env: { FLEET_ROOT: '/r' } })).toEqual(
      rootedBaseDirs('/r'),
    )
    const fromEnv = Fleet.fromSystem({
      vendor: VENDOR,
      platform: 'linux',
      env: { FLEET_CACHE_DIR: '/k', HOME: '/h' },
    })
    expect(fromEnv.suite('acme').cache().path).toBe('/k/com.example.acme')
  })

  test('Fleet.cli uses the XDG table', () => {
    const opts = { vendor: VENDOR, platform: 'darwin', env: { HOME: '/h' } } as const
    expect(Fleet.cli(opts).standalone('tool').config().path).toBe('/h/.config/tool')
    expect(Fleet.fromSystem(opts).standalone('tool').config().path).toBe(
      '/h/Library/Application Support/tool',
    )
  })

  test('a relative override is a FleetError', () => {
    expect(() => systemBaseDirs({ platform: 'linux', env: { FLEET_ROOT: 'rel' } })).toThrow(
      FleetError,
    )
  })
})
