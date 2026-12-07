---
'@osdlc/markdown-contract': minor
---

**Breaking:** an undeclared section under `allowUnknown: false` (`additionalSections: false` in YAML) is now `structure/section-unknown`, not `structure/section-order` ([#1227](https://github.com/osdlc/osdlc/issues/1227)). `structure/section-order` now means only a declared section out of its declared order, so a caller can tell the two apart. A filter on `structure/section-order` that meant to catch undeclared sections must add the new id.
