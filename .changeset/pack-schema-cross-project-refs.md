---
"@osdlc/pack-schema": minor
---

Added: a ref may name a record of another project. A kind that sets `document.crossProject: true` accepts `<project>:` before the id, as in `[[dev:S-0001]]`, and the id is still checked against the ref's kinds. The validator, the JSON Schema, the zod schema and the corpus-schema profile read refs the same way. A kind that does not set it is as before, and no generated file changes. `refTarget` reads a stored ref as `{ id, project? }`, `refValue` writes one, `refPattern`, `refId` and `checkValue` take the option, and `PROJECT_SOURCE` is the pattern of a project's name. `pack-schema diff` counts setting it as an addition.
