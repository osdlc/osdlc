import { describe, expect, test } from 'vitest'

import { resolveKeybinding, type KeybindingEnv } from '../app/utils/keybinding'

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
