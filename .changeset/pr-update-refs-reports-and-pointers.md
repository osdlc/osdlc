---
'@osdlc/pr-update': patch
---

Fixed: a tag or a local branch named like a tracking ref (`origin/main`) no longer stands in for it. git reads such a short name as the tag or local branch first, so drift was measured against it, the unpushed-work guard could miss local commits, and an update could be built on it.

Fixed: a `repair` can settle a submodule pointer that moved on both sides, by checking the commit out in the submodule, by `git add`ing the path or by removing the folder; one that does none of these is rejected. The prompt of the built-in agents says so, though one that runs no shell commands may not be able to. The run ended with `EISDIR` instead.

Fixed: a conflict that a repair fixed at a rebase stop is not counted among the ones resolvers resolved.

Fixed: PRs the run did not reach, because it was stopped by a signal or had no worktree to go on in, are listed under `skipped` with why. They were missing from the output.

Fixed: Ctrl-C reaches the repair agent when a global flag comes before the command, as in `--json update`.

Fixed: `--report` removes an earlier run's report as soon as the command line parses, so a refused bare `--branch` leaves none behind. `--keep-failed` and `--discard-kept` without `--apply` are refused before anything is listed or fetched.

Fixed: a project command that `pr-update.local.yaml` turns off (`agent: null`, `resolvers: []`) never runs, so it no longer needs the repository trusted.

Fixed: `guards.reviewed: rebase` turns that guard off without turning off `max_rebase_commits`.

Fixed: a recorded failure older than 30 days no longer keeps a PR skipped.

Fixed: a `submodule.<name>.update` setting from a PR's `.gitmodules` is not left in the repository's config.

Comments and docs corrected: which config keys only a standalone run reads, which keys the trust gate covers, what `mirror list` lists, and the shape of an error report.
