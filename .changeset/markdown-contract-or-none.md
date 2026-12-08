---
"@osdlc/markdown-contract": minor
---

A `list` or `table` leaf can accept a paragraph that says the section is empty ([#1234](https://github.com/osdlc/osdlc/issues/1234)). With `orNone: true`, a paragraph `None.` (trimmed, one trailing `.` removed, trimmed again, compared without case, so `None .` counts too) satisfies the leaf: no `structure/block-kind`, no item, row or column checks, and the typed model reads it as a list with no items or a table with no rows. `orNone: ['None', 'N/A']` sets the words. It works on a single leaf and on an anchored leaf in a `content` record, and in YAML inside the `list:` or `table:` leaf (`orNone: true` or `orNone: [None, N/A]`). Any other paragraph is still `structure/block-kind`.
