---
'@osdlc/markdown-link': minor
---

Added `Fences` and `FenceLine`: the lexer's fence scan on its own, one line at a time, for a tool that must know which lines are fenced code. `new Fences(rules)` takes `'commonmark'`, `'skill-export'` or `'none'`; `line(text)` says whether a line is a fence's `'marker'` line, `'inside'` a fence or `'outside'` every fence, and `contentStart()` says where its text starts past the block quote and list item markers. It is the Rust crate's `code::Fences`, and the conformance suite now checks both against the same cases.
