---
"@osdlc/intersect": minor
---

Added `contains(outer, inner)` and `Matcher.contains(inner)`: whether one set of patterns matches every path another one does. The answer is `{ holds: true }`, or `{ holds: false, witness }` with a path that `inner` matches and `outer` does not. The outer patterns are read as a union, so `["a/*.ts", "a/*.js"]` holds `a/*.{ts,js}`. Patterns that would take too much work to compare throw an `IntersectError` with the new code `PATTERN_TOO_COMPLEX`.

**Breaking:** `Matcher` has a new required member, `contains`. Code that builds a `Matcher` by hand, such as a test double, must add it.
