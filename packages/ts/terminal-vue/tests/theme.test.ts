import { describe, expect, it } from 'vitest'
import { luminance, parseRgb, withAlpha } from '../src/core/theme.ts'

describe('theme helpers', () => {
  it('parses rgb and rgba but not other notations', () => {
    expect(parseRgb('rgb(10, 20, 30)')).toEqual([10, 20, 30])
    expect(parseRgb('rgba(10 20 30 / 0.5)')).toEqual([10, 20, 30])
    expect(parseRgb('oklch(0.5 0.1 200)')).toBeUndefined()
  })

  it('re-expresses a colour with an alpha', () => {
    expect(withAlpha('rgb(29, 89, 216)', 0.3)).toBe('rgba(29, 89, 216, 0.3)')
    expect(withAlpha('oklch(0.5 0.1 200)', 0.3)).toBeUndefined()
  })

  it('tells a dark ground from a light one', () => {
    expect(luminance([14, 15, 18])).toBeLessThan(0.4)
    expect(luminance([255, 255, 255])).toBeGreaterThan(0.9)
  })
})
