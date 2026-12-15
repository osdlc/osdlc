---
"@osdlc/repo-cleaner": minor
---

A fetch can no longer wait forever on a credential prompt. Every git call repo-cleaner makes runs with `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never` and, unless `SSH_ASKPASS` is already set, `SSH_ASKPASS_REQUIRE=force` with `SSH_ASKPASS=false`, so a remote that needs a credential git or ssh cannot get without asking fails at once. Each repository's fetch, and each `ls-remote`, is stopped after three minutes, or `--fetch-timeout <s>` (`fetchTimeoutMs` in the library). The repository's error names the remotes and the cause, `auth`, `timeout` or `network`, and the rest of the sweep is judged as usual.
