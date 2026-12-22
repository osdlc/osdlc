---
"@osdlc/repo-cleaner": minor
---

A sweep with remote rows asks the signed-in provider for each remote's current name (`gh api repos/<owner>/<name>`, once per distinct name), so a checkout whose remote still uses a renamed repository's old name is listed as a duplicate of one that uses the new name. This is the call the PR listing already makes, so `--all` adds none; a remote whose PRs are not listed, such as the default remote under `--remote=<name>`, costs one more. `DuplicateCheckout` gains `renamedFrom`, and `RemoteInfo` gains the optional `address` and `canonical`. Checkouts are matched by host, port and whole path, ignoring case only on GitHub and GitLab hosts; before, two GitLab-style groups or two ports could be taken for one repository. An answer from another host counts only for an SSH alias that `ssh -G` maps to it (`Runners.ssh` replaces the `ssh` that is run).

A repository's remote branches are now judged once per sweep, in the first of its checkouts by path and the first of its remotes there; the others note where they were judged, so the totals and `clean --all` count each remote branch once. The first checkout decides even when it knows less than a later one (a single-branch clone, a stale default branch, another `user.email` with `--mine`). With `--offline` each checkout still judges its own tracking refs. With `--provider none`, checkouts are matched by the remote URL.

`clean` no longer removes a worktree whose work only a remote branch holds when the same run deletes that branch through another checkout or another remote of the same repository, unless `abandon-unmerged` is allowed. Plans gain an optional `canonical` per repository for this; older plans still load, and match remotes by URL. An SSH and an HTTP(S) remote with the same path on two hosts count as one repository here, unless either host is a public forge, since a self-hosted server can have a name for each.

An open PR from a fork that moved to another owner is found in its parent.
