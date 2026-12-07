---
number: 57
title: Body contract
detail: a type's body contract
status: todo
type: functional
milestone: "[m-model-layer](../milestones/m-model-layer.md)"
after:
  - "[56 Contract spec](56%20Contract%20spec.md)"
---

A corpus-schema type gets a body contract, and each record's body must pass it. corpus-schema does
not invent its own body format. After 56.

The contract is a markdown-contract body contract, with no frontmatter schema
([D21](../decisions/D21%20markdown-contract%20splits%20into%20a%20body%20contract%20and%20a%20document%20contract.md)).
It is the file `<type>.body.yaml` in the type's folder under `_schema/`
([D20](../decisions/D20%20Type%20definitions%20live%20in%20a%20_schema%20folder.md)), such as
`_schema/tasks/tasks.body.yaml`. The name alone binds it to the type, so the schema has no keyword
for it. An `x-body` keyword, which names a contract file or holds the contract, may come later.
D21 lists what is still open.
