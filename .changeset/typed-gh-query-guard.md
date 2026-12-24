---
"@osdlc/typed-gh": patch
---

`graphql` also refuses a mutation or subscription that stands after a block string holding `\"""`, or on the line after a comment ended by a carriage return alone. A document with a string left open, which GitHub refuses, is refused if it holds either word anywhere.
