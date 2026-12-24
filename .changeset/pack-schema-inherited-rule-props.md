---
"@osdlc/pack-schema": patch
---

Fixed: `compile` checks an inherited rule against the property that the inheriting record or kind has. A kind could give a default to a property that an inherited `forbiddenWhen`, `allowedWhen` or `matchesWhen` names. The pack compiled, and the validator then rejected valid values that left the property out. This is now the error it already was for a kind's own rule. So is an inherited `matchesWhen` or `contains` on a property declared anew with a shape the rule cannot read. A pack with such a property compiled before and now reports an error at the property, at `extends` when another base gives it, or at `document.type` when that does: remove the default, or declare the rule on the kinds it fits.
