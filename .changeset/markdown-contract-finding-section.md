---
'@osdlc/markdown-contract': minor
---

A structure finding names the section it is about in a new `section` field: the heading in the document, or for `structure/section-missing` the missing section's first declared name. A rule can set it too: `ctx.finding` takes it, and its argument type is exported as `FindingInput`.

**Breaking:** `structure/section-missing` no longer has a `pos`. It pointed at the first heading of the level, which had nothing to do with the missing section. With no `pos` the finding sorts first, as line 0, like other findings about the whole document.
