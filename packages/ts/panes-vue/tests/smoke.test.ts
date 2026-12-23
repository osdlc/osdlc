import { expect, test } from 'vitest'

// Imports the package by name. vitest.config.ts points the name at the source; tests/smoke.mjs
// checks the built package and its `exports` map.
import * as pkg from '@osdlc/panes-vue'

test('the package entry loads and exports something', () => {
  expect(Object.keys(pkg).length).toBeGreaterThan(0)
})
