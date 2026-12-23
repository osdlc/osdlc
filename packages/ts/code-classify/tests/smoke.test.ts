import { expect, test } from 'vitest'

// Imports the package by name, the way a consumer does, so the `exports` map is exercised.
import * as heuristic from '@osdlc/code-classify/heuristic'
import * as pkg from '@osdlc/code-classify'

test('both entries load', () => {
  expect(typeof pkg.scanFile).toBe('function')
  expect(typeof pkg.fileRole).toBe('function')
  expect(typeof heuristic.classifyLine).toBe('function')
})
