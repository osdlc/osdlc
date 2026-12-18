---
"@osdlc/repo-cleaner": minor
---

A sweep with remote rows asks the signed-in provider for each remote's current name (from the `gh api repos/<owner>/<name>` call the PR listing already makes, once per distinct name), so a checkout whose remote still uses a renamed repository's old name is listed as a duplicate of one that uses the new name. `DuplicateCheckout` gains `renamedFrom`, and `RemoteInfo` gains `canonical`. Checkouts are matched ignoring case. A repository's remote branches are now judged once per sweep, in the first of its checkouts by path and the first of its remotes there; the others note where they were judged, so the totals and `clean --all` count each remote branch once. With `--provider none`, checkouts are matched by the name in the remote URL, as before.
