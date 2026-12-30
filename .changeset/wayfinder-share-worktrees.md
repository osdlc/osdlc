---
"@osdlc/wayfinder": minor
---

A linked git worktree shares the trust of its main checkout, so a repository you have trusted is trusted in each of its worktrees too. `way trust` and `way trust --untrust` in a worktree act on the main checkout, and the terminal UI and the web view say so when they ask. One grant now covers every branch you check out in a worktree, someone else's pull request included; `--no-exec` looks at one without running its code.
