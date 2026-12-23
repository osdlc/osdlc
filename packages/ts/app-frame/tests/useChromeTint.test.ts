import { describe, expect, test } from 'vitest'

import { chromeTintReachesWindow, chromeTintStyle } from '../app/composables/useChromeTint'

describe('chromeTintStyle', () => {
  test('no tint gives no style', () => {
    expect(chromeTintStyle(null)).toBeUndefined()
  })

  test('a tint without a hue only defines the colour from the token slots', () => {
    const style = chromeTintStyle({}) as Record<string, string>
    expect(Object.keys(style)).toEqual(['--ds-vault-color'])
    expect(style['--ds-vault-color']).toContain('oklch(')
  })

  test('a hue, as a number or a string, becomes the hue variable', () => {
    expect((chromeTintStyle({ hue: 200 }) as Record<string, string>)['--ds-vault-hue']).toBe('200')
    expect((chromeTintStyle({ hue: '12.5' }) as Record<string, string>)['--ds-vault-hue']).toBe(
      '12.5',
    )
  })
})

describe('chromeTintReachesWindow', () => {
  test('only a tint with reach "window" reaches the whole window', () => {
    expect(chromeTintReachesWindow(null)).toBe(false)
    expect(chromeTintReachesWindow({})).toBe(false)
    expect(chromeTintReachesWindow({ reach: 'stack' })).toBe(false)
    expect(chromeTintReachesWindow({ reach: 'window' })).toBe(true)
  })
})
