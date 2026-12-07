---
"@osdlc/corpus-profile-claims": minor
"@osdlc/corpus-profile-sdlc": minor
---

Breaking: the profile's types move to `_schema/`, the layout corpus-schema now asks for, and each says `x-abstract: true`, since a profile holds no records. A corpus that extends the profile needs a validator that reads `_schema/`: `@osdlc/corpus-schema` 0.9 or later. Its own schema files move too, with `corpus-schema migrate`.
