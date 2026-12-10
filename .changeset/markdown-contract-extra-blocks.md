---
"@osdlc/markdown-contract": minor
---

A section can refuse blocks that its content leaves do not read ([#1233](https://github.com/osdlc/osdlc/issues/1233)). With `extraBlocks: 'error'` on `section()` or `oneOf()` (`extraBlocks: error` on a YAML `section` or `oneOf` node), each such block is a `structure/extra-block` finding on its own line: with one leaf, every block other than the first table, list, code block or paragraph, before it or after it; with a `content` record, every block without one of its anchors; with no `content`, every block. HTML, thematic breaks and link or footnote definitions are never extra. The default, `'ignore'`, keeps today's behaviour, where prose or a second list after a list leaf is not read.
