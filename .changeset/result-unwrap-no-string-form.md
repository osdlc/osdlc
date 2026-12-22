---
"@osdlc/result": patch
---

Fixed: `unwrap` on an error that has no string form, such as an object with no prototype, throws an `Error` whose `cause` is that error, as documented. It threw a `TypeError` that lost the error.
