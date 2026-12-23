import { expect, test } from 'vitest'

import * as api from '../src/index.ts'

test('the src entry loads and re-exports the frame helpers', () => {
  expect(Object.keys(api).length).toBeGreaterThan(0)
})
