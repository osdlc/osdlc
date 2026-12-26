---
"@osdlc/pack-schema": minor
---

Added: a ref may name a record of another project. A kind that sets `document.crossProject: true` accepts `<project>:` before the id, as in `[[dev:S-0001]]`, and the id is still checked against the ref's kinds. The validator, the JSON Schema and the zod schema read refs the same way; `emitZod` takes `crossProject` for a record, which has no document binding. corpus-schema has no form for a ref into another project, so a corpus that uses the profile of such a pack gets an error for each one; the profile's README says so. A kind that does not set it is as before, and no generated file changes. `refTarget` reads a stored ref as `{ id, project? }`, `refValue` writes one, `refPattern`, `refId` and `checkValue` take the option, and `PROJECT_SOURCE` is the pattern of a project's name. `pack-schema diff` counts setting it as an addition.
