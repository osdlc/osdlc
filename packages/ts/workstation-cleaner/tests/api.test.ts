/**
 * The public surface: every export of each entry point says what it is in
 * TSDoc, which the shipped `.d.ts` files carry to an editor.
 */
import { expect, test } from 'vitest'

import { apiOf } from './api.ts'

test.each(['index', 'plugin', 'testing'] as const)('every export of %s has TSDoc', (entry) => {
  expect(
    apiOf(entry)
      .filter((item) => item.docs.trim() === '')
      .map((item) => item.name),
  ).toEqual([])
})
