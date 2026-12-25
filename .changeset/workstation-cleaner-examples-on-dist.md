---
"@osdlc/workstation-cleaner": patch
---

The examples run against the built package, as a user's program would, with `pnpm run examples` (CI runs it as `check:extra`, after the build), and no longer against the source. Every TypeScript block in the README is in an example that runs it, and a test fails when one is not. That fixed two blocks that did not compile as shown: the `readDescriptor` example now uses what it reads, and the delete example drops an unused parameter. New examples cover the built-in plugins, saved plans and receipts, descriptors and the plugin helpers. The README lists the exports no example runs, as reference only, and a test keeps that list complete.
