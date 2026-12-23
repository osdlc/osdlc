import { expect, test } from 'vitest'

import { mdHighlight } from '../app/utils/mdHighlight'

test('returns one shared pass, so the renderer can reuse its processor', () => {
  expect(mdHighlight()).toBe(mdHighlight())
})
