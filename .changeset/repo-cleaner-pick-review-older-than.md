---
"@osdlc/repo-cleaner": minor
---

`clean --pick-review-older-than <duration>` picks every `review` local branch older than the duration (`12h`, `30d`, `6w`), as if each were named with `--pick`. A branch is as old as the later of its last commit and the newest entry in its own reflog, and one used since the plan is skipped. Risks still need `--allow`, `--spare` leaves a row out, and `--archive` archives each first. A plan now records both dates for each local branch, so the pick works with `clean --plan`; the age is measured from when `clean` runs either way. The JSON and the receipt list the rows in `pickedByAge`. In the library, `Approval.pickReviewBefore` does the same, `pickedByAge(plan, before)` lists the rows, and the resolved approval has them in an optional `aged`.

An age pick never takes a branch whose pull requests were not checked. With the flag, `clean` looks them up for the local rows without `--all` too (`localPrs` in the library, and `--provider` is taken there), and a row they could not be checked for is skipped until `confirm-open-pr` is allowed. A plan records whether they were checked in an optional `prsChecked`.

Every sweep now keeps a branch that a rebase or bisect in progress uses, and `clean` refuses to delete one, as `git branch -D` does. Such a branch used to be judged as free, because git shows its worktree as detached.
