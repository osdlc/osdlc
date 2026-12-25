---
"@osdlc/corpus-schema": minor
---

Added: `references` can name a corpus in place, `item-101: { source: ../item-101, in-place: true }`. Links and `x-ref` values then go straight to that corpus's files and are checked there, with no copy under `_references/`. Corpora may reference each other when every reference in the cycle is in place. New problem code `link_not_in_place`.
