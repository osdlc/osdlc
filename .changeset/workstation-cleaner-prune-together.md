---
"@osdlc/workstation-cleaner": minor
---

Broken worktrees of one repository can be cleaned together. Each one's prune drops only its own record: the git plugin passes the repository's other worktrees in the run to repo-cleaner, which locks them for the prune and unlocks them after. So a row whose `prepare` or `delete` failed, or that is still to come, keeps its record and goes only by its own delete. A prune that would drop a worktree that is not in the run, such as one left out or dropped by the re-check, is still refused, and the explanation says to tick all of them together.
