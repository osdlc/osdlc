import { editYaml } from '@osdlc/frontmatter-edit'
import { expect, test } from 'vitest'

test('editYaml edits the text between the fences', () => {
  const block = "title: 'Draft'  # keep\nstatus: draft\n"
  expect(editYaml(block, { status: 'done' })).toBe("title: 'Draft'  # keep\nstatus: done\n")
})

test('a list keeps the style of the block', () => {
  expect(editYaml('tags:\n  - a\n', { tags: ['a', 'b'] })).toBe('tags:\n  - a\n  - b\n')
})
