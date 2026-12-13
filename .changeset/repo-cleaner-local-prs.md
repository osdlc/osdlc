---
"@osdlc/repo-cleaner": minor
---

**Breaking:** a local sweep looks up pull requests. `status`, `plan` and `clean` without `--remote` or `--all` now ask the default remote's provider (`gh`, or `glab` for GitLab) about the local rows when its CLI is installed and signed in, as `--all` does, so a branch squash-merged on the forge is `delete` with "PR #N merged" and one with an open PR is `keep`. This is a network call in a default `status`, which used to make none. Nothing is fetched for it: `--fetch` is still the way to judge against fresh refs. `--provider none` turns the lookup off, and `--provider` is no longer refused without remote rows. A local sweep's plan records `provider: 'auto'`, and `sweptWith` returns it, where both said `none`. The line under the text report says what was looked up and what was not; with `gh` missing or signed out it says so once for the whole sweep, and the rows are judged on git alone.
