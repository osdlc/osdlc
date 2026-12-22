import { editFrontmatter } from '@osdlc/frontmatter-edit'
import { expect, test } from 'vitest'

const note = `---
state: open/draft   # set by the tool
tags:
- a
related: [x]
---
# Title
`

test('editFrontmatter changes one key and leaves every other line alone', () => {
  const out = editFrontmatter(note, { state: 'open/accepted', related: null, genre: 'plan' })
  expect(out).toBe(`---
state: open/accepted
tags:
- a
genre: plan
---
# Title
`)
})

test('a note with no frontmatter gets a block', () => {
  expect(editFrontmatter('# Title\n', { id: 'N-1' })).toBe('---\nid: N-1\n---\n# Title\n')
})
