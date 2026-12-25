import { describe, expect, test } from 'vitest'

import { resolveChords, resolveKeybinding, type KeybindingEnv } from '../app/utils/keybinding'

const env = (runtime: KeybindingEnv['runtime'], os: KeybindingEnv['os']): KeybindingEnv => ({
  runtime,
  os,
})

describe('resolveKeybinding', () => {
  test('a plain string is the chord everywhere', () => {
    expect(resolveKeybinding('mod+k', env('web', 'windows'))).toBe('mod+k')
    expect(resolveKeybinding(undefined, env('desktop', 'mac'))).toBeUndefined()
  })

  test('a runtime-only map is unbound on the other runtime', () => {
    const binding = { desktop: 'mod+w' }
    expect(resolveKeybinding(binding, env('desktop', 'linux'))).toBe('mod+w')
    expect(resolveKeybinding(binding, env('web', 'mac'))).toBeUndefined()
  })

  test('most specific wins: runtime.os, runtime, os, default', () => {
    const binding = {
      default: 'd',
      mac: 'm',
      web: { default: 'w', windows: 'ww' },
      desktop: 'desk',
    }
    expect(resolveKeybinding(binding, env('web', 'windows'))).toBe('ww')
    expect(resolveKeybinding(binding, env('web', 'mac'))).toBe('w')
    expect(resolveKeybinding(binding, env('desktop', 'mac'))).toBe('desk')
    expect(resolveKeybinding({ default: 'd', mac: 'm' }, env('web', 'mac'))).toBe('m')
    expect(resolveKeybinding({ default: 'd', mac: 'm' }, env('web', 'linux'))).toBe('d')
  })

  test('a runtime map naming only other OSes falls through to the top level', () => {
    const binding = { default: 'd', desktop: { mac: 'dm' } }
    expect(resolveKeybinding(binding, env('desktop', 'mac'))).toBe('dm')
    expect(resolveKeybinding(binding, env('desktop', 'windows'))).toBe('d')
  })
})

describe('resolveChords', () => {
  const mac = { runtime: 'desktop', os: 'mac' } as const
  const linux = { runtime: 'web', os: 'linux' } as const

  test('a list keeps its order, and its first chord is the one resolveKeybinding gives', () => {
    const chords = ['mod+d', 'mod+\\']
    expect(resolveChords(chords, mac)).toEqual(chords)
    expect(resolveKeybinding(chords, mac)).toBe('mod+d')
  })

  test('a map takes lists at every level, and the more specific one replaces the wider', () => {
    const map = { default: ['mod+a', 'mod+b'], mac: 'mod+c', desktop: { mac: ['mod+x', 'mod+y'] } }
    expect(resolveChords(map, mac)).toEqual(['mod+x', 'mod+y'])
    expect(resolveChords(map, { ...mac, runtime: 'web' })).toEqual(['mod+c'])
    expect(resolveChords(map, linux)).toEqual(['mod+a', 'mod+b'])
    expect(resolveChords({ desktop: ['mod+w', 'mod+q'] }, mac)).toEqual(['mod+w', 'mod+q'])
  })

  test('an empty list unbinds one OS', () => {
    const map = { default: 'mod+k', linux: [] }
    expect(resolveChords(map, linux)).toEqual([])
    expect(resolveKeybinding(map, linux)).toBeUndefined()
    expect(resolveChords(undefined, mac)).toEqual([])
  })
})
