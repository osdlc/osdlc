---
"@osdlc/result": patch
---

Fixed: `isFailure` returns `false` for a value whose `kind` or `message` throws when it is read, such as a revoked proxy. The exception from the read escaped instead.

Fixed: `unwrap` on an error whose `kind`, `message` or `cause` throws when it is read throws an `Error` whose `cause` is that error. The exception from the read escaped instead, and the error was lost.
