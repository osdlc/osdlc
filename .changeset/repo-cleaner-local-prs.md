---
"@osdlc/repo-cleaner": minor
---

**Breaking:** a local sweep looks up pull requests. `status`, `plan` and `clean` without `--remote` or `--all` now ask the default remote's provider (`gh`, or `glab` for GitLab) about the local rows, as `--all` does, so a branch squash-merged on the forge is `delete` with "PR #N merged" and one with an open PR is `keep`. This is a network call in a default `status`, which used to make none: each host's CLI is probed once per sweep, and each checkout costs one listing. Nothing is fetched for it; `--fetch` is still the way to judge against fresh refs. `--provider none` turns the lookup off, and `--provider` is no longer refused without remote rows.

Under `auto`, a sweep with no remote rows asks only a host the provider serves: github.com, gitlab.com, or a host its CLI is signed in to by name. A Bitbucket, Gitea or other remote gets no provider rather than a listing of a same-named GitHub repository; `--provider github` names one, as for an SSH alias host. The line under the text report says what was looked up, what was not and why, once for the whole sweep. A CLI whose `auth status` fails now reads "not signed in, or cannot reach <host>" with "check `gh auth status`" as the fix, since `gh` fails the same way offline.

A local sweep's plan records `provider: 'auto'`, and `sweptWith` returns it, where both said `none`. `clean`'s re-check of such a plan looks pull requests up again: a row the plan judged on a merged pull request is dropped, not deleted on git alone, when the re-check cannot look it up, and its detail names the lookup that failed. `PrProvider` gains an optional `signedInTo(root, host)`, which `auto` asks for such a host.
