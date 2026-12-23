import { describe, expect, test } from 'vitest'

import { formatBytes, formatDelta } from '../../app/utils/format'

describe('formatBytes', () => {
  test('picks the unit by size', () => {
    expect([0, 5, 1536, 5 * 1024 ** 3, 3 * 1024 ** 5].map(formatBytes)).toEqual([
      '0 B',
      '5.0 B',
      '1.5 KB',
      '5.0 GB',
      '3072 TB',
    ])
  })

  test('a fraction of a byte is in bytes', () => {
    expect(formatBytes(0.5)).toBe('0.5 B')
    expect(formatDelta(-0.5)).toBe('−0.5 B')
  })
})
