---
"@osdlc/ecosystem": patch
---

The README and guide say that `defaultRoots` gives none for a caller inside a bare store itself when git's `safe.bareRepository` is `explicit`. A caller beside the store or in one of its worktrees is not affected.
