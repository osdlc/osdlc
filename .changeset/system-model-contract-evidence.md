---
"@osdlc/system-model-contract": patch
---

`Evidence` is now checked against `Evidence` in `@osdlc/system-model`: a type test fails when the two shapes differ. The type is unchanged, and the package still does not depend on `@osdlc/system-model`.
