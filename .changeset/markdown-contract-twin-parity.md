---
"@osdlc/markdown-contract": minor
---

Select part of a note the way an Obsidian link fragment does: `selectFragment`, `selectHeading`, `selectHeadingPath` and `selectBlock`, their `*Range` forms with `BodyRange`, and `atxHeading` with `AtxHeading`, the Rust crate's `select` module in TypeScript. `blockById` finds the block bound to a `^id`. The conformance suite now checks these and the read helpers (`findSection`, `sectionsAt`, `sectionForLine`, `sectionSpans`, `blocksOfKind`, `codeBlockLines`, `tableRowLines`, `rawTableRow`, `rawTableRows`) and finding views (`formatFinding`, `findingLocation`, `filterFindings`, `countByLevel`, `hasErrors`) against the Rust crate, which gains them in 0.11.0.
