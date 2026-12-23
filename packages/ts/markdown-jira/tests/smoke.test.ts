import { expect, test } from 'vitest'

// Imports the package by name, the way a consumer does, so the `exports` map is exercised.
import * as pkg from '@osdlc/markdown-jira'

test('the package entry exports toAdf', () => {
  expect(pkg.toAdf('a').type).toBe('doc')
})
