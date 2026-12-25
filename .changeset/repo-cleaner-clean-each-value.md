---
"@osdlc/repo-cleaner": patch
---

Fixed: a path, name or message that ends in an unfinished escape sequence no longer hides the rest of its line: the reason after a skipped row, the error after a failed step, the error for a clone that cannot be removed, the error or note on a repository, the rows and risks `clean -i` asks about, and the details of a repository, a duplicate checkout or a cached clone. A reason or error that itself quotes such a value can still end early, and so can a command in the preview.
