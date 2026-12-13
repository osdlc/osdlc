---
"@osdlc/repo-cleaner": minor
---

A fetch can no longer wait forever on a credential prompt. Every git call made while judging a repository runs with `GIT_TERMINAL_PROMPT=0` and `GCM_INTERACTIVE=never`, so a remote that needs credentials git cannot get without asking fails at once, and each repository's fetch is stopped after three minutes, or `--fetch-timeout <s>` (`fetchTimeoutMs` in the library). The repository's error names the remotes and the cause, `auth`, `timeout` or `network`, and the rest of the sweep is judged as usual. Where stderr is not a terminal, progress is now plain lines, one as the sweep starts each repository and each step in it, so a long silence points at one repository; `--no-progress` still writes none.
