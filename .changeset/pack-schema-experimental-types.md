---
"@osdlc/pack-schema": minor
---

Changed: `emitTypes`, and so `pack-schema build`, tags every type it declares `@experimental` while the pack's version is 0.x. Build each 0.x pack again: `pack-schema check` reports its `types.ts` as out of date until then.
