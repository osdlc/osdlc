---
"@osdlc/pack-schema": minor
---

Added: `pack-schema diff <old pack.json> <new pack.json>` lists what changed between two versions of a pack and the smallest version bump the changes need. It exits 1 when the new version is too small, and 2 when it cannot compare the files.
