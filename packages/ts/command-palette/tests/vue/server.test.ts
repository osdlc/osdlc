import { expect, test } from 'vitest'
import { effectScope } from 'vue'

import { createPaletteContributions } from '../../src/vue/index.ts'

test('without a document, as on a server, one request leaves nothing for the next', () => {
  const contributions = createPaletteContributions<string>()
  const release = effectScope().run(() => contributions.contribute('main', 'request 1'))!
  expect(contributions.useContribution('main').value).toBeNull()
  release()
})
