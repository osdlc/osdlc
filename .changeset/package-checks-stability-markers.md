---
"@osdlc/package-checks": minor
---

Added: `package-checks rust` checks that the stability markers in a crate's docs (`**Experimental.**`, `**Stability:** unstable` and `**Stability:** stable in 0.x`) and the `## Stability` section of its README name the same items. A crate without markers is not checked, unless that section still lists items. From code: `stabilityRs.stabilityProblems`, and `shapeRs.crateProblems` takes the crate's `sources`.
