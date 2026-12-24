/**
 * The README's example, run through the package name. Paths are compared after
 * `normalize`, so the example also holds on Windows.
 */

import { normalize } from 'node:path'

import { expect, test } from 'vitest'

import { Fleet } from '@osdlc/fleet'

test('the README example', () => {
  const options = { vendor: 'com.example', platform: 'linux', env: { HOME: '/home/ada' } } as const
  const fleet = Fleet.fromSystem(options)

  expect(
    normalize(fleet.suite('acme').cache().scoped('vaults', 'v7').app('vault-search').path),
  ).toBe(normalize('/home/ada/.cache/com.example.acme/vaults/v7/vault-search'))
  expect(normalize(Fleet.cli(options).standalone('tool').config().path)).toBe(
    normalize('/home/ada/.config/tool'),
  )
})
