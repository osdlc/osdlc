---
"@osdlc/markdown-contract": minor
---

A list keeps what its author wrote ([#1232](https://github.com/osdlc/osdlc/issues/1232)). A `list` block has a `marker`: the bullet of an unordered list (`-`, `*`, `+`) or the delimiter of an ordered one (`.`, `)`). Each `ListItem` has `raw`, its source after the marker and task checkbox, with inline markup, inline HTML, nested lists and every paragraph as written, and `items`, the items of the lists nested in it. `text` is unchanged. The README shows how to read a whole section's source through `DocTree.source` and `sectionSpans`.

**Breaking:** `raw` and `items` are required, so a `ListItem` built by hand needs them, and a `list` block built by hand needs `marker`.
