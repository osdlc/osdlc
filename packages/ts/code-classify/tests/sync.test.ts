import { readFileSync } from 'node:fs'

import { describe, expect, test } from 'vitest'

import { generate, parseLinguistList } from '../scripts/sync-data.ts'

describe('sync-data', () => {
  test('the committed generated tables match the vendored data', async () => {
    for (const [path, content] of await generate()) {
      expect(readFileSync(path, 'utf8'), path).toBe(content)
    }
  })

  test('a Linguist list entry that is not a JS RegExp is refused', () => {
    expect(parseLinguistList("- (^|/)dist/\n- '(it''s)'\n", 'x.yml')).toEqual([
      '(^|/)dist/',
      "(it's)",
    ])
    expect(() => parseLinguistList('- (unclosed\n', 'x.yml')).toThrow(/does not compile/)
  })
})
