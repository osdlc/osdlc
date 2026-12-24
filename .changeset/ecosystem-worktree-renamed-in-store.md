---
"@osdlc/ecosystem": patch
---

Fixed: `CheckoutLocator` finds a bare store's worktree that was renamed inside the store's own folder without `git worktree move`, such as `proj/main` renamed to `proj/trunk`, when git lists no other on disk. The repository was left out, since the walk stops at `proj`. Version 0.2.1 only found one moved out of that folder; when a store has both, the row is the one the scan reaches first, which can now be the renamed one.
