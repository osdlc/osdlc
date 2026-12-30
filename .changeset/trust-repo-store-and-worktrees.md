---
"@osdlc/trust-repo": minor
---

**Breaking:** a store that is the repository it is asked about, or is inside it, no longer grants that repository trust, since the repository could write its own grant. `trust` rejects with the new `TrustStoreInRepositoryError`, and `isTrusted` and the gates read a grant there as none. A per-run flag, `untrust`, `untrustAll` and the lists work as before. A home folder that is itself a repository can no longer be trusted while the store is under it; keep the store elsewhere or use the per-run flag.

Added `shareWorktrees` for `trustStore`: a linked git worktree shares the grant of its main checkout, when that checkout has it registered. It is off by default.
