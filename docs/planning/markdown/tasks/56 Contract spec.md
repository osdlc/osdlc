---
number: 56
title: Contract spec
detail: markdown-contract
status: todo
type: functional
milestone: "[m-model-layer](../milestones/m-model-layer.md)"
---

Write two specs for markdown-contract, each with shared test cases for its TypeScript and Rust
twins. One is a body contract. The other is a document contract, which adds a frontmatter schema and
the config for a folder
([D21](../decisions/D21%20markdown-contract%20splits%20into%20a%20body%20contract%20and%20a%20document%20contract.md)).
Then the body contract has a stable format that other specs can point at. The cases in
`packages/conformance/markdown-contract/suite.json` are where they start.
