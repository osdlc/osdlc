---
number: 105
title: Contract frontmatter
detail: the whole of JSON Schema
status: todo
type: functional
milestone: "[m-model-layer](../milestones/m-model-layer.md)"
after:
  - "[56 Contract spec](56%20Contract%20spec.md)"
---

A document contract's `frontmatter` takes the whole of JSON Schema 2020-12, as a corpus-schema
type's schema does. Today markdown-contract compiles a subset to Zod, with no `oneOf`, `$ref` or
`patternProperties`, so there are two frontmatter checkers and they disagree
([D21](../decisions/D21%20markdown-contract%20splits%20into%20a%20body%20contract%20and%20a%20document%20contract.md)).

What it gives:

- One frontmatter checker.
- A corpus type's schema can be handed to markdown-contract as it is. A JSON Schema validator
  skips the keywords it does not know, so the `x-` keywords are skipped and the rest is checked.
  corpus-schema then adds the corpus rules.
- A folder checked with document contracts can become a corpus with the same schemas.

What it changes:

- The YAML form of a contract is checked by a JSON Schema validator, in the package and in the
  crate. A contract written in code keeps Zod, and the typed frontmatter Zod gives.
- The findings for frontmatter change, so their conformance cases are rewritten.
- A contract that passes today must be checked where the subset and JSON Schema differ. Nobody
  has looked for such cases yet.

After 56, so the change is made to a written spec. It does not block
[57](57%20Body%20contract.md): a body contract never reads the frontmatter.
