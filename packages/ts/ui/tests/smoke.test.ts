import { expect, test } from 'vitest'

// Imports the headless entry by its path: a layer has no exports map.
import * as pkg from '../src/index'

test('the package entry loads and exports something', () => {
  expect(Object.keys(pkg).length).toBeGreaterThan(0)
})
