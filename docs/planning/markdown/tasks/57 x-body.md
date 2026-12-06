---
number: 57
title: x-body
detail: points at a contract
status: todo
type: functional
milestone: "[m-model-layer](../milestones/m-model-layer.md)"
after:
  - "[56 Contract spec](56%20Contract%20spec.md)"
---

The corpus-schema `x-body` keyword. A type names a markdown-contract, and each record's body must
pass it. corpus-schema does not invent its own body format. After 56.

The contract is a body contract, with no frontmatter schema
([D21](../decisions/D21%20markdown-contract%20splits%20into%20a%20body%20contract%20and%20a%20document%20contract.md)).
It can sit in the type's folder under `_schema/`
([D20](../decisions/D20%20Type%20definitions%20live%20in%20a%20_schema%20folder.md)). D21 lists what
is still open.
