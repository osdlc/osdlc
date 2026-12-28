---
"@osdlc/markdown-contract": minor
---

`contract.scaffold()` writes a document to start from: the frontmatter keys the schema requires, the required sections in declared order, and a block for each content leaf. A value it cannot work out, such as one for a `pattern`, is `TODO`, and validating the document lists what is left to fill in. The Rust crate gains the same as `scaffold`, and the conformance suite holds both to the same text. The method is experimental.

**Breaking:** `Contract` has a new required member, `scaffold`. Code that builds a `Contract` object by hand, such as a test double, must add it.
