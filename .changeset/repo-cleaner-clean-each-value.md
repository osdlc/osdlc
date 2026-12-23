---
"@osdlc/repo-cleaner": patch
---

Fixed: a path, name or message that ends in an unfinished escape sequence no longer hides the rest of its line: the reason a row was skipped or a step failed, the error for a clone that cannot be removed, the rows and risks `clean -i` asks about, and the details of a repository, a duplicate checkout or a cached clone.
