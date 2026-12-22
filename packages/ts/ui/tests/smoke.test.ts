import { expect, test } from 'vitest'

// Imports the package by name, the way a consumer does, so the `exports` map is exercised.
import * as pkg from '@determined/ui/headless'

test('the package entry loads and exports something', () => {
  expect(Object.keys(pkg).length).toBeGreaterThan(0)
})
