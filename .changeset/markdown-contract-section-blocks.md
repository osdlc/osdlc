---
"@osdlc/markdown-contract": minor
---

A section's `blocks` now hold every top-level node under its heading, not only tables, lists, code blocks and paragraphs ([#1231](https://github.com/osdlc/osdlc/issues/1231)). A block quote is a `quote` block with the text of its paragraphs and each paragraph with its line (`paragraphs`), an HTML block (a comment, for example) is an `html` block with its source, and a thematic break, a link reference definition and a footnote definition each have a block too. Their kinds are `OtherBlockKind`; `BlockKind` stays the kinds a content leaf can name. A leaf without an anchor checks the section's first block of a leaf kind, so a comment or a quote before a list does not hide it, and the new blocks never carry an `^anchor`. An image alone in a paragraph was already a `paragraph` block with empty text, and still is.

**Breaking:** `requires` and `forbids` (and the YAML `requires:` and `forbids:`) now read the text of block quotes and footnote definitions, each paragraph on its own line. A document with a forbidden phrase in a quote, such as `> None`, now gets a `text/forbids` finding, and a phrase a `requires` asks for now counts when it is only in a quote. HTML, thematic breaks and link reference definitions are still not read. Code that switches over `BlockNode['kind']` must handle the new kinds.
