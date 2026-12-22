import { describe, expect, it } from 'vitest'
import { resolveProfileId } from '../src/module/profile.ts'

const zsh = { id: 'zsh', path: '/bin/zsh' }
const bash = { id: 'bash', path: '/bin/bash' }

describe('resolveProfileId', () => {
  it('prefers the setting when the host lists it', () => {
    expect(resolveProfileId([zsh, bash], 'bash')).toBe('bash')
  })
  it('falls back to the first profile', () => {
    expect(resolveProfileId([zsh, bash], undefined)).toBe('zsh')
    expect(resolveProfileId([zsh, bash], '')).toBe('zsh')
  })
  it('ignores a stale setting', () => {
    expect(resolveProfileId([zsh, bash], 'fish')).toBe('zsh')
  })
  it('prefers the host-flagged default over list order', () => {
    expect(resolveProfileId([zsh, { ...bash, isDefault: true }], undefined)).toBe('bash')
  })
  it('names the problem when there are no profiles', () => {
    expect(() => resolveProfileId([], 'zsh')).toThrow(/no terminal profiles/)
  })
})
