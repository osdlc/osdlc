/** Live-preview decoration tests for the horizontal-rule plugin. */

import { describe, expect, test } from 'vitest'
import { HrWidget } from '../../src/plugins/hr.ts'
import { inlineDecorations, makeState } from '../helpers.ts'

describe('horizontal rules', () => {
  test('--- becomes a horizontal-rule widget when not active', () => {
    const state = makeState('text\n\n---\n\nx', { selection: 0 })
    const decos = inlineDecorations(state)
    const rules = decos.filter((deco) => deco.widget instanceof HrWidget)
    expect(rules).toEqual([expect.objectContaining({ from: 6, to: 9, kind: 'widget' })])
  })
})
