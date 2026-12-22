import { editYaml, FrontmatterEditError, type FrontmatterChanges } from '@osdlc/frontmatter-edit'
import { expect, test } from 'vitest'

test('a refusal is a FrontmatterEditError with a code', () => {
  const changes: FrontmatterChanges = { a: 1 }
  try {
    editYaml('- not\n- a mapping\n', changes)
    expect.unreachable()
  } catch (err) {
    expect(err).toBeInstanceOf(FrontmatterEditError)
    expect((err as FrontmatterEditError).code).toBe('NotMapping')
  }
})
