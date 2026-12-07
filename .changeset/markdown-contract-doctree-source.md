---
'@osdlc/markdown-contract': minor
---

`DocTree` has a new `source` field: the whole text it was parsed from, frontmatter included. Positions count lines of `source`, not of `body`, so a `docRule` that wants section lines can now call `sectionSpans(tree.root, tree.source.split('\n').length)`. Before, a rule had only `body`, whose line count is short by the frontmatter, and got spans that ended before they started. A `DocTree` built by hand needs the field.
