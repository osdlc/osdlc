---
"@osdlc/workstation-cleaner": patch
"@osdlc/repo-cleaner": patch
---

workstation-cleaner explains its held, refused, skipped and failed states. Each plugin has a `legend` of its codes (title, what it means, what to do with the exact flag), and the core keeps an explanation on objections, held rows (`heldBecause`), detect notes, dropped rows and receipt steps (`ExplainedError`). `report` and `serve` fold each one under its row and end with a "What these mean" card. The terminal text is unchanged, except: `clean -i` now allows a protest only for the row it asked about (a yes no longer allows the same code on every ticked row), and a failure that runs over several lines stays indented under its row in the receipt.

repo-cleaner keeps each row's advice notes on its candidates, no longer suggests `git branch <name> 000…` for a gone worktree whose commit is not known, and its README describes the untracked-files fix the right way round.
