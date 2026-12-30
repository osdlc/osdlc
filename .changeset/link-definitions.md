---
'@osdlc/markdown-link': patch
---

Added: `linkDefinitions(body, options)` finds each link reference definition, `[label]: url "Title"`, with its label, URL and title as written and the offsets of the URL, so a caller can check or rewrite its path. `commentRanges(text, rules)` returns where the HTML comments are, as `codeRanges` does for code. They are the Rust crate's `link_definitions` and `code::comment_ranges`, and the conformance suite holds both to the same cases.
