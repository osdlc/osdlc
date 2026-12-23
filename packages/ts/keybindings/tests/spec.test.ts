import { expect, test } from 'vitest'

import { resolveChord } from '../src/index.ts'

test('a plain string is the chord everywhere, and no spec is no chord', () => {
  expect(resolveChord('mod+k', { runtime: 'web', os: 'windows' })).toBe('mod+k')
  expect(resolveChord(undefined, { os: 'mac' })).toBeUndefined()
})

test('a map that names one runtime has no chord on the other', () => {
  const spec = { desktop: 'mod+w' }
  expect(resolveChord(spec, { runtime: 'desktop', os: 'linux' })).toBe('mod+w')
  expect(resolveChord(spec, { runtime: 'web', os: 'mac' })).toBeUndefined()
  expect(resolveChord(spec, { os: 'mac' })).toBeUndefined()
})

test('the most specific entry wins: runtime.os, runtime, os, default', () => {
  const spec = {
    default: 'd',
    mac: 'm',
    web: { default: 'w', windows: 'ww' },
    desktop: 'desk',
  }
  expect(resolveChord(spec, { runtime: 'web', os: 'windows' })).toBe('ww')
  expect(resolveChord(spec, { runtime: 'web', os: 'mac' })).toBe('w')
  expect(resolveChord(spec, { runtime: 'desktop', os: 'mac' })).toBe('desk')
  expect(resolveChord(spec, { os: 'mac' })).toBe('m')
  expect(resolveChord(spec, { os: 'linux' })).toBe('d')
})

test('a runtime map that names only other systems falls through to the top level', () => {
  const spec = { default: 'd', desktop: { mac: 'dm' } }
  expect(resolveChord(spec, { runtime: 'desktop', os: 'mac' })).toBe('dm')
  expect(resolveChord(spec, { runtime: 'desktop', os: 'windows' })).toBe('d')
})
