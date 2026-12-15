---
"@osdlc/repo-cleaner": minor
---

**Breaking:** where stderr is not a terminal (a file, CI, an agent), progress is now written to it as plain lines, one as the sweep starts each repository and each step in it, so a long silence points at one repository. Before, nothing was written there. A caller that merges stderr into stdout (`2>&1 | jq`), or treats any stderr as a failure, should pass `--no-progress`, which still writes none.
