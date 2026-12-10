---
"@osdlc/rule-review": patch
---

The empty tree a first commit is compared against now comes from typed-git's `objectFormat` and `emptyTreeId`, so rule-review runs no git argv of its own. The id is the same, in SHA-1 and SHA-256 repositories.
